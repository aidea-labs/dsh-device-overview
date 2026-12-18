/** 添加与编辑 SSH 设备共用手动配置表单，保存失败时保留输入。 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { X } from 'lucide-react'
import { DEVICES_PATH, SSH_CONFIG_PATH, type AddDevicesRequest, type DeviceSummary, type EditDeviceRequest, type SshDeviceConfiguration } from '../device/status.js'
import { explainSshError, requestDevice, requestError, saveDevice } from './device-requests.js'
import type { namespace } from './locales.js'

type Mode = 'config' | 'manual'

interface AddDeviceDialogProps extends PropsLocale<typeof namespace> {
  devices: readonly DeviceSummary[]
  editing?: DeviceSummary
  onClose: () => void
  onAdded: (devices: DeviceSummary[]) => void
}

export function AddDeviceDialog({ t, devices, editing, onClose, onAdded }: AddDeviceDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [mode, setMode] = useState<Mode>(editing ? 'manual' : 'config')
  const [configuration, setConfiguration] = useState<SshDeviceConfiguration>()
  const [host, setHost] = useState('')
  const [identity, setIdentity] = useState<'default' | 'file'>('default')
  const [keyPath, setKeyPath] = useState('')
  const [aliases, setAliases] = useState<string[]>()
  const [configFailed, setConfigFailed] = useState(false)
  const [configAttempt, setConfigAttempt] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')


  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const load = editing
      ? requestDevice<{ device: SshDeviceConfiguration }>(`${DEVICES_PATH}?device=${encodeURIComponent(editing.id)}`, { signal })
        .then(({ device }) => {
          if (signal.aborted) return
          setHost(device.destination)
          setIdentity(device.identityFile ? 'file' : 'default')
          setKeyPath(device.identityFile ?? '')
          setConfiguration(device)
        })
      : requestDevice<{ aliases: string[] }>(SSH_CONFIG_PATH, { signal })
        .then(({ aliases }) => { if (!signal.aborted) setAliases(aliases) })
    void load.catch(() => { if (!signal.aborted) setConfigFailed(true) })
    return () => controller.abort()
  }, [configAttempt, editing])

  function close() {
    if (!saving) dialog.current?.close()
  }

  async function add(request: AddDevicesRequest | EditDeviceRequest) {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      const result = await saveDevice<{ devices: DeviceSummary[] }>(request)
      onAdded(result.devices)
    } catch (error) {
      const code = requestError(error)
      setSaveError(['invalid_ssh_device', 'ssh_alias_unavailable', 'duplicate_ssh_device', 'device_not_found'].includes(code)
        ? explainSshError(t, code) : t('saveDeviceFailed'))
    } finally {
      setSaving(false)
    }
  }

  function moveTab(event: KeyboardEvent<HTMLDivElement>) {
    if (saving || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'config'
      : event.key === 'End' ? 'manual'
      : mode === 'config' ? 'manual' : 'config'
    setMode(next)
    setSaveError('')
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus()
  }

  const manual = mode === 'manual'
  const useIdentityFile = identity === 'file'
  const registered = new Set(devices.map(device => device.alias))
  const candidates = aliases?.filter(alias => !registered.has(alias))
  const selectedAliases = selected.filter(alias => candidates?.includes(alias))

  return (
    <dialog className="dsh-device-dialog" ref={dialog} aria-labelledby={`${id}-title`} autoFocus onClose={onClose}
      onCancel={event => { if (saving) event.preventDefault() }}>
      <div className="dsh-device-dialog-heading">
        <h2 id={`${id}-title`}>{t(editing ? 'editDeviceConfig' : 'addDevice')}</h2>
        <button className="dsh-host-button" type="button" aria-label={t('closeDialog')} disabled={saving} onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {!editing && <div className="dsh-device-dialog-tabs" role="tablist" aria-label={t('addMethod')} onKeyDown={moveTab}>
        <button
          type="button" role="tab" data-mode="config" id={`${id}-config-tab`}
          aria-selected={!manual} aria-controls={`${id}-config`} tabIndex={manual ? -1 : 0}
          disabled={saving} onClick={() => { setMode('config'); setSaveError('') }}
        >
          {t('fromSshConfig')}
        </button>
        <button
          type="button" role="tab" data-mode="manual" id={`${id}-manual-tab`}
          aria-selected={manual} aria-controls={`${id}-manual`} tabIndex={manual ? 0 : -1}
          disabled={saving} onClick={() => { setMode('manual'); setSaveError('') }}
        >
          {t('addManually')}
        </button>
      </div>}

      {!editing && <div role="tabpanel" id={`${id}-config`} aria-labelledby={`${id}-config-tab`} hidden={manual}>
        <p className="dsh-device-dialog-source"><code>~/.ssh/config</code></p>
        {configFailed
          ? <p className="dsh-device-dialog-note" role="alert">
              {t('sshConfigFailed')}{' '}
              <button className="dsh-host-button" type="button" onClick={() => {
                setConfigFailed(false)
                setConfigAttempt(attempt => attempt + 1)
              }}>{t('retry')}</button>
            </p>
          : !candidates
            ? <p className="dsh-device-dialog-note" role="status">{t('sshConfigLoading')}</p>
            : candidates.length === 0
              ? <p className="dsh-device-dialog-note">{t('noSshAliases')}</p>
              : <div className="dsh-device-ssh-aliases">{candidates.map(alias => (
                  <label key={alias}>
                    <code>{alias}</code>
                    <input type="checkbox" checked={selected.includes(alias)} disabled={saving}
                      onChange={event => {
                        const checked = event.target.checked
                        setSaveError('')
                        setSelected(previous => checked ? [...previous, alias] : previous.filter(item => item !== alias))
                      }} />
                  </label>
                ))}</div>}
        {saveError && <p className="dsh-device-dialog-note" role="alert">{saveError}</p>}
        <div className="dsh-device-dialog-actions">
          <button className="dsh-host-button" type="button" disabled={saving} onClick={close}>{t('cancelAdd')}</button>
          <button className="dsh-host-button dsh-device-dialog-primary" type="button"
            disabled={saving || selectedAliases.length === 0} onClick={() => void add({ aliases: selectedAliases })}>
            {t(saving ? 'savingDevice' : 'addSelection')}
          </button>
        </div>
      </div>}

      {editing && !configuration ? <p className="dsh-device-dialog-note dsh-device-dialog-edit-fields" role={configFailed ? 'alert' : 'status'}>
        {t(configFailed ? 'deviceConfigFailed' : 'deviceConfigLoading')}{' '}
        {configFailed && <button className="dsh-host-button" type="button" onClick={() => {
          setConfigFailed(false)
          setConfigAttempt(attempt => attempt + 1)
        }}>{t('retry')}</button>}
      </p> : <form
        className={editing ? 'dsh-device-dialog-edit-fields' : undefined}
        role={editing ? undefined : 'tabpanel'} id={`${id}-manual`} aria-labelledby={editing ? undefined : `${id}-manual-tab`} hidden={!manual}
        onSubmit={event => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          const port = form.get('port')
          const device = {
            destination: host.trim(),
            name: String(form.get('name') ?? '').trim(),
            port: port ? Number(port) : undefined,
            identityFile: useIdentityFile ? keyPath.trim() : undefined,
          }
          void add(editing ? { action: 'edit', id: editing.id, device } : { device })
        }}
        onChange={() => setSaveError('')}
      >
        <label className="dsh-device-dialog-field">
          <span>{t('deviceDisplayName')} <small>{t('optionalField')}</small></span>
          <input name="name" defaultValue={configuration?.name} placeholder={t('deviceNameExample')} maxLength={80} disabled={saving} />
        </label>
        <label className="dsh-device-dialog-field">
          <span>{t('sshHostName')}</span>
          <input value={host} onChange={event => setHost(event.target.value)}
            placeholder={t('sshHostExample')} disabled={saving} required maxLength={160} autoComplete="off" />
        </label>
        <label className="dsh-device-dialog-field">
          <span>{t('sshPort')} <small>{t('optionalField')}</small></span>
          <input name="port" type="number" defaultValue={configuration?.port} placeholder="22" min={1} max={65535} disabled={saving} />
        </label>

        <fieldset className="dsh-device-dialog-auth" disabled={saving}>
          <legend>{t('sshAuthentication')}</legend>
          <div className="dsh-device-dialog-auth-options">
            <label>
              <input type="radio" name={`${id}-identity`} checked={!useIdentityFile} onChange={() => setIdentity('default')} />
              {t('sshDefaultAuth')}
            </label>
            <label>
              <input type="radio" name={`${id}-identity`} checked={useIdentityFile} onChange={() => setIdentity('file')} />
              {t('sshIdentityFile')}
            </label>
          </div>
        </fieldset>

        {useIdentityFile && (
          <label className="dsh-device-dialog-field dsh-device-dialog-key">
            <span>{t('sshIdentityPath')}</span>
            <input value={keyPath} onChange={event => setKeyPath(event.target.value)}
              placeholder="~/.ssh/id_ed25519" disabled={saving} required maxLength={200} autoComplete="off" />
          </label>
        )}
        {saveError && <p className="dsh-device-dialog-note" role="alert">{saveError}</p>}

        <div className="dsh-device-dialog-actions">
          <button className="dsh-host-button" type="button" disabled={saving} onClick={close}>{t('cancelAdd')}</button>
          <button className="dsh-host-button dsh-device-dialog-primary" type="submit"
            disabled={saving || !host.trim() || (useIdentityFile && !keyPath.trim())}>
            {t(editing ? (saving ? 'savingChanges' : 'saveChanges') : (saving ? 'savingDevice' : 'addDevice'))}
          </button>
        </div>
      </form>}
    </dialog>
  )
}
