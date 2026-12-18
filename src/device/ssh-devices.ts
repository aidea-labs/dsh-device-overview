/** 每个连接用稳定 ID 单独保存，重复添加和同时添加不同设备互不覆盖。 */
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { DeviceSummary } from './status.js'
import { isSshAlias } from './ssh-config.js'

export interface SshDevice extends DeviceSummary {
  destination: string
  port?: number
  identityFile?: string
}

export function isDeviceId(id: string): boolean {
  return /^[a-f0-9]{32}$/.test(id)
}

export function parseSshDevice(value: unknown, alias?: string): SshDevice | null {
  if (!value || typeof value !== 'object') return null
  const { destination, name, port, identityFile } = value as Record<string, unknown>
  if (typeof destination !== 'string' || destination.length > 160) return null
  if (name !== undefined && (typeof name !== 'string' || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name))) return null
  if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) return null
  if (identityFile !== undefined && (typeof identityFile !== 'string' || identityFile.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(identityFile) || !(isAbsolute(identityFile) || identityFile.startsWith('~/')))) return null

  const address = destination.trim()
  const match = /^(?:([a-z0-9_][a-z0-9_.-]*)@)?([a-z0-9_.:[\]-]+)$/i.exec(address)
  const host = match?.[2].replace(/^\[|\]$/g, '')
  if (!host || !(isSshAlias(host) || isIP(host))) return null
  if (alias !== undefined && (!isSshAlias(alias) || alias !== address || port !== undefined || identityFile !== undefined)) return null

  const identity = identityFile?.startsWith('~/') ? join(homedir(), identityFile.slice(2)) : identityFile
  const normalized = match?.[1] ? `${match[1]}@${host}` : host
  const id = createHash('sha256').update(JSON.stringify([normalized, port ?? null, identity ?? null])).digest('hex').slice(0, 32)
  return {
    id, name: typeof name === 'string' && name.trim() ? name.trim() : address,
    destination: normalized, port, identityFile: identity, alias,
  }
}

export function summarizeDevice(device: SshDevice): DeviceSummary {
  return { id: device.id, name: device.name, alias: device.alias }
}

export class SshDevices {
  constructor(private readonly directory: string) {}

  async get(id: string): Promise<SshDevice | undefined> {
    if (!isDeviceId(id)) return undefined
    let text: string
    try {
      text = await readFile(join(this.directory, `${id}.json`), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const record = JSON.parse(text)
    const device = parseSshDevice(record, record?.alias)
    if (!device || device.id !== id) throw new Error('invalid_saved_device')
    return device
  }

  async list(): Promise<SshDevice[]> {
    let names: string[]
    try {
      names = await readdir(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const devices = await Promise.all(names.filter(name => /^[a-f0-9]{32}\.json$/.test(name))
      .map(name => this.get(name.slice(0, -5))))
    return devices.filter((device): device is SshDevice => device !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async add(device: SshDevice): Promise<SshDevice> {
    const previous = await this.get(device.id)
    if (previous) return previous
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, JSON.stringify(device) + '\n', { flag: 'wx', mode: 0o600 })
      try {
        await link(temporary, join(this.directory, `${device.id}.json`))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const saved = await this.get(device.id)
        if (!saved) throw error
        return saved
      }
      return device
    } finally {
      await unlink(temporary).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    }
  }
}
