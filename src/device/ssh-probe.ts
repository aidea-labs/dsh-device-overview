/** 通过系统 OpenSSH 执行固定的只读探针。设备输入只作为 SSH 参数使用。 */
import { execFile } from 'node:child_process'
import type { Capacity, HostStatus } from './status.js'
import type { SshDevice } from './ssh-devices.js'

export type SshProbeFailure = 'ssh_host_key' | 'ssh_auth' | 'ssh_timeout' | 'ssh_missing' | 'ssh_platform' | 'ssh_unavailable'

export class SshProbeError extends Error {
  constructor(readonly code: SshProbeFailure) {
    super(code)
  }
}

const SSH_OPTIONS = [
  '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'VerifyHostKeyDNS=no',
  '-o', 'CheckHostIP=no', '-o', 'UpdateHostKeys=no', '-o', 'ClearAllForwardings=yes',
  '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
  '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
  '-o', 'ConnectTimeout=4', '-o', 'ConnectionAttempts=1',
]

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
      timeout 1 nvidia-smi --query-gpu=name,utilization.gpu --format=csv,noheader,nounits 2>/dev/null |
        awk -F, 'NR==1 {printf "gpu\t%s\ngpuLoad\t%s\n",$1,$2}'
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
    field gpu "$(system_profiler SPDisplaysDataType -detailLevel mini -timeout 2 2>/dev/null |
      awk -F: '/Chipset Model:/ {sub(/^[[:space:]]+/, "", $2); print $2; exit}')"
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

function parseStatus(stdout: string): HostStatus {
  const lines = stdout.split(/\r?\n/)
  const start = lines.indexOf(FRAME)
  const end = lines.indexOf(END, start + 1)
  if (start < 0 || end < 0) throw new SshProbeError('ssh_unavailable')
  const fields = new Map(lines.slice(start + 1, end).flatMap(line => {
    const tab = line.indexOf('\t')
    return tab < 0 ? [] : [[line.slice(0, tab), line.slice(tab + 1)] as const]
  }))
  const platform = fields.get('platform')
  if (platform !== 'Darwin' && platform !== 'Linux') throw new SshProbeError('ssh_platform')
  const gpu = label(fields.get('gpu'))
  const cores = numeric(fields.get('cores'))
  return {
    hostname: label(fields.get('hostname')?.replace(/\.local$/i, '')),
    cpu: {
      model: label(fields.get('cpu')),
      cores: cores && Number.isSafeInteger(cores) ? cores : null,
      load: load(fields.get('load')),
    },
    gpu: gpu ? { model: gpu, cores: null, load: load(fields.get('gpuLoad')), sharedMemory: false } : null,
    memory: capacity(fields.get('memoryTotal'), fields.get('memoryUsed')),
    disk: capacity(fields.get('diskTotal'), fields.get('diskUsed')),
  }
}

export function readSshHost(device: SshDevice): Promise<HostStatus> {
  const args = [...SSH_OPTIONS]
  if (device.port !== undefined) args.push('-p', String(device.port))
  if (device.identityFile) args.push('-o', 'IdentitiesOnly=yes', '-i', device.identityFile)
  args.push('--', device.destination, 'sh -s')

  return new Promise((resolve, reject) => {
    const child = execFile('ssh', args, {
      timeout: 8500, maxBuffer: 64 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C' },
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
