/** 只在页面挂载后读取主机状态，离页即取消请求并清除下一次刷新。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CircuitBoard, Cpu, HardDrive, Laptop, MemoryStick, Plus, RefreshCw } from 'lucide-react'
import { DEVICES_PATH, HOST_STATUS_PATH, LOCAL_DEVICE, type Capacity, type DeviceSummary, type HostStatus } from '../device/status.js'
import type { namespace } from './locales.js'
import { AddDeviceDialog } from './add-device-dialog.js'
import { explainSshError, requestDevice, requestError } from './device-requests.js'

const REFRESH_MS = 5000
const gib = (value: number) => `${(value / 1024 ** 3).toFixed(1)} GiB`
const percent = (value: number) => `${value.toFixed(1)}%`

interface Reading {
  status?: HostStatus
  loading: boolean
  error?: string
}

const emptyReading: Reading = { loading: true }

function connectionState(reading: Reading | undefined, active: boolean) {
  if (!reading) return active ? 'connecting' : undefined
  if (active && reading.loading && (!reading.status || reading.error)) return 'connecting'
  if (reading.error) return 'unavailable'
  return reading.status ? 'available' : undefined
}

function useHostStatus(deviceId: string) {
  const [readings, setReadings] = useState<Record<string, Reading>>({})
  const refresh = useRef<() => void>(() => {})

  useEffect(() => {
    const page = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = false
    const path = deviceId === LOCAL_DEVICE ? HOST_STATUS_PATH : `${HOST_STATUS_PATH}?device=${encodeURIComponent(deviceId)}`
    const update = (change: (current: Reading) => Reading) => {
      setReadings(previous => ({ ...previous, [deviceId]: change(previous[deviceId] ?? emptyReading) }))
    }

    const read = async () => {
      if (page.signal.aborted || pending) return
      clearTimeout(timer)
      pending = true
      update(current => ({ ...current, loading: true }))
      try {
        const status = await requestDevice<HostStatus>(path, { signal: page.signal })
        if (!page.signal.aborted) update(() => ({ status, loading: false }))
      } catch (error) {
        if (!page.signal.aborted) update(current => ({ ...current, loading: false, error: requestError(error) }))
      } finally {
        pending = false
        if (!page.signal.aborted) timer = setTimeout(read, REFRESH_MS)
      }
    }

    refresh.current = () => { void read() }
    void read()
    return () => {
      page.abort()
      clearTimeout(timer)
    }
  }, [deviceId])

  return { readings, refresh: () => refresh.current() }
}

function mergeDevices(previous: readonly DeviceSummary[], current: readonly DeviceSummary[]): DeviceSummary[] {
  return [...new Map([...previous, ...current].map(device => [device.id, device])).values()]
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
  const [savedDevices, setSavedDevices] = useState<DeviceSummary[]>([])
  const [selectedId, setSelectedId] = useState(LOCAL_DEVICE)
  const [addingDevice, setAddingDevice] = useState(false)
  const [listFailed, setListFailed] = useState(false)
  const [listAttempt, setListAttempt] = useState(0)
  const { readings, refresh } = useHostStatus(selectedId)
  const { status, loading, error } = readings[selectedId] ?? emptyReading

  useEffect(() => {
    const controller = new AbortController()
    void requestDevice<{ devices: DeviceSummary[] }>(DEVICES_PATH, { signal: controller.signal })
      .then(({ devices }) => {
        if (!controller.signal.aborted) setSavedDevices(previous => mergeDevices(previous, devices))
      })
      .catch(() => { if (!controller.signal.aborted) setListFailed(true) })
    return () => controller.abort()
  }, [listAttempt])

  const local = selectedId === LOCAL_DEVICE
  const devices = [{ id: LOCAL_DEVICE, name: readings[LOCAL_DEVICE]?.status?.hostname ?? t('local') }, ...savedDevices]
  const title = t('page')
  const host = status?.hostname ?? devices.find(device => device.id === selectedId)?.name ?? t('local')
  const errorMessage = error
    ? local ? t(status ? 'stale' : 'error') : explainSshError(t, error)
    : ''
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
      <div className="dsh-host-layout">
        <aside className="dsh-host-devices" aria-label={t('devices')}>
          <div className="dsh-host-device-list">
            {devices.map(device => {
              const active = device.id === selectedId
              const connection = connectionState(readings[device.id], active)
              const label = t(connection ?? 'notChecked')
              return (
                <button key={device.id} className="dsh-host-device" type="button" aria-current={active}
                  onClick={() => setSelectedId(device.id)}>
                  <span className="dsh-host-device-icon" role="img" aria-label={label} title={label} data-connection={connection}>
                    <Laptop size={16} aria-hidden="true" />
                  </span>
                  <span className="dsh-host-device-name" title={device.name}>{device.name}</span>
                </button>
              )
            })}
          </div>
          <label className="dsh-host-picker">
            <span>{t('device')}</span>
            <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
              {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
          </label>
          <button className="dsh-host-button dsh-host-add-device" type="button" aria-haspopup="dialog"
            onClick={() => setAddingDevice(true)}>
            <Plus size={15} aria-hidden="true" />
            {t('addDevice')}
          </button>
          {listFailed && <p className="dsh-host-device-notice" role="alert">
            {t('deviceListFailed')}{' '}
            <button className="dsh-host-button" type="button" onClick={() => {
              setListFailed(false)
              setListAttempt(attempt => attempt + 1)
            }}>{t('retry')}</button>
          </p>}
        </aside>
        <section className="dsh-host-details" aria-label={host}>
          <h2>{host}</h2>
          {errorMessage && (
            <div className="dsh-host-error" role="alert">
              <span>{errorMessage}{!local && status ? ` ${t('showingLastReading')}` : ''}</span>
              <button className="dsh-host-button" type="button" onClick={refresh} disabled={loading}>{t('retry')}</button>
            </div>
          )}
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
                caption={diskLoad === null ? t(local ? 'diskUsed' : 'remoteDiskUsed')
                  : `${t(local ? 'diskUsed' : 'remoteDiskUsed')} · ${Math.round(diskLoad)}%`}
              />
            </div>
          )}
        </section>
      </div>
      {addingDevice && <AddDeviceDialog t={t} devices={savedDevices} onClose={() => setAddingDevice(false)}
        onAdded={added => {
          setSavedDevices(previous => mergeDevices(previous, added))
          if (added[0]) setSelectedId(added[0].id)
          setAddingDevice(false)
        }} />}
    </section>
  )
}
