/** 将设备列表和只读主机状态接到 DSH 的已认证请求入口。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { join } from 'node:path'
import { readLocalHost } from './device/overview.js'
import { captureHardware } from './device/hardware.js'
import { loadPrompt, type PromptDevice } from './device/prompt.js'
import { readSshAliases } from './device/ssh-config.js'
import { connectionKey, isDeviceId, parseSshDevice, SshDevices, summarizeDevice, type SshDevice } from './device/ssh-devices.js'
import { SshConnections } from './device/ssh-connections.js'
import { SshProbeError } from './device/ssh-probe.js'
import { DEVICES_PATH, HOST_STATUS_PATH, LOCAL_DEVICE, SSH_CONFIG_PATH, type DeviceSummary, type HostStatus } from './device/status.js'

export const name = 'device-overview'
export const inject = ['connection', 'profileContext']

const CACHE_MS = 1000
const NO_CACHE = { 'Cache-Control': 'no-store' }

export async function apply(ctx: Context): Promise<void> {
  const directory = ctx.profileContext.home
  const devices = new SshDevices(join(ctx.profileContext.dir, 'device-overview'))
  const connections = new SshConnections(message => ctx.logger.warn(message))
  let pending: Promise<HostStatus | null> | undefined
  let latest: { status: HostStatus | null; expiresAt: number } | undefined
  let lastHealth: 'ready' | 'partial' | 'unavailable' | undefined
  let promptDevices: PromptDevice[] = []
  let localHardwareKnown = false
  let localVisible = true
  let promptSync = Promise.resolve()
  const refreshVersions = new Map<string, number>()
  let refreshVersion = 0
  ctx.effect(() => async () => {
    await promptSync
    await connections.dispose()
  })

  // 系统提示只读内存中的设备快照，装配时不再访问磁盘或探测 SSH。
  function syncPromptDevices(): Promise<void> {
    promptSync = promptSync.then(async () => {
      const [local, saved] = await Promise.all([devices.localPreferences(), devices.list()])
      await connections.sync(saved)
      localHardwareKnown = !!local.hardware && !local.hardware.gpuInventoryIncomplete
      localVisible = !local.hidden
      promptDevices = [
        ...(local.hidden ? [] : [{ kind: 'local' as const, name: local.name ?? local.hardware?.hostname ?? null, hardware: local.hardware ?? null }]),
        ...saved.map(device => ({
          kind: 'ssh' as const, name: device.name, hardware: device.hardware ?? null,
          destination: device.destination, port: device.port, identityFile: device.identityFile,
          controlPath: connections.controlPath(device),
        })),
      ]
    }).catch(() => ctx.logger.warn('[device-overview] Cannot load device prompt snapshots'))
    return promptSync
  }

  async function rememberHardware(id: string, status: HostStatus, fresh: boolean, version?: number, connection?: string): Promise<void> {
    if (fresh && refreshVersions.get(id) !== version) return
    try {
      if (await devices.rememberHardware(id, captureHardware(status), fresh, connection)) await syncPromptDevices()
    } catch {
      ctx.logger.warn('[device-overview] Cannot save device prompt snapshot')
    }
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
  if (localVisible && !localHardwareKnown) {
    try {
      const status = await read()
      if (status) await rememberHardware(LOCAL_DEVICE, status, false)
    } catch { ctx.logger.warn('[device-overview] Cannot initialize local device prompt snapshot') }
  }

  ctx.inject(['systemPrompt'], child => {
    child.effect(() => child.systemPrompt.section({
      name: 'dsh-device-overview:devices',
      order: 100,
      text: () => loadPrompt(promptDevices),
      interpolate: false,
    }))
  })

  register(HOST_STATUS_PATH, ['GET'], async request => {
    const params = new URL(request.url).searchParams
    const id = params.get('device') ?? LOCAL_DEVICE
    const reconnect = params.get('reconnect') === '1'
    const fresh = reconnect || params.get('fresh') === '1'
    const version = fresh ? ++refreshVersion : undefined
    if (version !== undefined && (id === LOCAL_DEVICE || isDeviceId(id))) refreshVersions.set(id, version)
    if (id === LOCAL_DEVICE) {
      try {
        const status = await read(fresh)
        if (status) {
          if (fresh || !localHardwareKnown) await rememberHardware(id, status, fresh, version)
          return json(status)
        }
      } catch {
        if (lastHealth !== 'unavailable') ctx.logger.warn('[device-overview] Sampling unavailable')
        lastHealth = 'unavailable'
      }
      return json({ error: 'host_status_unavailable' }, 503)
    }

    if (!isDeviceId(id)) return json({ error: 'device_not_found' }, 404)
    try {
      const device = await devices.get(id)
      if (!device) return json({ error: 'device_not_found' }, 404)
      const status = await connections.read(device, reconnect)
      if (fresh || !device.hardware || device.hardware.gpuInventoryIncomplete) {
        await rememberHardware(id, status, fresh, version, connectionKey(device))
      }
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
          const local = await devices.updateLocal(body.local)
          await syncPromptDevices()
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
          await syncPromptDevices()
          ctx.logger.info('[device-overview] SSH device updated')
          return json({ devices: [summarizeDevice(updated)] })
        }
        if (body.action === 'delete') {
          await devices.remove(body.id)
          refreshVersions.delete(body.id)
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

      const added: DeviceSummary[] = []
      for (const device of requested) added.push(summarizeDevice(await devices.add(device)))
      await syncPromptDevices()
      return json({ devices: added })
    } catch (error) {
      if (error instanceof Error && error.message === 'duplicate_ssh_device') return json({ error: error.message }, 409)
      if (error instanceof Error && error.message === 'invalid_local_device') return json({ error: error.message }, 400)
      return json({ error: 'devices_unavailable' }, 503)
    }
  })
}
