/** 监控探针和模型执行远端命令共用相同的 SSH 连接参数。 */
import type { SshDeviceInput } from './status.js'

export const SSH_IDLE_SECONDS = 300

const SSH_OPTIONS = [
  '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'VerifyHostKeyDNS=no',
  '-o', 'CheckHostIP=no', '-o', 'UpdateHostKeys=no', '-o', 'ClearAllForwardings=yes',
  '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
  '-o', 'ConnectTimeout=4', '-o', 'ConnectionAttempts=1',
]

type ConnectionOptions = Pick<SshDeviceInput, 'destination' | 'port' | 'identityFile'>

export function sshArguments(device: ConnectionOptions, controlPath?: string): string[] {
  const args = [...SSH_OPTIONS]
  if (controlPath) {
    args.push('-o', 'ControlMaster=auto', '-o', `ControlPersist=${SSH_IDLE_SECONDS}`, '-S', controlPath,
      '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3')
  } else {
    args.push('-o', 'ControlMaster=no', '-o', 'ControlPath=none')
  }
  if (device.port !== undefined) args.push('-p', String(device.port))
  if (device.identityFile) args.push('-o', 'IdentitiesOnly=yes', '-i', device.identityFile)
  args.push('--', device.destination)
  return args
}

export function sshCommand(device: ConnectionOptions, controlPath?: string): string {
  const args = sshArguments(device, controlPath)
  const quote = (value: string) => /^[a-z0-9_@./:=+-]+$/i.test(value) ? value
    : `'${value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''")}'`
  return ['ssh', ...args.map(quote)].join(' ')
}
