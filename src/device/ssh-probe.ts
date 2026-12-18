/** 通过系统 OpenSSH 执行固定的只读探针。设备输入只作为 SSH 参数使用。 */
import { execFile } from 'node:child_process'
import type { Capacity, GpuStatus, HostStatus } from './status.js'
import type { SshDevice } from './ssh-devices.js'
import { sshArguments } from './ssh-command.js'

export type SshProbeFailure = 'ssh_host_key' | 'ssh_auth' | 'ssh_timeout' | 'ssh_missing' | 'ssh_platform' | 'ssh_unavailable'

export class SshProbeError extends Error {
  constructor(readonly code: SshProbeFailure) {
    super(code)
  }
}

const FRAME = 'DSH_DEVICE_OVERVIEW_V1'
const END = 'DSH_DEVICE_OVERVIEW_END'
const PROBE = String.raw`
LC_ALL=C
export LC_ALL
field() { printf '%s\t%s\n' "$1" "$2"; }
cpu_counters() {
  awk '/^cpu / {printf "%.0f %.0f\n", $2+$3+$4+$5+$6+$7+$8+$9, $5+$6; exit}' /proc/stat
}

printf '%s\n' 'DSH_DEVICE_OVERVIEW_V1'
platform=$(uname -s)
field platform "$platform"
field hostname "$(hostname)"
field cores "$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
case "$platform" in
  Linux)
    field cpu "$(awk -F: '/^(model name|Hardware)[[:space:]]*:/ {sub(/^[[:space:]]+/, "", $2); print $2; exit}' /proc/cpuinfo)"
    before=$(cpu_counters)
    sleep 0.2
    after=$(cpu_counters)
    field load "$(awk -v before="$before" -v after="$after" 'BEGIN {
      if (split(before,a) != 2 || split(after,b) != 2) exit
      elapsed=b[1]-a[1]; idle=b[2]-a[2]
      if (elapsed>0 && idle>=0 && idle<=elapsed) printf "%.1f", 100*(elapsed-idle)/elapsed
    }')"
    awk '/^MemTotal:/ {total=$2} /^MemAvailable:/ {available=$2}
      END {if (total>0 && available>0) printf "memoryTotal\t%.0f\nmemoryUsed\t%.0f\n", total*1024,(total-available)*1024}' /proc/meminfo
    if command -v nvidia-smi >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then
      timeout 3 nvidia-smi --query-gpu=index,pci.bus_id,name,utilization.gpu --format=csv,noheader,nounits 2>/dev/null |
        awk -F, 'function trim(s) {sub(/^[[:space:]]+/,"",s); sub(/[[:space:]]+$/,"",s); return s}
          NF>=4 && trim($1) ~ /^[0-9]+$/ {
            name=$3; for (i=4;i<NF;i++) name=name "," $i
            printf "gpu\t%s\t%s\t%s\t\t%s\tfalse\n",trim($1),trim($2),trim(name),trim($NF)
          }'
    fi
    ;;
  Darwin)
    field cpu "$(sysctl -n machdep.cpu.brand_string 2>/dev/null)"
    field load "$(top -l 2 -s 1 -n 0 2>/dev/null | awk '/^CPU usage:/ {idle=$7} END {
      if (idle ~ /%$/) printf "%.1f",100-idle
    }')"
    field memoryTotal "$(sysctl -n hw.memsize 2>/dev/null)"
    vm_stat 2>/dev/null | awk -v size="$(sysctl -n vm.pagesize 2>/dev/null)"       '/^Anonymous pages:/ {anonymous=$NF} /^Pages purgeable:/ {purgeable=$NF}
       /^Pages wired down:/ {wired=$NF} /^Pages occupied by compressor:/ {compressed=$NF}
       END {if (anonymous!="" && wired!="" && size>0) printf "memoryUsed\t%.0f\n",(anonymous-purgeable+wired+compressed)*size}'
    system_profiler SPDisplaysDataType -detailLevel mini -timeout 2 2>/dev/null |
      awk 'function value(s) {sub(/^[^:]*:[[:space:]]*/,"",s); sub(/[[:space:]]+$/,"",s); return s}
        function emit() {if (name!="") printf "gpu\t\t\t%s\t%s\t\t%s\n",name,cores,shared}
        /^[[:space:]]*Chipset Model:/ {emit(); name=value($0); cores=""; shared="false"; next}
        /^[[:space:]]*Total Number of Cores:/ && name!="" {cores=value($0)}
        /^[[:space:]]*Bus:/ && name!="" {shared=value($0)=="Built-In" ? "true" : "false"}
        END {emit()}'
    ;;
esac
df -Pk "$HOME" 2>/dev/null | awk 'END {
  if ($2>0 && $3>=0) printf "diskTotal\t%.0f\ndiskUsed\t%.0f\n",$2*1024,$3*1024
}'
printf '%s\n' 'DSH_DEVICE_OVERVIEW_END'
`

