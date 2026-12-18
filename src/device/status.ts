/** 浏览器可读取的主机字段。采集路径和系统原始返回值留在主机进程。 */
export const HOST_STATUS_PATH = '/api/dsh-device-overview/status'

export interface Capacity {
  totalBytes: number
  usedBytes: number
}

export interface GpuStatus {
  /** 驱动报告的设备编号，未提供时用 null。 */
  index: number | null
  pciBusId: string | null
  model: string
  cores: number | null
  load: number | null
  sharedMemory: boolean
}

export interface HostStatus {
  hostname: string | null
  cpu: { model: string | null; cores: number | null; load: number | null }
  gpu: GpuStatus[]
  memory: Capacity | null
  disk: Capacity | null
}

export const DEVICES_PATH = '/api/dsh-device-overview/devices'
export const SSH_CONFIG_PATH = '/api/dsh-device-overview/ssh-config'

export interface DeviceSummary {
  id: string
  name: string
  alias?: string
}

export interface SshDeviceInput {
  destination: string
  name?: string
  port?: number
  identityFile?: string
}

export interface SshDeviceConfiguration extends DeviceSummary {
  destination: string
  port?: number
  identityFile?: string
}

export interface LocalDevicePreferences {
  name?: string
  hidden: boolean
}

export interface DeviceListResponse {
  devices: DeviceSummary[]
  local: LocalDevicePreferences
}

export type AddDevicesRequest = { aliases: string[] } | { device: SshDeviceInput }
export type EditDeviceRequest = { action: 'edit'; id: string; device: SshDeviceInput }
export type DeviceActionRequest = EditDeviceRequest | { action: 'delete'; id: string }
  | { action: 'local'; local: Partial<LocalDevicePreferences> }

export const LOCAL_DEVICE = 'local'
