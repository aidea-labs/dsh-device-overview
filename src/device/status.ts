/** 浏览器可读取的主机字段。采集路径和系统原始返回值留在主机进程。 */
export const HOST_STATUS_PATH = '/api/dsh-device-overview/status'

export interface Capacity {
  totalBytes: number
  usedBytes: number
}

export interface HostStatus {
  hostname: string | null
  cpu: { model: string | null; cores: number | null; load: number | null }
  gpu: { model: string; cores: number | null; load: number | null; sharedMemory: boolean } | null
  memory: Capacity | null
  disk: Capacity | null
}
