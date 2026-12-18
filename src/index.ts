/** 将设备列表和只读主机状态接到 DSH 的已认证请求入口。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-app-boot'
import { join } from 'node:path'
import { readLocalHost } from './device/overview.js'
import { readSshAliases } from './device/ssh-config.js'
import { isDeviceId, parseSshDevice, SshDevices, summarizeDevice, type SshDevice } from './device/ssh-devices.js'
import { readSshHost, SshProbeError } from './device/ssh-probe.js'
import { DEVICES_PATH, HOST_STATUS_PATH, LOCAL_DEVICE, SSH_CONFIG_PATH, type DeviceSummary, type HostStatus } from './device/status.js'

export const name = 'device-overview'
export const inject = ['connection', 'profileContext']

const CACHE_MS = 1000
const NO_CACHE = { 'Cache-Control': 'no-store' }

export function apply(ctx: Context): void {
  const directory = ctx.profileContext.home
  const devices = new SshDevices(join(ctx.profileContext.dir, 'device-overview'))
  const remotePending = new Map<string, Promise<HostStatus>>()
  let pending: Promise<HostStatus | null> | undefined
  let latest: { status: HostStatus | null; expiresAt: number } | undefined
  let lastHealth: 'ready' | 'partial' | 'unavailable' | undefined

  function read(): Promise<HostStatus | null> {
    if (latest && latest.expiresAt > Date.now()) return Promise.resolve(latest.status)
    // 多个页面同时刷新时，共用一次探测。采样始终由页面请求触发。
    pending ??= readLocalHost(directory)
      .then(status => {
        const available = [
          status.cpu.model !== null || status.cpu.cores !== null || status.cpu.load !== null,
          status.gpu !== null,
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

  register(HOST_STATUS_PATH, ['GET'], async request => {
    const id = new URL(request.url).searchParams.get('device') ?? LOCAL_DEVICE
    if (id === LOCAL_DEVICE) {
      try {
        const status = await read()
        if (status) return json(status)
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
      // 同一台设备的并发读取共享一次 SSH 请求。
      let pending = remotePending.get(id)
      if (!pending) {
        pending = readSshHost(device).finally(() => { remotePending.delete(id) })
        remotePending.set(id, pending)
      }
      return json(await pending)
    } catch (error) {
      return json({ error: error instanceof SshProbeError ? error.code : 'ssh_unavailable' }, 503)
    }
  })

  register(SSH_CONFIG_PATH, ['GET'], async () => {
    try {
      const [aliases, saved] = await Promise.all([readSshAliases(), devices.list()])
      const savedIds = new Set(saved.map(device => device.id))
      return json({ aliases: aliases.filter(alias => {
        const device = parseSshDevice({ destination: alias }, alias)
        return device && !savedIds.has(device.id)
      }) })
    } catch {
      return json({ error: 'ssh_config_unavailable' }, 503)
    }
  })

  register(DEVICES_PATH, ['GET', 'POST'], async request => {
    if (request.method === 'GET') {
      try {
        return json({ devices: (await devices.list()).map(summarizeDevice) })
      } catch {
        return json({ error: 'devices_unavailable' }, 503)
      }
    }

    let body: unknown
    try { body = await request.json() } catch { return json({ error: 'invalid_ssh_device' }, 400) }
    if (!body || typeof body !== 'object') return json({ error: 'invalid_ssh_device' }, 400)

    try {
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
      return json({ devices: added })
    } catch {
      return json({ error: 'devices_unavailable' }, 503)
    }
  })
}
