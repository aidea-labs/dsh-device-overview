/** 模型可用的静态硬件信息。和页面实时读数分开保存，避免负载变化影响系统提示。 */
import type { GpuStatus, HostStatus } from './status.js'

export type GpuHardware = Omit<GpuStatus, 'load'>

export interface HardwareSnapshot {
  hostname: string | null
  cpu: { model: string | null; cores: number | null }
  gpu: GpuHardware[]
  /** 旧版仅保存首张卡，首次成功采样时补齐。 */
  gpuInventoryIncomplete?: true
  memoryTotalBytes: number | null
  diskTotalBytes: number | null
}

export function captureHardware(status: HostStatus): HardwareSnapshot {
  return {
    hostname: status.hostname,
    cpu: { model: status.cpu.model, cores: status.cpu.cores },
    gpu: status.gpu.map(({ index, pciBusId, model, cores, sharedMemory }) => ({ index, pciBusId, model, cores, sharedMemory })),
    memoryTotalBytes: status.memory?.totalBytes ?? null,
    diskTotalBytes: status.disk?.totalBytes ?? null,
  }
}

/** 从旧版或手动修改过的配置恢复，始终只接收明确列出的静态字段。 */
export function parseHardware(value: unknown): HardwareSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const hardware = value as Omit<Partial<HardwareSnapshot>, 'gpu'> & { gpu?: unknown }
  const validText = (text: unknown): text is string | null => text === null || typeof text === 'string'
  const validCount = (count: unknown): count is number | null => count === null ||
    (typeof count === 'number' && Number.isSafeInteger(count) && count > 0)
  if (!validText(hardware.hostname) || !hardware.cpu || !validText(hardware.cpu.model) ||
      !validCount(hardware.cpu.cores) || !validCount(hardware.memoryTotalBytes) || !validCount(hardware.diskTotalBytes)) return undefined
  if (hardware.gpu === undefined) return undefined
  const legacy = !Array.isArray(hardware.gpu) || hardware.gpuInventoryIncomplete === true
  const records = Array.isArray(hardware.gpu) ? hardware.gpu : hardware.gpu === null ? [] : [hardware.gpu]
  const gpu: GpuHardware[] = []
  for (const record of records) {
    if (!record || typeof record !== 'object') return undefined
    const card = record as Partial<GpuHardware>
    const index = card.index ?? null
    const pciBusId = card.pciBusId ?? null
    if (typeof card.model !== 'string' || !validCount(card.cores) || typeof card.sharedMemory !== 'boolean' ||
        (index !== null && (!Number.isSafeInteger(index) || index < 0)) || !validText(pciBusId)) return undefined
    gpu.push({ index, pciBusId, model: card.model, cores: card.cores, sharedMemory: card.sharedMemory })
  }
  return {
    hostname: hardware.hostname,
    cpu: { model: hardware.cpu.model, cores: hardware.cpu.cores },
    gpu,
    ...(legacy ? { gpuInventoryIncomplete: true } : {}),
    memoryTotalBytes: hardware.memoryTotalBytes,
    diskTotalBytes: hardware.diskTotalBytes,
  }
}
