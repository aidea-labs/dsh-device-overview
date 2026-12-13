/** 将本机只读状态接到 DSH 的已认证请求入口。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-app-boot'
import { readLocalHost } from './device/overview.js'
import { HOST_STATUS_PATH, type HostStatus } from './device/status.js'

export const name = 'device-overview'
export const inject = ['connection', 'profileContext']

const CACHE_MS = 1000
const NO_CACHE = { 'Cache-Control': 'no-store' }

export function apply(ctx: Context): void {
  const directory = ctx.profileContext.home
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

  ctx.effect(() => ctx.connection.fetch.register({
    path: HOST_STATUS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch() {
      try {
        const status = await read()
        if (status) return Response.json(status, { headers: NO_CACHE })
      } catch {
        if (lastHealth !== 'unavailable') ctx.logger.warn('[device-overview] Sampling unavailable')
        lastHealth = 'unavailable'
      }
      return Response.json({ error: 'host_status_unavailable' }, { status: 503, headers: NO_CACHE })
    },
  }), 'device-overview: read local host status')
}
