/** 只在页面挂载后读取主机状态，离页即取消请求并清除下一次刷新。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CircuitBoard, Cpu, HardDrive, Laptop, MemoryStick, Plus, RefreshCw } from 'lucide-react'
import { DEVICES_PATH, HOST_STATUS_PATH, LOCAL_DEVICE, type Capacity, type DeviceListResponse, type DeviceSummary, type GpuStatus, type HostStatus, type LocalDevicePreferences } from '../device/status.js'
import type { namespace } from './locales.js'
import { AddDeviceDialog } from './add-device-dialog.js'
import { DeviceActionDialog, DeviceMenu, type DeviceAction } from './device-actions.js'
import { explainSshError, requestDevice, requestError, saveDevice } from './device-requests.js'

const REFRESH_MS = 5000
const gib = (value: number) => `${(value / 1024 ** 3).toFixed(1)} GiB`
const percent = (value: number) => `${value.toFixed(1)}%`

interface Reading {
  status?: HostStatus
  loading: boolean
  error?: string
}

const emptyReading: Reading = { loading: true }
type ReadingAttempt = { mode: 'poll' | 'reconnect'; sequence: number }

function connectionState(reading: Reading | undefined, active: boolean) {
  if (!reading) return active ? 'connecting' : undefined
  if (active && reading.loading && (!reading.status || reading.error)) return 'connecting'
  if (reading.error) return 'unavailable'
  return reading.status ? 'available' : undefined
}

function useHostStatus(deviceId: string | null, readingAttempt: ReadingAttempt) {
  const [readings, setReadings] = useState<Record<string, Reading>>({})
  const refresh = useRef<() => void>(() => {})
  const activePage = useRef<{ id: string; controller: AbortController } | undefined>(undefined)
  const lastAttempt = useRef(readingAttempt.sequence)

  useEffect(() => {
    if (!deviceId) { refresh.current = () => {}; return }
    const page = new AbortController()
    activePage.current = { id: deviceId, controller: page }
    const initialMode = readingAttempt.sequence !== lastAttempt.current ? readingAttempt.mode : 'poll'
    lastAttempt.current = readingAttempt.sequence
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = false
    const path = deviceId === LOCAL_DEVICE ? HOST_STATUS_PATH : `${HOST_STATUS_PATH}?device=${encodeURIComponent(deviceId)}`
    const update = (change: (current: Reading) => Reading) => {
      setReadings(previous => ({ ...previous, [deviceId]: change(previous[deviceId] ?? emptyReading) }))
    }

    const read = async (mode: 'poll' | 'refresh' | 'reconnect' = 'poll') => {
      if (page.signal.aborted || pending) return
      clearTimeout(timer)
      pending = true
      update(current => ({ ...current, loading: true }))
      try {
        const parameter = mode === 'reconnect' ? 'reconnect=1' : 'fresh=1'
        const url = mode === 'poll' ? path : `${path}${path.includes('?') ? '&' : '?'}${parameter}`
        const status = await requestDevice<HostStatus>(url, { signal: page.signal })
        if (!page.signal.aborted) update(() => ({ status, loading: false }))
      } catch (error) {
        if (!page.signal.aborted) update(current => ({ ...current, loading: false, error: requestError(error) }))
      } finally {
        pending = false
        if (!page.signal.aborted) timer = setTimeout(() => { void read() }, REFRESH_MS)
      }
    }

    refresh.current = () => { void read('refresh') }
    void read(initialMode)
    return () => {
      page.abort()
      clearTimeout(timer)
      if (activePage.current?.controller === page) activePage.current = undefined
    }
  }, [deviceId, readingAttempt])

  function clearReading(id: string) {
    // 旧请求可能在编辑、删除或重连后才返回，先取消它再清除快照。
    if (activePage.current?.id === id) activePage.current.controller.abort()
    setReadings(previous => {
      const next = { ...previous }
      delete next[id]
      return next
    })
  }
  return { readings, refresh: () => refresh.current(), clearReading }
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
type OpenDialog = { kind: 'add' } | { kind: 'edit' | 'rename' | 'delete'; device: DeviceSummary }

export function GpuMetrics({ gpus, t }: { gpus: readonly GpuStatus[]; t: PageProps['t'] }) {
  if (!gpus.length) {
    return <Metric icon={<CircuitBoard size={17} aria-hidden="true" />} label={t('gpu')}
      value={t('unavailable')} load={null} caption={t('gpuLoadUnavailable')} compact />
  }
  return <>{gpus.map((gpu, index) => (
    <Metric
      key={`${gpu.pciBusId ?? 'gpu'}-${gpu.index ?? index}`}
      icon={<CircuitBoard size={17} aria-hidden="true" />}
      label={gpus.length > 1 ? `${t('gpu')} ${gpu.index ?? index}` : t('gpu')}
      detail={[gpu.cores ? t('cores', { count: String(gpu.cores) }) : undefined,
        gpu.sharedMemory ? t('sharedMemory') : undefined].filter(Boolean).join(' · ') || undefined}
      value={gpu.model}
      load={gpu.load}
      caption={gpu.load === null ? t('gpuLoadUnavailable') : t('gpuLoad', { value: percent(gpu.load) })}
      compact
    />
  ))}</>
}

export function HostOverview({ t }: PageProps) {
  const [savedDevices, setSavedDevices] = useState<DeviceSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [localPreferences, setLocalPreferences] = useState<LocalDevicePreferences>({ hidden: false })
  const [dialog, setDialog] = useState<OpenDialog>()
  const [listReady, setListReady] = useState(false)
  const [listLoading, setListLoading] = useState(true)
  const [listFailed, setListFailed] = useState(false)
  const [listAttempt, setListAttempt] = useState(0)
  const [localBusy, setLocalBusy] = useState(false)
  const [operationFailed, setOperationFailed] = useState(false)
  const [readingAttempt, setReadingAttempt] = useState<ReadingAttempt>({ mode: 'poll', sequence: 0 })
  const selectedVisible = (selectedId === LOCAL_DEVICE && !localPreferences.hidden) || savedDevices.some(device => device.id === selectedId)
  const defaultId = localPreferences.hidden ? savedDevices[0]?.id ?? null : LOCAL_DEVICE
  const activeId = listReady ? (selectedVisible ? selectedId : defaultId) : null
  const { readings, refresh, clearReading } = useHostStatus(activeId, readingAttempt)
  const { status, loading, error } = (activeId ? readings[activeId] : undefined) ?? emptyReading

  useEffect(() => {
    const controller = new AbortController()
    void requestDevice<DeviceListResponse>(DEVICES_PATH, { signal: controller.signal })
      .then(({ devices, local }) => {
        if (!controller.signal.aborted) {
          setSavedDevices(devices)
          setLocalPreferences(local ?? { hidden: false })
          setListReady(true)
          setListLoading(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) { setListFailed(true); setListReady(true); setListLoading(false) }
      })
    return () => controller.abort()
  }, [listAttempt])

  const local = activeId === LOCAL_DEVICE
  const localDevice = { id: LOCAL_DEVICE, name: localPreferences.name ?? readings[LOCAL_DEVICE]?.status?.hostname ?? t('local') }
  const devices = listReady ? [...(localPreferences.hidden ? [] : [localDevice]), ...savedDevices] : []
  const selectedDevice = devices.find(device => device.id === activeId)
  const title = t('page')
  const host = selectedDevice?.name ?? t('local')
  const errorMessage = error
    ? local ? t(status ? 'stale' : 'error') : explainSshError(t, error)
    : ''
  const unavailable = t('unavailable')
  const cpuLoad = status?.cpu.load ?? null
  const memoryLoad = usedPercent(status?.memory ?? null)
  const diskLoad = usedPercent(status?.disk ?? null)

  function reloadReading(id: string, mode: ReadingAttempt['mode'] = 'poll') {
    clearReading(id)
    setSelectedId(id)
    setReadingAttempt(attempt => ({ mode, sequence: attempt.sequence + 1 }))
  }

  async function updateLocal(patch: Partial<LocalDevicePreferences>) {
    const { local } = await saveDevice<{ local: LocalDevicePreferences }>({ action: 'local', local: patch })
    setLocalPreferences(local)
  }

  async function changeLocalVisibility(hidden: boolean) {
    if (localBusy) return
    setLocalBusy(true)
    setOperationFailed(false)
    try {
      await updateLocal({ hidden })
      if (hidden) setSelectedId(previous => previous === LOCAL_DEVICE || previous === null ? savedDevices[0]?.id ?? null : previous)
      if (!hidden) reloadReading(LOCAL_DEVICE)
    } catch { setOperationFailed(true) }
    finally { setLocalBusy(false) }
  }

  function deviceAction(action: DeviceAction, device: DeviceSummary) {
    setOperationFailed(false)
    if (action === 'reconnect') { reloadReading(device.id, 'reconnect'); return }
    if (action === 'edit') {
      setDialog({ kind: device.id === LOCAL_DEVICE ? 'rename' : 'edit', device })
      return
    }
    if (device.id === LOCAL_DEVICE) void changeLocalVisibility(true)
    else setDialog({ kind: 'delete', device })
  }

  async function removeDevice(id: string) {
    await saveDevice<{ removed: string }>({ action: 'delete', id })
    clearReading(id)
    const remaining = savedDevices.filter(device => device.id !== id)
    setSavedDevices(remaining)
    if (activeId === id) setSelectedId(localPreferences.hidden ? remaining[0]?.id ?? null : LOCAL_DEVICE)
    setDialog(undefined)
  }

  return (
    <section className="dsh-host-page" aria-label={title} aria-busy={!listReady || (!!activeId && loading && !status)}>
      <header className="dsh-host-header">
        <h1>{title}</h1>
        <button className="dsh-host-button" type="button" disabled={!activeId || loading} onClick={refresh}>
          <RefreshCw size={15} aria-hidden="true" />
          {t('refresh')}
        </button>
      </header>
      <div className="dsh-host-layout">
        <aside className="dsh-host-devices" aria-label={t('devices')}>
          <div className="dsh-host-device-list">
            {devices.map(device => {
              const active = device.id === activeId
              const connection = connectionState(readings[device.id], active)
              const label = t(connection ?? 'notChecked')
              return (
                <div key={device.id} className="dsh-host-device-row" data-active={active}>
                  <button className="dsh-host-device" type="button" aria-current={active}
                  onClick={() => setSelectedId(device.id)}>
                  <span className="dsh-host-device-icon" role="img" aria-label={label} title={label} data-connection={connection}>
                    <Laptop size={16} aria-hidden="true" />
                  </span>
                  <span className="dsh-host-device-name" title={device.name}>{device.name}</span>
                  </button>
                  <DeviceMenu t={t} device={device} disabled={listLoading || localBusy} onAction={deviceAction} />
                </div>
              )
            })}
          </div>
          {selectedDevice && <div className="dsh-host-picker">
            <span>{t('device')}</span>
            <select aria-label={t('device')} value={activeId ?? ''} onChange={event => setSelectedId(event.target.value)}>
              {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
            <DeviceMenu t={t} device={selectedDevice} disabled={listLoading || localBusy} onAction={deviceAction} />
          </div>}
          <button className="dsh-host-button dsh-host-add-device" type="button" aria-haspopup="dialog"
            disabled={listLoading || localBusy} onClick={() => setDialog({ kind: 'add' })}>
            <Plus size={15} aria-hidden="true" />
            {t('addDevice')}
          </button>
          {localPreferences.hidden && <button className="dsh-host-button dsh-host-restore-device" type="button" disabled={listLoading || localBusy}
            onClick={() => void changeLocalVisibility(false)}>{t('showLocalDevice')}</button>}
          {operationFailed && <p className="dsh-host-device-notice" role="alert">{t('saveDeviceFailed')}</p>}
          {listFailed && <p className="dsh-host-device-notice" role="alert">
            {t('deviceListFailed')}{' '}
            <button className="dsh-host-button" type="button" disabled={localBusy} onClick={() => {
              setListFailed(false)
              setListLoading(true)
              setListAttempt(attempt => attempt + 1)
            }}>{t('retry')}</button>
          </p>}
        </aside>
        <section className="dsh-host-details" aria-label={activeId ? host : undefined}>
          {!activeId ? listReady && <p className="dsh-host-empty">{t('noDevices')}</p> : <>
          <h2>{host}</h2>
          {loading && !status && !error && <p className="dsh-host-device-notice" role="status">{t('connecting')}</p>}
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
              <GpuMetrics gpus={status.gpu} t={t} />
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
          </>}
        </section>
      </div>
      {(dialog?.kind === 'add' || dialog?.kind === 'edit') && <AddDeviceDialog t={t} devices={savedDevices}
        editing={dialog.kind === 'edit' ? dialog.device : undefined} onClose={() => setDialog(undefined)}
        onAdded={added => {
          setSavedDevices(previous => mergeDevices(previous, added))
          if (added[0]) {
            if (dialog.kind === 'edit') reloadReading(added[0].id)
            else setSelectedId(added[0].id)
          }
          setDialog(undefined)
        }} />}
      {(dialog?.kind === 'rename' || dialog?.kind === 'delete') && <DeviceActionDialog t={t} device={dialog.device}
        kind={dialog.kind} onClose={() => setDialog(undefined)} onConfirm={async name => {
          if (dialog.kind === 'rename') { await updateLocal({ name }); setDialog(undefined) }
          else await removeDevice(dialog.device.id)
        }} />}
    </section>
  )
}
