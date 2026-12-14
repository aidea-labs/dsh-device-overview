export const namespace = 'deviceOverview'

const en = {
  page: 'Host Management',
  refresh: 'Refresh',
  retry: 'Retry',
  error: 'Could not read the host status.',
  stale: 'Could not refresh. Showing the last reading.',
  devices: 'Devices',
  device: 'Device',
  local: 'Local device',
  available: 'Available',
  connecting: 'Connecting',
  unavailable: 'Unavailable',
  cores: '{count} cores',
  cpuLoad: 'Current load',
  gpu: 'GPU',
  sharedMemory: 'Shared memory',
  gpuLoad: 'Current load {value}',
  gpuLoadUnavailable: 'Live load unavailable',
  memory: 'Memory',
  disk: 'Disk',
  total: '{value} total',
  memoryUsed: 'Memory used',
  diskUsed: 'DSH data volume used',
}

const zh: Record<keyof typeof en, string> = {
  page: '主机管理',
  refresh: '刷新',
  retry: '重试',
  error: '暂时无法读取主机状态。',
  stale: '刷新失败，显示上次读取的状态。',
  devices: '设备列表',
  device: '设备',
  local: '本地设备',
  available: '可用',
  connecting: '正在连接',
  unavailable: '暂不可用',
  cores: '{count} 核',
  cpuLoad: '当前负载',
  gpu: 'GPU',
  sharedMemory: '共享内存',
  gpuLoad: '当前负载 {value}',
  gpuLoadUnavailable: '实时负载暂不可用',
  memory: '内存',
  disk: '磁盘',
  total: '共 {value}',
  memoryUsed: '已用内存',
  diskUsed: 'DSH 数据所在磁盘已用',
}

export const dictionaries = { en, zh }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    deviceOverview: keyof typeof en
  }
}
