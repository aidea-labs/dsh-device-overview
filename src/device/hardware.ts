/** 模型可用的静态硬件信息。和页面实时读数分开保存，避免负载变化影响系统提示。 */
import type { HostStatus } from './status.js'

export interface HardwareSnapshot {
  hostname: string | null
  cpu: { model: string | null; cores: number | null }
  gpu: { model: string; cores: number | null; sharedMemory: boolean } | null
  memoryTotalBytes: number | null
  diskTotalBytes: number | null
}

export function captureHardware(status: HostStatus): HardwareSnapshot {
  return {
    hostname: status.hostname,
    cpu: { model: status.cpu.model, cores: status.cpu.cores },
    gpu: status.gpu ? {
      model: status.gpu.model, cores: status.gpu.cores, sharedMemory: status.gpu.sharedMemory,
    } : null,
    memoryTotalBytes: status.memory?.totalBytes ?? null,
    diskTotalBytes: status.disk?.totalBytes ?? null,
  }
}

/** 从旧版或手动修改过的配置恢复，始终只接收明确列出的静态字段。 */
export function parseHardware(value: unknown): HardwareSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const hardware = value as Partial<HardwareSnapshot>
  const validText = (text: unknown): text is string | null => text === null || typeof text === 'string'
  const validCount = (count: unknown): count is number | null => count === null ||
    (typeof count === 'number' && Number.isSafeInteger(count) && count > 0)
  if (!validText(hardware.hostname) || !hardware.cpu || !validText(hardware.cpu.model) ||
      !validCount(hardware.cpu.cores) || !validCount(hardware.memoryTotalBytes) || !validCount(hardware.diskTotalBytes)) return undefined
  const gpu = hardware.gpu
  if (gpu !== null && (!gpu || typeof gpu.model !== 'string' || !validCount(gpu.cores) || typeof gpu.sharedMemory !== 'boolean')) return undefined
  return {
    hostname: hardware.hostname,
    cpu: { model: hardware.cpu.model, cores: hardware.cpu.cores },
    gpu: gpu ? { model: gpu.model, cores: gpu.cores, sharedMemory: gpu.sharedMemory } : null,
    memoryTotalBytes: hardware.memoryTotalBytes,
    diskTotalBytes: hardware.diskTotalBytes,
  }
}
