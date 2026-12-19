/** 每个 DSH 插件实例管理自己的 OpenSSH 控制套接字；连接按需建立、空闲回收。 */
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { rename, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { connectionKey, type SshDevice } from './ssh-devices.js'
import { readSshHost, SshProbeError } from './ssh-probe.js'
import type { HostStatus } from './status.js'

const execute = promisify(execFile)

interface Connection {
  key: string
  directory?: string
  controlPath?: string
  retired: boolean
  pending?: { controller: AbortController; promise: Promise<HostStatus> }
  resetting?: Promise<void>
}

export class SshConnections {
  private readonly root?: string
  private readonly entries = new Map<string, Connection>()
  private closed = false

  constructor(private readonly warn: (message: string) => void) {
    // Windows 的原生 OpenSSH 不保证支持控制套接字，保留普通 SSH 连接方式。
    if (process.platform === 'win32') return
    try {
      // Unix 套接字有路径长度限制。短的独立目录也避免接入用户自己的 SSH master。
      this.root = mkdtempSync('/tmp/dsh-ssh-')
    } catch {
      this.warn('[device-overview] SSH connection reuse is unavailable')
    }
  }

  /** 配置变化或删除时撤销旧套接字，保证提示词与监控使用同一连接身份。 */
  async sync(devices: readonly SshDevice[]): Promise<void> {
    if (this.closed) return
    const keys = new Map(devices.map(device => [device.id, connectionKey(device)]))
    const retiring: Promise<void>[] = []
    for (const [id, entry] of this.entries) {
      if (keys.get(id) === entry.key) continue
      this.entries.delete(id)
      retiring.push(this.retire(entry))
    }
    await Promise.all(retiring)
    if (this.closed) return
    for (const device of devices) {
      if (this.entries.has(device.id)) continue
      const entry: Connection = { key: connectionKey(device), retired: false }
      if (this.root) {
        try {
          entry.directory = mkdtempSync(join(this.root, 'device-'))
          entry.controlPath = join(entry.directory, 'ssh.sock')
        } catch {
          this.warn('[device-overview] Cannot create device SSH control socket directory')
        }
      }
      this.entries.set(device.id, entry)
    }
  }

  private entry(device: SshDevice): Connection | undefined {
    const entry = this.entries.get(device.id)
    return entry?.key === connectionKey(device) && !entry.retired ? entry : undefined
  }

  controlPath(device: SshDevice): string | undefined {
    return this.entry(device)?.controlPath
  }

  isChecking(device: SshDevice): boolean {
    const entry = this.entry(device)
    return !!(entry?.pending || entry?.resetting)
  }

  async read(device: SshDevice, reconnect: boolean): Promise<HostStatus> {
    const entry = this.entry(device)
    if (this.closed || !entry) throw new SshProbeError('ssh_unavailable')
    if (reconnect && !entry.resetting) {
      entry.resetting = this.stop(entry).finally(() => { entry.resetting = undefined })
    }
    while (entry.resetting) await entry.resetting
    if (this.closed || entry.retired) throw new SshProbeError('ssh_unavailable')
    // 同一设备的并发采样共用一次 SSH 请求，显式重连已在上方停止旧请求。
    if (!entry.pending) {
      const controller = new AbortController()
      const promise = readSshHost(device, entry.controlPath, controller.signal).finally(() => {
        if (entry.pending?.controller === controller) entry.pending = undefined
      })
      entry.pending = { controller, promise }
    }
    return entry.pending.promise
  }

  private async stop(entry: Connection): Promise<void> {
    const pending = entry.pending
    pending?.controller.abort()
    await pending?.promise.catch(() => {})
    const socket = entry.controlPath
    if (!socket || !existsSync(socket)) return
    try {
      // -O exit 只访问我们拥有的控制套接字，不建立新的网络连接，也不读取用户 SSH 配置。
      await execute('ssh', ['-F', 'none', '-S', socket, '-O', 'exit', '--', 'localhost'], {
        timeout: 1000, windowsHide: true, env: { ...process.env, LC_ALL: 'C' },
      })
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? ''
      if (!existsSync(socket)) return
      if (!/Connection refused|No such file or directory/i.test(stderr)) throw error
    }
    // 正常退出和陈旧套接字均应从路径移除，避免重连误接旧 master。
    await unlink(socket).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }

  private async retire(entry: Connection): Promise<void> {
    entry.retired = true
    try {
      await entry.resetting?.catch(() => {})
      if (entry.directory) {
        // 先撤下旧路径，防止仍持有旧提示词的命令在清理期间再次建立 master。
        // Unix 套接字随目录移动，仍可从新路径向现有 master 发送退出命令。
        const retiredDirectory = `${entry.directory}-retired`
        try {
          await rename(entry.directory, retiredDirectory)
          entry.directory = retiredDirectory
          entry.controlPath = join(retiredDirectory, 'ssh.sock')
        } catch {
          this.warn('[device-overview] Could not retire the SSH control socket path')
        }
      }
      await this.stop(entry)
    } catch {
      this.warn('[device-overview] Could not close a managed SSH connection')
    } finally {
      if (entry.directory) await rm(entry.directory, { recursive: true, force: true }).catch(() => {
        this.warn('[device-overview] Could not remove a managed SSH socket directory')
      })
    }
  }

  async dispose(): Promise<void> {
    this.closed = true
    const entries = [...this.entries.values()]
    this.entries.clear()
    await Promise.all(entries.map(entry => this.retire(entry)))
    if (this.root) await rm(this.root, { recursive: true, force: true }).catch(() => {
      this.warn('[device-overview] Could not remove the managed SSH socket root')
    })
  }
}
