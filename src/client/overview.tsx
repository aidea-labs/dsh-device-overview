/** 只在页面挂载后读取主机状态，离页即取消请求并清除下一次刷新。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CircuitBoard, Cpu, HardDrive, Laptop, MemoryStick, RefreshCw } from 'lucide-react'
import { HOST_STATUS_PATH, type Capacity, type HostStatus } from '../device/status.js'
import type { namespace } from './locales.js'

const REFRESH_MS = 5000
const REQUEST_TIMEOUT_MS = 6000
const gib = (value: number) => `${(value / 1024 ** 3).toFixed(1)} GiB`
const percent = (value: number) => `${value.toFixed(1)}%`

function useHostStatus() {
  const [status, setStatus] = useState<HostStatus>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const refresh = useRef<() => void>(() => {})

  useEffect(() => {
    const page = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let loading = false

    const read = async () => {
      if (page.signal.aborted || loading) return
      clearTimeout(timer)
      loading = true
      setLoading(true)
      try {
        const response = await fetch(HOST_STATUS_PATH, {
          cache: 'no-store',
          signal: AbortSignal.any([page.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        })
        if (!response.ok) throw new Error('host_status_unavailable')
        const result: HostStatus = await response.json()
        if (!page.signal.aborted) {
          setStatus(result)
          setFailed(false)
        }
      } catch {
        if (!page.signal.aborted) setFailed(true)
      } finally {
        loading = false
        if (!page.signal.aborted) {
          setLoading(false)
          timer = setTimeout(read, REFRESH_MS)
        }
      }
    }

    refresh.current = () => { void read() }
    void read()
    return () => {
      page.abort()
      clearTimeout(timer)
    }
  }, [])

  return { status, loading, failed, refresh: () => refresh.current() }
}

interface MetricProps {
  icon: ReactNode
  label: string
  detail?: string
  value: string
  load: number | null
  caption: string
  compact?: boolean
}

function Metric({ icon, label, detail, value, load, caption, compact }: MetricProps) {
  return (
    <article className="dsh-host-metric" aria-label={label}>
      <div className="dsh-host-metric-head">
        <span>{icon}{label}</span>
        {detail && <small>{detail}</small>}
      </div>
      <strong className={compact ? 'dsh-host-metric-compact' : undefined}>{value}</strong>
      <div className="dsh-host-meter" data-unknown={load === null} aria-hidden="true">
        {load !== null && <span style={{ width: `${load}%` }} />}
      </div>
      <p>{caption}</p>
    </article>
  )
}

function usedPercent(value: Capacity | null): number | null {
  return value && value.totalBytes > 0 ? value.usedBytes / value.totalBytes * 100 : null
}

type PageProps = PropsLocale<typeof namespace>

export function HostOverview({ t }: PageProps) {
  const { status, loading, failed, refresh } = useHostStatus()
  const title = t('page')
  const host = status?.hostname ?? t('local')
  // 已有读数时维持可用状态，首次读取和失败后重试才显示正在连接。
  const connecting = loading && (!status || failed)
  const connection = connecting ? 'connecting' : status && !failed ? 'available' : 'unavailable'
  const connectionLabel = t(connection)
  const unavailable = t('unavailable')
  const cpuLoad = status?.cpu.load ?? null
  const gpuLoad = status?.gpu?.load ?? null
  const memoryLoad = usedPercent(status?.memory ?? null)
  const diskLoad = usedPercent(status?.disk ?? null)

  return (
    <section className="dsh-host-page" aria-label={title} aria-busy={loading && !status}>
      <header className="dsh-host-header">
        <h1>{title}</h1>
        <button className="dsh-host-button" type="button" disabled={loading} onClick={refresh}>
          <RefreshCw size={15} aria-hidden="true" />
          {t('refresh')}
        </button>
      </header>
      {failed && (
        <div className="dsh-host-error" role="alert">
          <span>{t(status ? 'stale' : 'error')}</span>
          <button className="dsh-host-button" type="button" onClick={refresh} disabled={loading}>{t('retry')}</button>
        </div>
      )}
      <div className="dsh-host-layout">
        <aside className="dsh-host-devices" aria-label={t('devices')}>
          <div className="dsh-host-device">
            <span className="dsh-host-device-icon" role="img" aria-label={connectionLabel} title={connectionLabel} data-connection={connection}>
              <Laptop size={16} aria-hidden="true" />
            </span>
            <span className="dsh-host-device-name" title={host}>{host}</span>
          </div>
        </aside>
        <label className="dsh-host-picker">
          <span>{t('device')}</span>
          <select defaultValue="local"><option value="local">{host}</option></select>
        </label>
        <section className="dsh-host-details" aria-label={host}>
          <h2>{host}</h2>
          {status && (
            <div className="dsh-host-metrics">
              <Metric
                icon={<Cpu size={17} aria-hidden="true" />}
                label="CPU"
                detail={status.cpu.cores === null ? undefined : t('cores', { count: String(status.cpu.cores) })}
                value={cpuLoad === null ? unavailable : percent(cpuLoad)}
                load={cpuLoad}
                caption={[status.cpu.model, t('cpuLoad')].filter(Boolean).join(' · ')}
              />
              <Metric
                icon={<CircuitBoard size={17} aria-hidden="true" />}
                label={t('gpu')}
                detail={status.gpu?.cores
                  ? t('cores', { count: String(status.gpu.cores) })
                  : status.gpu?.sharedMemory ? t('sharedMemory') : undefined}
                value={status.gpu?.model ?? unavailable}
                load={gpuLoad}
                caption={gpuLoad === null ? t('gpuLoadUnavailable') : t('gpuLoad', { value: percent(gpuLoad) })}
                compact
              />
              <Metric
                icon={<MemoryStick size={17} aria-hidden="true" />}
                label={t('memory')}
                detail={status.memory ? t('total', { value: gib(status.memory.totalBytes) }) : undefined}
                value={status.memory ? gib(status.memory.usedBytes) : unavailable}
                load={memoryLoad}
                caption={memoryLoad === null ? t('memoryUsed') : `${t('memoryUsed')} · ${Math.round(memoryLoad)}%`}
              />
              <Metric
                icon={<HardDrive size={17} aria-hidden="true" />}
                label={t('disk')}
                detail={status.disk ? t('total', { value: gib(status.disk.totalBytes) }) : undefined}
                value={status.disk ? gib(status.disk.usedBytes) : unavailable}
                load={diskLoad}
                caption={diskLoad === null ? t('diskUsed') : `${t('diskUsed')} · ${Math.round(diskLoad)}%`}
              />
            </div>
          )}
        </section>
      </div>
    </section>
  )
}