function numeric(value: string | undefined): number | null {
  const parsed = value?.trim() ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function label(value: string | undefined): string | null {
  return value?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || null
}

function load(value: string | undefined): number | null {
  const percent = numeric(value)
  return percent !== null && percent <= 100 ? percent : null
}

function capacity(total: string | undefined, used: string | undefined): Capacity | null {
  const totalBytes = numeric(total)
  const usedBytes = numeric(used)
  return totalBytes !== null && totalBytes > 0 && Number.isSafeInteger(totalBytes)
    && usedBytes !== null && Number.isSafeInteger(usedBytes) && usedBytes <= totalBytes
    ? { totalBytes, usedBytes } : null
}

/** 每行携带一张卡的全部字段，避免同型号或多行 GPU 被合并覆盖。 */
function parseGpu(row: string): GpuStatus | null {
  const [index, pciBusId, model, cores, gpuLoad, sharedMemory] = row.split('\t')
  const name = label(model)
  if (!name || (sharedMemory !== 'true' && sharedMemory !== 'false')) return null
  const driverIndex = numeric(index)
  const coreCount = numeric(cores)
  return {
    index: driverIndex !== null && Number.isSafeInteger(driverIndex) ? driverIndex : null,
    pciBusId: label(pciBusId),
    model: name,
    cores: coreCount && Number.isSafeInteger(coreCount) ? coreCount : null,
    load: load(gpuLoad),
    sharedMemory: sharedMemory === 'true',
  }
}

function parseStatus(stdout: string): HostStatus {
  const lines = stdout.split(/\r?\n/)
  const start = lines.indexOf(FRAME)
  const end = lines.indexOf(END, start + 1)
  if (start < 0 || end < 0) throw new SshProbeError('ssh_unavailable')
  const rows = lines.slice(start + 1, end).flatMap(line => {
    const tab = line.indexOf('\t')
    return tab < 0 ? [] : [[line.slice(0, tab), line.slice(tab + 1)] as const]
  })
  const fields = new Map(rows.filter(([key]) => key !== 'gpu'))
  const platform = fields.get('platform')
  if (platform !== 'Darwin' && platform !== 'Linux') throw new SshProbeError('ssh_platform')
  const cores = numeric(fields.get('cores'))
  return {
    hostname: label(fields.get('hostname')?.replace(/\.local$/i, '')),
    cpu: {
      model: label(fields.get('cpu')),
      cores: cores && Number.isSafeInteger(cores) ? cores : null,
      load: load(fields.get('load')),
    },
    gpu: rows.flatMap(([key, value]) => {
      const card = key === 'gpu' ? parseGpu(value) : null
      return card ? [card] : []
    }),
    memory: capacity(fields.get('memoryTotal'), fields.get('memoryUsed')),
    disk: capacity(fields.get('diskTotal'), fields.get('diskUsed')),
  }
}

export function readSshHost(device: SshDevice, controlPath?: string, signal?: AbortSignal): Promise<HostStatus> {
  const args = ['-T', ...sshArguments(device, controlPath), 'sh -s']

  return new Promise((resolve, reject) => {
    const child = execFile('ssh', args, {
      timeout: 8500, maxBuffer: 64 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C' }, signal,
    }, (error, stdout, stderr) => {
      if (error) {
        const code = error.code === 'ENOENT' ? 'ssh_missing'
          : /host key verification failed|remote host identification has changed/i.test(stderr) ? 'ssh_host_key'
          : /permission denied|too many authentication failures/i.test(stderr) ? 'ssh_auth'
          : error.killed || /timed? out/i.test(stderr) ? 'ssh_timeout' : 'ssh_unavailable'
        reject(new SshProbeError(code))
        return
      }
      try { resolve(parseStatus(stdout)) } catch (failure) { reject(failure) }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(PROBE)
  })
}
