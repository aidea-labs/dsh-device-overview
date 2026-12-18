/** 设备菜单和小型确认弹窗，设备配置仍由主机页面和已有 SSH 表单负责。 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Ellipsis, X } from 'lucide-react'
import { LOCAL_DEVICE, type DeviceSummary } from '../device/status.js'
import type { namespace } from './locales.js'

export type DeviceAction = 'edit' | 'reconnect' | 'remove'

interface DeviceMenuProps extends PropsLocale<typeof namespace> {
  device: DeviceSummary
  disabled?: boolean
  onAction: (action: DeviceAction, device: DeviceSummary) => void
}

export function DeviceMenu({ t, device, disabled, onAction }: DeviceMenuProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const local = device.id === LOCAL_DEVICE
  const label = t('moreDeviceActions', { name: device.name })

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  function perform(action: DeviceAction) {
    close()
    onAction(action, device)
  }

  return <div className="dsh-host-device-actions" ref={root} onKeyDown={navigate} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button ref={trigger} type="button" className="dsh-host-device-more" aria-label={label} title={label}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      onClick={() => setOpen(value => !value)} onKeyDown={event => {
        if (!open && event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) }
      }}>
      <Ellipsis size={18} aria-hidden="true" />
    </button>
    {open && <div id={id} className="dsh-host-device-menu" role="menu" aria-label={label}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => perform('edit')}>
        {t(local ? 'editDeviceName' : 'editDeviceConfig')}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => perform('reconnect')}>{t('reconnectDevice')}</button>
      <div className="dsh-host-device-menu-last" role="none">
        <button type="button" role="menuitem" tabIndex={-1} className={local ? undefined : 'dsh-host-danger'}
          onClick={() => perform('remove')}>{t(local ? 'hideDevice' : 'deleteDevice')}</button>
      </div>
    </div>}
  </div>
}

interface DeviceActionDialogProps extends PropsLocale<typeof namespace> {
  device: DeviceSummary
  kind: 'rename' | 'delete'
  onClose: () => void
  onConfirm: (name: string) => Promise<void>
}

export function DeviceActionDialog({ t, device, kind, onClose, onConfirm }: DeviceActionDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [name, setName] = useState(device.name)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const deleting = kind === 'delete'

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
      element.querySelector<HTMLElement>(deleting ? '.dsh-device-dialog-actions button' : 'input')?.focus()
    }
  }, [deleting])

  function close() { if (!saving) dialog.current?.close() }

  async function confirm() {
    if (saving) return
    setSaving(true)
    setFailed(false)
    try { await onConfirm(name.trim()) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }

  return <dialog ref={dialog} className="dsh-device-dialog dsh-device-dialog-compact" aria-labelledby={`${id}-title`}
    onClose={onClose} onCancel={event => { if (saving) event.preventDefault() }}>
    <div className="dsh-device-dialog-heading">
      <h2 id={`${id}-title`}>{t(deleting ? 'deleteDevice' : 'editDeviceName')}</h2>
      <button className="dsh-host-button" type="button" aria-label={t('closeDialog')} disabled={saving} onClick={close}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
    <form className="dsh-device-dialog-edit-fields" onSubmit={event => { event.preventDefault(); void confirm() }}>
      {deleting ? <>
        <p className="dsh-device-dialog-delete-question">{t('deleteDeviceQuestion', { name: device.name })}</p>
        <p className="dsh-device-dialog-note">{t('deleteDeviceDetail')}</p>
      </> : <label className="dsh-device-dialog-field">
        <span>{t('deviceDisplayName')}</span>
        <input value={name} onChange={event => { setName(event.target.value); setFailed(false) }}
          required maxLength={80} disabled={saving} />
      </label>}
      {failed && <p className="dsh-device-dialog-note" role="alert">{t(deleting ? 'deleteDeviceFailed' : 'saveDeviceFailed')}</p>}
      <div className="dsh-device-dialog-actions">
        <button className="dsh-host-button" type="button" disabled={saving} onClick={close}>{t('cancelAdd')}</button>
        <button className={`dsh-host-button ${deleting ? 'dsh-device-dialog-danger' : 'dsh-device-dialog-primary'}`}
          type="submit" disabled={saving || (!deleting && !name.trim())}>
          {t(deleting ? (saving ? 'deletingDevice' : 'deleteDevice') : (saving ? 'savingChanges' : 'saveChanges'))}
        </button>
      </div>
    </form>
  </dialog>
}
