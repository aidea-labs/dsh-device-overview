import type { HardwareSnapshot } from './hardware.js'
import type { SshDeviceInput } from './status.js'
import { sshCommand } from './ssh-command.js'

export type PromptDevice = {
  name: string | null
  hardware: HardwareSnapshot | null
} & ({ kind: 'local' } | ({ kind: 'ssh'; controlPath?: string } & Pick<SshDeviceInput, 'destination' | 'port' | 'identityFile'>))

function gib(bytes: number | null): string {
  return bytes === null ? 'Unknown' : `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

function cores(count: number | null): string | null {
  return count === null ? null : `${count} ${count === 1 ? 'core' : 'cores'}`
}

function inlineCode(value: string): string {
  const delimiter = '`'.repeat(1 + Math.max(0, ...Array.from(value.matchAll(/`+/g), match => match[0].length)))
  const padding = value.includes('`') || /^\s|\s$/.test(value) ? ' ' : ''
  return `${delimiter}${padding}${value}${padding}${delimiter}`
}

function hardwareLines(hardware: HardwareSnapshot, kind: PromptDevice['kind']): string[] {
  const cpu = [hardware.cpu.model, cores(hardware.cpu.cores)].filter(Boolean).join(', ') || 'Unknown'
  const gpu = hardware.gpu
    ? [hardware.gpu.model, cores(hardware.gpu.cores), hardware.gpu.sharedMemory ? 'shared memory' : null].filter(Boolean).join(', ')
    : 'Unknown'
  const volume = kind === 'local' ? 'DSH data volume' : 'remote home volume'
  return [
    `- CPU: ${cpu}`,
    `- GPU: ${gpu}`,
    `- Memory: ${gib(hardware.memoryTotalBytes)}`,
    `- Storage (${volume}): ${gib(hardware.diskTotalBytes)}`,
  ]
}

/** 使用已保存的设备及硬件快照生成固定英文系统提示。 */
export function loadPrompt(devices: readonly PromptDevice[]): string {
  if (!devices.length) return ''
  const sections = devices.map(device => {
    const name = device.name ?? 'Local host'
    const lines = [`## ${inlineCode(name)} (${device.kind === 'local' ? 'local' : 'SSH'})`]
    if (device.kind === 'ssh') lines.push(`- Connect from the DSH host: ${inlineCode(sshCommand(device, device.controlPath))}`)
    if (device.hardware) {
      if (device.hardware.hostname && device.hardware.hostname !== name) lines.push(`- Hostname: ${inlineCode(device.hardware.hostname)}`)
      lines.push(...hardwareLines(device.hardware, device.kind))
    } else lines.push('- Hardware information: Not yet collected')
    return lines.join('\n')
  })
  const heading = ['# Available devices']
  if (devices.some(device => device.kind === 'ssh' && device.controlPath)) {
    heading.push('Use the provided SSH command as the prefix for remote commands to reuse the DSH-managed connection.')
  }
  return [...heading, ...sections].join('\n\n')
}
