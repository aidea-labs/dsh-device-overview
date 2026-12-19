/** 面向模型的只读实时状态查询。设备清单由启动及手动验证决定，工具只采集指标。 */
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { SshProbeError } from './ssh-probe.js'
import { LOCAL_DEVICE, type Capacity, type HostStatus } from './status.js'

export interface DeviceStatusTarget {
  id: string
  name: string
  kind: 'local' | 'ssh'
  checking(): boolean
  read(): Promise<HostStatus | null>
}

/** 同名设备也必须分别保留。通常直接以显示名称为键，冲突时附加稳定后缀。 */
function namedTargets(targets: readonly DeviceStatusTarget[]) {
  const counts = new Map<string, number>()
  for (const target of targets) counts.set(target.name, (counts.get(target.name) ?? 0) + 1)
  const occupied = new Set(counts.keys())
  return targets.map(target => {
    let key = target.name
    if ((counts.get(target.name) ?? 0) > 1) {
      key = `${target.name} (${target.id === LOCAL_DEVICE ? 'local' : target.id.slice(0, 8)})`
      while (occupied.has(key)) key = `${key} (${target.id})`
      occupied.add(key)
    }
    return { key, target }
  })
}

/** 采样由共享连接服务管理；取消工具只取消本次等待，不中断其他正在读取同一设备的请求。 */
function waitForReading<T>(reading: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort)
    const abort = () => { cleanup(); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    reading.then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) abort()
  })
}

function capacityInGiB(capacity: Capacity | null): { totalGiB: number; usedGiB: number } | null {
  if (!capacity) return null
  return {
    totalGiB: Number((capacity.totalBytes / 1024 ** 3).toFixed(1)),
    usedGiB: Number((capacity.usedBytes / 1024 ** 3).toFixed(1)),
  }
}

async function readTarget(target: DeviceStatusTarget, signal: AbortSignal) {
  signal.throwIfAborted()
  const kind = target.kind
  const unavailable = { kind, hostname: null, cpu: null, gpu: null, memory: null, disk: null }
  if (kind === 'ssh' && target.checking()) return { ...unavailable, status: 'connecting' as const, error: null }
  try {
    const result = await waitForReading(target.read(), signal)
    signal.throwIfAborted()
    if (!result) return {
      ...unavailable, status: kind === 'local' ? 'connected' as const : 'disconnected' as const,
      error: kind === 'local' ? 'host_status_unavailable' : 'ssh_unavailable',
    }
    return {
      status: 'connected' as const,
      kind,
      hostname: result.hostname,
      cpu: { ...result.cpu },
      gpu: result.gpu.map(card => ({ ...card })),
      memory: capacityInGiB(result.memory),
      disk: capacityInGiB(result.disk),
      error: null,
    }
  } catch (error) {
    signal.throwIfAborted()
    return {
      ...unavailable,
      status: kind === 'local' ? 'connected' as const : 'disconnected' as const,
      error: error instanceof SshProbeError ? error.code : kind === 'local' ? 'host_status_unavailable' : 'ssh_unavailable',
    }
  }
}

export function createDeviceStatusTool(getTargets: () => readonly DeviceStatusTarget[], concurrency: number) {
  return defineTool({
    name: 'get_device_status',
    host: 'independent',
    description: 'Get live status and hardware resource usage for devices in DSH\'s verified device inventory. Returns a JSON object keyed by device display name (with a suffix for duplicate names). Each entry has status connected, connecting (a probe is in progress), or disconnected, plus CPU and GPU loads in percent and memory and disk capacities in GiB when available. Use this tool when current resource usage or connectivity is needed. It does not change the verified inventory.',
    parameters: {
      device_name: { type: 'string', description: 'Optional exact device name or disambiguated key. Omit to query all verified devices.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute({ device_name }, exec) {
      exec.signal.throwIfAborted()
      const targets = namedTargets(getTargets())
      const selected = device_name === undefined ? targets : targets.filter(({ key }) => key === device_name)
      if (device_name !== undefined && !selected.length) {
        throw new ToolArgsError([`Unknown verified device ${JSON.stringify(device_name)}. Available device keys: ${JSON.stringify(targets.map(({ key }) => key))}`])
      }
      const results: Array<readonly [string, Awaited<ReturnType<typeof readTarget>>]> = []
      for (let i = 0; i < selected.length; i += concurrency) {
        exec.signal.throwIfAborted()
        const batch = await Promise.allSettled(selected.slice(i, i + concurrency).map(async ({ key, target }) => {
          return [key, await readTarget(target, exec.signal)] as const
        }))
        exec.signal.throwIfAborted()
        for (const item of batch) {
          if (item.status === 'rejected') throw item.reason
          results.push(item.value)
        }
      }
      return Object.fromEntries(results)
    },
  })
}
