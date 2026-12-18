/** 并行读取 DSH 所在主机的资源。单个指标失败时仍保留其余读数。 */
import { statfs } from 'node:fs/promises'
import { hostname } from 'node:os'
import { parse } from 'node:path'
import si from 'systeminformation'
import type { Capacity, HostStatus } from './status.js'

const PROBE_TIMEOUT_MS = 3000

function label(value: string | undefined): string | null {
  return value?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || null
}

function positiveInteger(value: number | string | null | undefined): number | null {
  const count = typeof value === 'string' ? Number(value) : value
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : null
}

function percent(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
}

function capacity(total: number, available: number): Capacity | null {
  if (!positiveInteger(total) || !Number.isSafeInteger(available) || available < 0 || available > total) return null
  return { totalBytes: total, usedBytes: total - available }
}

async function bounded<T>(probe: () => T | Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(probe),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS) }),
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function diskCapacity(directory: string): Promise<Capacity | null> {
  try {
    const disk = await statfs(directory)
    return capacity(disk.blocks * disk.bsize, disk.bfree * disk.bsize)
  } catch (error) {
    if (process.platform !== 'win32') throw error
    // Windows 上暂时只接受 DSH 数据目录所属盘符的结果，等我有钱了买一个 Windows 机器，插上两根内存和硬盘的那种！
    const root = parse(directory).root.replace(/[\\/]+$/, '').toLowerCase()
    if (!/^[a-z]:$/.test(root)) return null
    const disks = await si.fsSize(root)
    const disk = disks.find(item => item.mount.replace(/[\\/]+$/, '').toLowerCase() === root)
    return disk ? capacity(disk.size, disk.size - disk.used) : null
  }
}

export async function readLocalHost(directory: string): Promise<HostStatus> {
  const [host, cpu, load, graphics, memory, disk] = await Promise.all([
    bounded(hostname),
    bounded(() => si.cpu()),
    bounded(() => si.currentLoad()),
    bounded(() => si.graphics()),
    bounded(() => si.mem()),
    bounded(() => diskCapacity(directory)),
  ])
  return {
    hostname: label(host?.replace(/\.local$/i, '')),
    cpu: {
      model: label(cpu?.brand),
      cores: positiveInteger(cpu?.cores),
      load: percent(load?.currentLoad),
    },
    gpu: (graphics?.controllers ?? []).flatMap(controller => {
      const model = label(controller.model)
      if (!model) return []
      return [{
        model,
        index: null,
        pciBusId: label(controller.pciBus || controller.busAddress),
        cores: positiveInteger(controller.cores),
        load: percent(controller.utilizationGpu),
        sharedMemory: controller.vramDynamic === true,
      }]
    }),
    memory: memory ? capacity(memory.total, memory.available) : null,
    disk,
  }
}
