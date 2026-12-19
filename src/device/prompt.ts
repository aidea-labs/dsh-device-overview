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
  const gpus = hardware.gpu.map((card, i) => {
    const label = card.index !== null ? `GPU ${card.index}` : hardware.gpu.length > 1 ? `GPU (card ${i + 1})` : 'GPU'
    const detail = [card.model, cores(card.cores), card.sharedMemory ? 'shared memory' : null,
      card.pciBusId ? `PCI bus ${card.pciBusId}` : null].filter(Boolean).join(', ')
    return `- ${label}: ${detail}`
  })
  if (!gpus.length) gpus.push('- GPU: Unknown')
  if (hardware.gpuInventoryIncomplete) gpus.push('- GPU list: Incomplete previous snapshot; refresh the device to enumerate all cards.')
  const volume = kind === 'local' ? 'DSH data volume' : 'remote home volume'
  return [
    `- CPU: ${cpu}`,
    ...gpus,
    `- Memory: ${gib(hardware.memoryTotalBytes)}`,
    `- Storage (${volume}): ${gib(hardware.diskTotalBytes)}`,
  ]
}

/** 使用本次启动及手动检查确认的设备快照生成固定英文系统提示。 */
export function loadPrompt(devices: readonly PromptDevice[]): string {
  if (!devices.length) return '# Verified devices\n\nNo devices are currently verified for this inventory.'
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
  const heading = ['# Verified devices', 'SSH availability reflects the last DSH startup or manual device check. Use this inventory when describing available devices.']
  if (devices.some(device => device.kind === 'ssh' && device.controlPath)) {
    heading.push('Use the provided SSH command as the prefix for remote commands to reuse the DSH-managed connection.')
  }
  return [...heading, ...sections].join('\n\n')
}
