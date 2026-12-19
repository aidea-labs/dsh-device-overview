/** 将设备列表和只读主机状态接到 DSH 的已认证请求入口。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { join } from 'node:path'
import { readLocalHost } from './device/overview.js'
import { captureHardware, type HardwareSnapshot } from './device/hardware.js'
import { loadPrompt, type PromptDevice } from './device/prompt.js'
import { readSshAliases } from './device/ssh-config.js'
import { connectionKey, isDeviceId, parseSshDevice, SshDevices, summarizeDevice, type SshDevice } from './device/ssh-devices.js'
import { SshConnections } from './device/ssh-connections.js'
import { SshProbeError } from './device/ssh-probe.js'
import { createDeviceStatusTool, type DeviceStatusTarget } from './device/status-tool.js'
import { DEVICES_PATH, HOST_STATUS_PATH, LOCAL_DEVICE, SSH_CONFIG_PATH, type HostStatus, type LocalDevicePreferences } from './device/status.js'

export const name = 'device-overview'
export const inject = ['connection', 'profileContext']

const CACHE_MS = 1000
const NO_CACHE = { 'Cache-Control': 'no-store' }
const CHECK_CONCURRENCY = 8

export async function apply(ctx: Context): Promise<void> {
  const directory = ctx.profileContext.home
  const devices = new SshDevices(join(ctx.profileContext.dir, 'device-overview'))
  const connections = new SshConnections(message => ctx.logger.warn(message))
  let pending: Promise<HostStatus | null> | undefined
  let latest: { status: HostStatus | null; expiresAt: number } | undefined
  let lastHealth: 'ready' | 'partial' | 'unavailable' | undefined
  let promptDevices: (PromptDevice & { id: string })[] = []
  let localPreferences: LocalDevicePreferences = { hidden: false }
  let savedDevices: SshDevice[] = []
  let promptSync = Promise.resolve()
  // 只记录本次 DSH 生命周期中启动检查或手动检查的结果，已保存配置本身不代表可用。
  const verified = new Map<string, { connection?: string; hardware: HardwareSnapshot | null }>()
  const checkVersions = new Map<string, number>()
  const checkJobs = new Set<Promise<void>>()
  let checkVersion = 0
  let stopping = false
  ctx.effect(() => async () => {
    stopping = true
    await promptSync
    await connections.dispose()
    await Promise.allSettled(checkJobs)
  })

  function publishPrompt(): void {
    const local = verified.get(LOCAL_DEVICE)
    promptDevices = [
      ...(!localPreferences.hidden && local ? [{
        id: LOCAL_DEVICE, kind: 'local' as const, name: localPreferences.name ?? local.hardware?.hostname ?? null, hardware: local.hardware,
      }] : []),
      ...savedDevices.flatMap(device => {
        const result = verified.get(device.id)
        if (!result?.hardware || result.connection !== connectionKey(device)) return []
        return [{
          id: device.id, kind: 'ssh' as const, name: device.name, hardware: result.hardware,
          destination: device.destination, port: device.port, identityFile: device.identityFile,
          controlPath: connections.controlPath(device),
        }]
      }),
    ]
  }

  // 读取实际配置和更新连接身份；只有显式的设备管理操作会调用这里。
  function syncPromptDevices(): Promise<void> {
    promptSync = promptSync.then(async () => {
      const [local, saved] = await Promise.all([devices.localPreferences(), devices.list()])
      await connections.sync(saved)
      localPreferences = local
      savedDevices = saved
      const keys = new Map(saved.map(device => [device.id, connectionKey(device)]))
      for (const [id, result] of verified) {
        if (id === LOCAL_DEVICE ? local.hidden : result.connection !== keys.get(id)) verified.delete(id)
      }
      publishPrompt()
    }).catch(() => ctx.logger.warn('[device-overview] Cannot load device prompt snapshots'))
    return promptSync
  }

  function running(): boolean {
    return !stopping && ctx.fiber.uid !== null
  }

  function configured(id: string, connection?: string): boolean {
    return running() && (id === LOCAL_DEVICE ? !localPreferences.hidden
      : savedDevices.some(device => device.id === id && connectionKey(device) === connection))
  }

  function beginCheck(id: string, connection?: string): number | undefined {
    // 过时配置的请求不能抢占新配置的验证版本，即使旧读取消耗了更长时间。
    if (!configured(id, connection)) return undefined
    const version = ++checkVersion
    checkVersions.set(id, version)
    return version
  }

  function currentCheck(id: string, version: number, connection?: string): boolean {
    return configured(id, connection) && checkVersions.get(id) === version
  }

  async function finishCheck(id: string, version: number, status: HostStatus | null, connection?: string): Promise<void> {
    if (!currentCheck(id, version, connection)) return
    const hardware = status ? captureHardware(status) : null
    if (hardware) {
      try { await devices.rememberHardware(id, hardware, true, connection) }
      catch { ctx.logger.warn('[device-overview] Cannot save device prompt snapshot') }
    }
    // 保存快照期间可能发生新的重连、编辑或删除，旧检查结果不得恢复已失效的设备。
    if (!currentCheck(id, version, connection)) return
    if (hardware || id === LOCAL_DEVICE) verified.set(id, { connection, hardware })
    else verified.delete(id)
    publishPrompt()
  }

  async function checkLocal(version: number | undefined): Promise<HostStatus | null> {
    let status: HostStatus | null = null
    try { status = await read(true) } catch { ctx.logger.warn('[device-overview] Cannot verify local hardware') }
    if (version !== undefined) await finishCheck(LOCAL_DEVICE, version, status)
    return status
  }

  async function checkRemote(device: SshDevice, version: number, reconnect = false): Promise<HostStatus> {
    const key = connectionKey(device)
    try {
      const status = await connections.read(device, reconnect)
      await finishCheck(device.id, version, status, key)
      return status
    } catch (error) {
      await finishCheck(device.id, version, null, key)
      throw error
    }
  }

  /** 所有新增或已保存的设备都检查一次，限制并发连接数；检查任务独立于对话和页面轮询。 */
  async function checkRemoteBatch(saved: readonly SshDevice[]): Promise<void> {
    const checks = saved.flatMap(device => {
      const version = beginCheck(device.id, connectionKey(device))
      return version === undefined ? [] : [{ device, version }]
    })
    for (let i = 0; i < checks.length && running(); i += CHECK_CONCURRENCY) {
      await Promise.allSettled(checks.slice(i, i + CHECK_CONCURRENCY).map(({ device, version }) => {
        if (!currentCheck(device.id, version, connectionKey(device))) return Promise.resolve()
        return checkRemote(device, version)
      }))
    }
  }

  function scheduleCheck(job: Promise<void>): void {
    const task = job.catch(() => ctx.logger.warn('[device-overview] Device verification failed'))
    checkJobs.add(task)
    void task.then(() => checkJobs.delete(task))
  }

  function read(fresh = false): Promise<HostStatus | null> {
    if (!fresh && latest && latest.expiresAt > Date.now()) return Promise.resolve(latest.status)
    // 多个页面同时刷新时，共用一次探测。
    pending ??= readLocalHost(directory)
      .then(status => {
        const available = [
          status.cpu.model !== null || status.cpu.cores !== null || status.cpu.load !== null,
          status.gpu.length > 0,
          status.memory !== null,
          status.disk !== null,
        ]
        const health = available.every(Boolean) ? 'ready' : available.some(Boolean) ? 'partial' : 'unavailable'
        if (lastHealth !== health) {
          lastHealth = health
          const message = `[device-overview] Sampling ${health}`
          if (health === 'unavailable') ctx.logger.warn(message)
          else ctx.logger.info(message)
        }
        const result = health === 'unavailable' ? null : status
        latest = { status: result, expiresAt: Date.now() + CACHE_MS }
        return result
      })
      .finally(() => { pending = undefined })
    return pending
  }

  function json(value: unknown, status = 200): Response {
    return Response.json(value, { status, headers: NO_CACHE })
  }

  function register(path: string, methods: ConnectionFetchMethod[], fetch: (request: Request) => Promise<Response>) {
    ctx.effect(() => ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }), path)
  }

  await syncPromptDevices()
  if (!running()) return
  await Promise.all([
    localPreferences.hidden ? Promise.resolve() : checkLocal(beginCheck(LOCAL_DEVICE)),
    checkRemoteBatch(savedDevices),
  ])
  if (!running()) return
  ctx.logger.info(`[device-overview] Startup verification: ${verified.size} of ${savedDevices.length + Number(!localPreferences.hidden)} devices available`)

  ctx.inject(['systemPrompt'], child => {
    child.effect(() => child.systemPrompt.section({
      name: 'dsh-device-overview:devices',
      order: 100,
      text: () => loadPrompt(promptDevices),
      replacement: 'This device inventory supersedes all earlier device listings and SSH commands. Use the newly verified list.',
      interpolate: false,
    }))
  })

  ctx.inject(['tools'], child => {
    child.effect(() => child.tools.register(createDeviceStatusTool((): DeviceStatusTarget[] => {
      // 每次工具调用取同一份已验证清单；读数与提示词更新路径完全独立。
      return promptDevices.map(device => {
        const name = device.name ?? 'Local host'
        if (device.kind === 'local') {
          return { id: device.id, name, kind: 'local', checking: () => false, read: () => read() }
        }
        const sshDevice: SshDevice = {
          id: device.id, name, destination: device.destination, port: device.port, identityFile: device.identityFile,
        }
        return {
          id: device.id, name, kind: 'ssh',
          checking: () => connections.isChecking(sshDevice),
          read: () => connections.read(sshDevice, false),
        }
      })
    }, CHECK_CONCURRENCY)))
  })

  register(HOST_STATUS_PATH, ['GET'], async request => {
    const params = new URL(request.url).searchParams
    const id = params.get('device') ?? LOCAL_DEVICE
    const reconnect = params.get('reconnect') === '1'
    const fresh = reconnect || params.get('fresh') === '1'
    if (id === LOCAL_DEVICE) {
      try {
        const status = fresh ? await checkLocal(beginCheck(id)) : await read()
        if (status) return json(status)
      } catch {
        if (lastHealth !== 'unavailable') ctx.logger.warn('[device-overview] Sampling unavailable')
        lastHealth = 'unavailable'
      }
      return json({ error: 'host_status_unavailable' }, 503)
    }

    if (!isDeviceId(id)) return json({ error: 'device_not_found' }, 404)
    const selected = fresh ? savedDevices.find(device => device.id === id) : undefined
    // 在读取配置前预留版本；异步读文件返回的旧配置不能覆盖此后发起的检查。
    const version = selected ? beginCheck(id, connectionKey(selected)) : undefined
    try {
      const device = await devices.get(id)
      if (!device) return json({ error: 'device_not_found' }, 404)
      if (fresh) {
        if (version === undefined || !currentCheck(id, version, connectionKey(device))) {
          return json({ error: 'ssh_unavailable' }, 503)
        }
        return json(await checkRemote(device, version, reconnect))
      }
      const status = await connections.read(device, false)
      return json(status)
    } catch (error) {
      return json({ error: error instanceof SshProbeError ? error.code : 'ssh_unavailable' }, 503)
    }
  })

  register(SSH_CONFIG_PATH, ['GET'], async () => {
    try {
      const [aliases, saved] = await Promise.all([readSshAliases(), devices.list()])
      const savedKeys = new Set(saved.map(connectionKey))
      return json({ aliases: aliases.filter(alias => {
        const device = parseSshDevice({ destination: alias }, alias)
        return device && !savedKeys.has(connectionKey(device))
      }) })
    } catch {
      return json({ error: 'ssh_config_unavailable' }, 503)
    }
  })

  register(DEVICES_PATH, ['GET', 'POST'], async request => {
    if (request.method === 'GET') {
      try {
        const id = new URL(request.url).searchParams.get('device')
        if (id !== null) {
          const device = await devices.get(id)
          if (!device) return json({ error: 'device_not_found' }, 404)
          const { hardware, ...configuration } = device
          return json({ device: configuration })
        }
        const [saved, local] = await Promise.all([devices.list(), devices.localPreferences()])
        return json({ devices: saved.map(summarizeDevice), local: { name: local.name, hidden: local.hidden } })
      } catch {
        return json({ error: 'devices_unavailable' }, 503)
      }
    }

    let body: unknown
    try { body = await request.json() } catch { return json({ error: 'invalid_ssh_device' }, 400) }
    if (!body || typeof body !== 'object') return json({ error: 'invalid_ssh_device' }, 400)

    try {
      if ('action' in body) {
        if (body.action === 'local' && 'local' in body) {
          const wasHidden = localPreferences.hidden
          const local = await devices.updateLocal(body.local)
          if (local.hidden) {
            checkVersions.delete(LOCAL_DEVICE)
            verified.delete(LOCAL_DEVICE)
            publishPrompt()
          }
          await syncPromptDevices()
          if (!local.hidden && (wasHidden || !verified.has(LOCAL_DEVICE))) {
            scheduleCheck(checkLocal(beginCheck(LOCAL_DEVICE)).then(() => {}))
          }
          ctx.logger.info('[device-overview] Local device preferences updated')
          return json({ local: { name: local.name, hidden: local.hidden } })
        }
        if (!('id' in body) || typeof body.id !== 'string' || !isDeviceId(body.id)) {
          return json({ error: 'invalid_ssh_device' }, 400)
        }
        if (body.action === 'edit' && 'device' in body) {
          const device = parseSshDevice(body.device)
          if (!device) return json({ error: 'invalid_ssh_device' }, 400)
          const updated = await devices.edit(body.id, device)
          if (!updated) return json({ error: 'device_not_found' }, 404)
          checkVersions.delete(body.id)
          if (verified.get(body.id)?.connection !== connectionKey(updated)) {
            verified.delete(body.id)
            publishPrompt()
          }
          await syncPromptDevices()
          scheduleCheck(checkRemoteBatch([updated]))
          ctx.logger.info('[device-overview] SSH device updated')
          return json({ devices: [summarizeDevice(updated)] })
        }
        if (body.action === 'delete') {
          await devices.remove(body.id)
          checkVersions.delete(body.id)
          verified.delete(body.id)
          publishPrompt()
          await syncPromptDevices()
          ctx.logger.info('[device-overview] SSH device removed')
          return json({ removed: body.id })
        }
        return json({ error: 'invalid_ssh_device' }, 400)
      }
      const requested: SshDevice[] = []
      if ('aliases' in body) {
        if (!Array.isArray(body.aliases) || body.aliases.length === 0 || body.aliases.length > 128) {
          return json({ error: 'invalid_ssh_device' }, 400)
        }
        const aliases = new Set(await readSshAliases())
        for (const alias of new Set<unknown>(body.aliases)) {
          if (typeof alias !== 'string' || !aliases.has(alias)) return json({ error: 'ssh_alias_unavailable' }, 400)
          const device = parseSshDevice({ destination: alias }, alias)
          if (!device) return json({ error: 'invalid_ssh_device' }, 400)
          requested.push(device)
        }
      } else {
        const device = 'device' in body ? parseSshDevice(body.device) : null
        if (!device) return json({ error: 'invalid_ssh_device' }, 400)
        requested.push(device)
      }

      const added: SshDevice[] = []
      try {
        for (const device of requested) added.push(await devices.add(device))
      } finally {
        if (added.length) {
          await syncPromptDevices()
          scheduleCheck(checkRemoteBatch(added))
        }
      }
      return json({ devices: added.map(summarizeDevice) })
    } catch (error) {
      if (error instanceof Error && error.message === 'duplicate_ssh_device') return json({ error: error.message }, 409)
      if (error instanceof Error && error.message === 'invalid_local_device') return json({ error: error.message }, 400)
      return json({ error: 'devices_unavailable' }, 503)
    }
  })
}
