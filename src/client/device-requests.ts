/** 主机插件的请求统一处理有界等待和可翻译的错误码。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { namespace } from './locales.js'
import { DEVICES_PATH, type DeviceActionRequest, type AddDevicesRequest } from '../device/status.js'

type Translate = PropsLocale<typeof namespace>['t']

export async function requestDevice<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(10_000)
  const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout
  const response = await fetch(path, { ...init, cache: 'no-store', signal })
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'ssh_unavailable')
  return data as T
}

export function saveDevice<T>(request: AddDevicesRequest | DeviceActionRequest): Promise<T> {
  return requestDevice<T>(DEVICES_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
}

export function explainSshError(t: Translate, code: string): string {
  switch (code) {
    case 'ssh_host_key': return t('sshHostKey')
    case 'ssh_auth': return t('sshAuthFailed')
    case 'ssh_timeout':
    case 'TimeoutError': return t('sshTimedOut')
    case 'ssh_missing': return t('sshClientMissing')
    case 'ssh_platform': return t('sshPlatformUnsupported')
    case 'invalid_ssh_device': return t('invalidSshDevice')
    case 'ssh_alias_unavailable': return t('sshAliasUnavailable')
    case 'duplicate_ssh_device': return t('duplicateSshDevice')
    case 'device_not_found': return t('deviceNotFound')
    default: return t('sshUnavailable')
  }
}

export function requestError(error: unknown): string {
  return error instanceof Error ? error.name === 'TimeoutError' ? error.name : error.message : 'ssh_unavailable'
}
