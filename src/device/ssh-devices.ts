/** 每个连接用稳定 ID 单独保存，重复添加和同时添加不同设备互不覆盖。 */
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { DeviceSummary, LocalDevicePreferences, SshDeviceConfiguration } from './status.js'
import { parseHardware, type HardwareSnapshot } from './hardware.js'
import { LOCAL_DEVICE } from './status.js'
import { isSshAlias } from './ssh-config.js'

export type SshDevice = SshDeviceConfiguration
type StoredSshDevice = SshDevice & { hardware?: HardwareSnapshot }
type StoredLocalDevice = LocalDevicePreferences & { hardware?: HardwareSnapshot }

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
  const device = {
    name: typeof name === 'string' && name.trim() ? name.trim() : address,
    destination: normalized, port, identityFile: identity, alias,
  }
  return { ...device, id: connectionKey(device) }
}

/** 连接配置可变，已保存设备的 ID 保持不变。按连接参数去重。 */
export function connectionKey(device: Pick<SshDevice, 'destination' | 'port' | 'identityFile'>): string {
  return createHash('sha256').update(JSON.stringify([device.destination, device.port ?? null, device.identityFile ?? null])).digest('hex').slice(0, 32)
}

export function summarizeDevice(device: SshDevice): DeviceSummary {
  return { id: device.id, name: device.name, alias: device.alias }
}

export class SshDevices {
  private mutations: Promise<unknown> = Promise.resolve()

  constructor(private readonly directory: string) {}

  // 在同一个 DSH profile 中串行修改，避免同时编辑、添加或删除造成重复记录。
  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.mutations.then(operation)
    this.mutations = next.then(() => undefined, () => undefined)
    return next
  }

  async get(id: string): Promise<StoredSshDevice | undefined> {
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
    if (!device || record.id !== id) throw new Error('invalid_saved_device')
    return { ...device, id, hardware: parseHardware(record.hardware) }
  }

  async list(): Promise<StoredSshDevice[]> {
    let names: string[]
    try {
      names = await readdir(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const devices = await Promise.all(names.filter(name => /^[a-f0-9]{32}\.json$/.test(name))
      .map(name => this.get(name.slice(0, -5))))
    return devices.filter((device): device is StoredSshDevice => device !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  private async writeRecord(filename: string, value: unknown, replace: boolean): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 })
      const target = join(this.directory, filename)
      if (replace) await rename(temporary, target)
      else await link(temporary, target)
    } finally {
      await unlink(temporary).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    }
  }

  add(device: SshDevice): Promise<SshDevice> {
    return this.mutate(async () => {
      const saved = await this.list()
      const previous = saved.find(item => connectionKey(item) === connectionKey(device))
      if (previous) return previous
      // 旧版本的 ID 来自连接参数。编辑后，该 ID 可能已被其他配置占用。
      const id = saved.some(item => item.id === device.id) ? randomUUID().replaceAll('-', '') : device.id
      const record = { ...device, id }
      try {
        await this.writeRecord(`${id}.json`, record, false)
        return record
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const concurrent = await this.get(id)
        if (concurrent && connectionKey(concurrent) === connectionKey(device)) return concurrent
        throw error
      }
    })
  }

  edit(id: string, device: SshDevice): Promise<SshDevice | undefined> {
    return this.mutate(async () => {
      const previous = await this.get(id)
      if (!previous) return undefined
      const duplicate = (await this.list()).some(item => item.id !== id && connectionKey(item) === connectionKey(device))
      if (duplicate) throw new Error('duplicate_ssh_device')
      const alias = previous.alias && previous.alias === device.destination && device.port === undefined && !device.identityFile
        ? previous.alias : undefined
      const hardware = connectionKey(previous) === connectionKey(device) ? previous.hardware : undefined
      const record = { ...device, id, alias, hardware }
      await this.writeRecord(`${id}.json`, record, true)
      return record
    })
  }

  remove(id: string): Promise<void> {
    return this.mutate(async () => {
      if (!isDeviceId(id)) throw new Error('invalid_ssh_device')
      await unlink(join(this.directory, `${id}.json`)).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    })
  }

  async localPreferences(): Promise<StoredLocalDevice> {
    let text: string
    try {
      text = await readFile(join(this.directory, 'local.json'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hidden: false }
      throw error
    }
    const value = JSON.parse(text)
    if (!value || typeof value.hidden !== 'boolean' || (value.name !== undefined && !validLocalName(value.name))) {
      throw new Error('invalid_local_device')
    }
    return { name: value.name, hidden: value.hidden, hardware: parseHardware(value.hardware) }
  }

  updateLocal(patch: unknown): Promise<StoredLocalDevice> {
    return this.mutate(async () => {
      if (!patch || typeof patch !== 'object') throw new Error('invalid_local_device')
      const { name, hidden } = patch as Record<string, unknown>
      if ((name !== undefined && !validLocalName(name)) || (hidden !== undefined && typeof hidden !== 'boolean') ||
        (name === undefined && hidden === undefined)) throw new Error('invalid_local_device')
      const previous = await this.localPreferences()
      const local = { ...previous, name: typeof name === 'string' ? name.trim() : previous.name, hidden: typeof hidden === 'boolean' ? hidden : previous.hidden }
      await this.writeRecord('local.json', local, true)
      return local
    })
  }

  /** 首次采样建立快照，之后只有显式刷新才更新。配置变化时丢弃旧连接的结果。 */
  rememberHardware(id: string, hardware: HardwareSnapshot, fresh: boolean, expectedConnection?: string): Promise<boolean> {
    return this.mutate(async () => {
      const record = id === LOCAL_DEVICE ? await this.localPreferences() : await this.get(id)
      if (!record || ('destination' in record && connectionKey(record) !== expectedConnection)) return false
      // 升级后的自动采样若暂时无法读取 GPU，先保留旧快照中的已知显卡。
      if (!fresh && record.hardware?.gpuInventoryIncomplete && record.hardware.gpu.length && !hardware.gpu.length) return false
      if (record.hardware && !record.hardware.gpuInventoryIncomplete &&
          (!fresh || JSON.stringify(record.hardware) === JSON.stringify(hardware))) return false
      await this.writeRecord(`${id}.json`, { ...record, hardware }, true)
      return true
    })
  }
}

function validLocalName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value)
}
