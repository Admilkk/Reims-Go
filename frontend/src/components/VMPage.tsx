import * as Alert from '@radix-ui/react-alert-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  Activity,
  AlertTriangle,
  AppWindow,
  Archive,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  CopyPlus,
  Cpu,
  Disc,
  Ellipsis,
  FileCode2,
  FolderOpen,
  Globe,
  HardDrive,
  History,
  Info,
  Keyboard,
  LifeBuoy,
  Maximize2,
  MemoryStick,
  Minimize2,
  Monitor,
  Network,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  RotateCcw,
  RotateCw,
  Settings,
  Square,
  Terminal,
  Trash,
  Upload,
  UserRound,
} from 'lucide-react'
import React, { useEffect, useId, useRef, useState } from 'react'
import { I18nKey, localeDir, locText, parseAppError, t } from '../i18n'
import {
  controllerLabel, formatBytes, formatDiskUsage, formatMemory, formatUptime, graphicsLabel,
  parseMemoryGB, pendingChangeText, resolveGuestLang, sshCommand,
} from '../lib/format'
import { hasVisibleDialog } from '../lib/dialogState'
import { useVMStats } from '../lib/vmStats'
import { DiskSnapshot, HostReport, Locale, PendingChange, PluginUIContributions, VMDetail, VMThumbnail } from '../types'
import { api } from '../wails'
import { Button, IconButton, StatusShape, Tip, statusKind } from '../ui/controls'
import { Switch } from '../ui/settings'
import { HostIcon } from '../ui/themeVisuals'
import { VersionArt } from '../macos/VersionArt'

export type VMAction =
  | 'start'
  | 'suspend'
  | 'resume'
  | 'discardSuspend'
  | 'stop'
  | 'forceStop'
  | 'restart'
  | 'focus'
  | 'fullscreen'
  | 'screenshot'
  | 'eject'
  | 'finishInstall'
  | 'enterRecovery'
  | 'attachInstaller'
  | 'attachGuestTools'
  | 'detachGuestTools'
  | 'openSharedFolder'
  | 'upgradeNVMe'
  | 'exportDiagnostics'
  | 'cloneVM'
  | 'type'
  | 'sendText'
  | 'delete'
  | 'openFolder'

// Runs from reims-go's pre-extracted HFS+ helper disk (REIMSHELP), bypassing
// macOS Recovery's `installer -target` fallback to read-only `/` and missing `pkgutil`.
const OFFLINE_INSTALL_CMD = 'sh /Volumes/REIMSHELP/install.sh'
const GUEST_TOOLS_INSTALL_CMD = 'sh /Volumes/REIMSTOOLS/Install-Reims-Tools.command'
const HOST_DNS_APPLY_CMD = 'sh /Volumes/REIMSTOOLS/Apply-Host-DNS.command'
const HOST_DNS_DISABLE_CMD = 'sh /Volumes/REIMSTOOLS/Disable-Host-DNS.command'
const BUILTIN_MACOS_DRIVER = 'builtin.driver.reims-macos'
export const PRIMARY_SHORTCUT = 'Ctrl+Enter'

interface Props {
  locale: Locale
  /** The VM's identifier (folder, CLI, reims-ctl). */
  name: string
  driverID: string
  /** What the user calls it (its note); empty shows `name`. */
  displayName: string
  onDisplayNameSaved: (displayName: string) => void
  /** macOS major version (26, 15, …) for the artwork shown before a first frame; null if unknown. */
  macosMajor: number | null
  state: string
  /** Whether the active runtime supports VM suspend/resume. */
  canSuspend: boolean
  /** Whether the native VM-window installation guide is currently active for this boot. */
  guideActive: boolean
  /** Whether the VM-window install guide setting on builtin.guest.macos is enabled. */
  installGuideEnabled: boolean
  detail: VMDetail | null
  host: HostReport
  pending: PendingChange[]
  busyAction?: VMAction
  onAction: (action: VMAction) => void
  onSettings: () => void
  onOpenAffinity: () => void
  onDelete: () => void
  onViewLogs: () => void
  onCopy: (text: string) => void
  onTypeText: (text: string) => void
  onToggleBorderless: (enabled: boolean) => void
  onTogglePreventSleep: (enabled: boolean) => void
  onDeliverFile: () => void
  onToast: (title: string) => void
  onError: (title: string, e: unknown) => void
  dropping?: boolean
  pluginUI?: PluginUIContributions | null
}

type Tone = '' | ' warn' | ' high'
const meterTone = (pct: number, warn = 75, high = 90): Tone => (pct >= high ? ' high' : pct >= warn ? ' warn' : '')
const clampPct = (v: number) => Math.min(100, Math.max(0, v))

function ShutdownButton({ locale, busyAction, onAction }: Pick<Props, 'locale' | 'busyAction' | 'onAction'>) {
  const [mode, setMode] = useState<'stop' | 'forceStop'>('stop')
  const forced = mode === 'forceStop'
  const variant = forced ? 'danger' : 'secondary'
  const label = t(locale, 'shutdownMode')
  const Icon = forced ? Power : Square

  return (
    <div className="shutdown-button" role="group" aria-label={label}>
      <Button variant={variant} icon={<Icon size={13} aria-hidden="true" />} busy={busyAction === mode}
        disabled={!!busyAction} onClick={() => onAction(mode)}>{t(locale, mode)}</Button>
      <Menu.Root dir={localeDir(locale)}>
        <Menu.Trigger asChild>
          <Button variant={variant} disabled={!!busyAction} aria-label={label} title={label}>
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content className="menu rg-p-menu" align="end" sideOffset={4} collisionPadding={8}>
            <Menu.RadioGroup value={mode} onValueChange={(v) => setMode(v === 'forceStop' ? 'forceStop' : 'stop')}>
              {(['stop', 'forceStop'] as const).map((action) => (
                <Menu.RadioItem key={action} value={action} className={`menu-item rg-p-menu-item menu-item-check${action === 'forceStop' ? ' danger' : ''}`}>
                  <Menu.ItemIndicator className="menu-check"><Check size={13} /></Menu.ItemIndicator>
                  {t(locale, action)}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  )
}

interface Spec {
  key: string
  /** Shown only in the wide, single-column layout. */
  label: string
  icon: React.ReactNode
  value: string
  tip: string
  /** Cells in the first row reserve a meter slot so the row keeps its height. */
  meter?: { pct: number; tone: Tone; idle: boolean }
}

export const VMPage: React.FC<Props> = ({
  locale, name, driverID, displayName, onDisplayNameSaved, macosMajor, state, canSuspend, guideActive, installGuideEnabled, detail, host, pending, busyAction, onAction, onSettings, onOpenAffinity, onDelete, onViewLogs, onCopy, onTypeText, onTogglePreventSleep, onDeliverFile, onToast, onError, dropping, pluginUI,
}) => {
  const tr = (k: I18nKey, v?: Record<string, string | number>) => t(locale, k, v)
  const busy = busyAction !== undefined
  const running = state === 'running'
  const suspended = state === 'suspended'
  const guestToolsLocked = suspended || state === 'suspending' || state === 'resuming'
  const resumeHintId = useId()
  const guestToolsHintId = useId()
  const installing = !!detail && (detail.has_installer || detail.recovery_mode)
  const transitioning = state === 'starting' || state === 'stopping' || state === 'suspending' || state === 'resuming'
  const isMacOSDriver = !driverID || driverID === BUILTIN_MACOS_DRIVER
  const canUseHostDNS = !!detail && !installing && !detail.guest_tools_disabled && isMacOSDriver && state !== 'broken'
  // Polled here rather than in App so each tick re-renders only this page.
  const stats = useVMStats(driverID, name, running)

  // Per-VM Host DNS proxy state (host_dns_flow.go).
  const [hostDNS, setHostDNS] = useState<{
    host_dns_enabled: boolean
    host_dns_active: boolean
    host_dns_config_stale: boolean
    host_dns_reported: boolean
  } | null>(null)
  const [hostDNSLoadErr, setHostDNSLoadErr] = useState('')
  const [hostDNSBusy, setHostDNSBusy] = useState(false)
  const hostDNSWriteSeq = useRef(0)
  useEffect(() => {
    hostDNSWriteSeq.current += 1
    setHostDNS(null)
    setHostDNSLoadErr('')
    setHostDNSBusy(false)
  }, [driverID, name])
  useEffect(() => {
    if (!canUseHostDNS) {
      setHostDNS(null)
      setHostDNSLoadErr('')
      return
    }
    let live = true
    const pull = (force = false) => {
      if (!force && document.hidden) return
      const seq = hostDNSWriteSeq.current
      api.GetGuestToolsHostDNS(name)
        .then((s) => {
          if (live && seq === hostDNSWriteSeq.current) {
            setHostDNS(s)
            setHostDNSLoadErr('')
          }
        })
        .catch((e) => {
          console.warn('[vm] GetGuestToolsHostDNS failed:', e)
          if (live && seq === hostDNSWriteSeq.current) {
            setHostDNSLoadErr(parseAppError(e).summary)
          }
        })
    }
    pull(true)
    const onVisible = () => {
      if (!document.hidden) pull(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    const timer = running ? window.setInterval(() => pull(false), 5000) : undefined
    return () => {
      live = false
      document.removeEventListener('visibilitychange', onVisible)
      if (timer) window.clearInterval(timer)
    }
  }, [driverID, name, canUseHostDNS, running, state, detail?.guest_tools_connected, detail?.guest_tools_attached])

  const handleToggleHostDNS = async (enabled: boolean) => {
    if (hostDNSBusy || guestToolsLocked || !canUseHostDNS || hostDNS === null) return
    const writeSeq = ++hostDNSWriteSeq.current
    setHostDNSBusy(true)
    try {
      await api.SetGuestToolsHostDNS(name, enabled)
      onToast(tr(enabled ? 'toastHostDNSOn' : 'toastHostDNSOff'))
      try {
        const next = await api.GetGuestToolsHostDNS(name)
        if (writeSeq === hostDNSWriteSeq.current) {
          setHostDNS(next)
          setHostDNSLoadErr('')
        }
      } catch (e) {
        console.warn('[vm] GetGuestToolsHostDNS after toggle failed:', e)
        if (writeSeq === hostDNSWriteSeq.current) {
          setHostDNS((prev) => ({
            host_dns_enabled: enabled,
            host_dns_active: prev?.host_dns_active ?? false,
            host_dns_config_stale: prev?.host_dns_config_stale ?? false,
            host_dns_reported: prev?.host_dns_reported ?? false,
          }))
        }
      }
    } catch (e) {
      onError(tr('failGuestTools'), e)
    } finally {
      if (writeSeq === hostDNSWriteSeq.current) setHostDNSBusy(false)
    }
  }

  // Screen thumbnail (thumbnail_flow.go): a fresh frame every 15 s while the VM
  // runs, otherwise the last frame saved. Skipped while this window is hidden;
  // the backend also skips it while the VM's own window is in front.
  const [thumb, setThumb] = useState<VMThumbnail | null>(null)
  useEffect(() => { setThumb(null) }, [driverID, name])
  useEffect(() => {
    let live = true
    const pull = () => {
      if (document.hidden) return
      api.GetVMThumbnailWithDriver(driverID, name)
        .then((t) => { if (live && t?.data_url) setThumb(t) })
        .catch((e) => console.warn('[vm] GetVMThumbnailWithDriver failed:', e))
    }
    pull()
    const timer = running ? window.setInterval(pull, 15000) : undefined
    return () => { live = false; if (timer) window.clearInterval(timer) }
  }, [driverID, name, running])

  // Display name, stored as the VM's note (.reims-go-note). Clicking the title
  // edits it in place; clearing it (or typing the name) falls back to the name.
  const shownName = displayName || name
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const startRename = () => { setNameDraft(shownName); setEditingName(true) }
  // From the More menu: keep the menu from pulling focus back to its button,
  // which would blur (and so save) the name field or pop the trigger's tooltip.
  const renameFromMenu = useRef(false)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreOpenedByPointer = useRef(false)
  const morePointerClosed = useRef(false)
  const [sshMenuOpen, setSshMenuOpen] = useState(false)
  const sshOpenedByPointer = useRef(false)
  const sshPointerClosed = useRef(false)
  const saveName = async () => {
    setEditingName(false)
    let next = nameDraft.trim()
    if (next === name) next = ''
    if (next === displayName) return
    try {
      await api.SetVMNote(name, next)
      onDisplayNameSaved(next)
    } catch (e) {
      onError(tr('failGeneric'), e)
    }
  }

  // Remembered SSH username (.reims-go-ssh-user)
  const [sshUser, setSshUser] = useState('')
  const [sshUserDialog, setSshUserDialog] = useState(false)
  const [sshUserDraft, setSshUserDraft] = useState('')
  useEffect(() => {
    setEditingName(false)
    setMoreMenuOpen(false)
    setSshMenuOpen(false)
    setSshUserDialog(false)
  }, [driverID, name])
  useEffect(() => {
    let live = true
    api.GetVMSSHUserWithDriver(driverID, name).then((u) => { if (live) setSshUser(u ?? '') }).catch(() => { if (live) setSshUser('') })
    return () => { live = false }
  }, [driverID, name])

  const openSSHTerminal = () => {
    api.OpenSSHTerminalWithDriver(driverID, name, sshUser).catch((e) => onError(tr('failSSH'), e))
  }
  const writeSSHConfig = () => {
    api.WriteSSHConfigWithDriver(driverID, name, sshUser)
      .then((alias) => onToast(tr('toastSSHConfigWritten', { alias })))
      .catch((e) => onError(tr('failSSH'), e))
  }
  const openVSCodeSSH = () => {
    api.OpenVSCodeSSHWithDriver(driverID, name, sshUser).catch((e) => onError(tr('failSSH'), e))
  }
  const saveSSHUser = async () => {
    const next = sshUserDraft.trim()
    setSshUserDialog(false)
    try {
      await api.SetVMSSHUserWithDriver(driverID, name, next)
      setSshUser(next)
      onToast(tr('toastSSHUserSaved'))
    } catch (e) {
      onError(tr('failSSH'), e)
    }
  }

  // Interactive install guide step checkboxes (persisted per VM in localStorage)
  const guideKey = `reims-go-guide:${name}`
  const [doneSteps, setDoneSteps] = useState<number[]>([])
  useEffect(() => {
    try {
      const raw = localStorage.getItem(guideKey)
      setDoneSteps(raw ? JSON.parse(raw) : [])
    } catch {
      setDoneSteps([])
    }
  }, [guideKey])
  const toggleGuideStep = (step: number) => {
    setDoneSteps((prev) => {
      const next = prev.includes(step) ? prev.filter((x) => x !== step) : [...prev, step]
      try { localStorage.setItem(guideKey, JSON.stringify(next)) } catch (e) { console.warn('[vm] persist guide progress failed:', e) }
      return next
    })
  }

  // Offline qcow2 restore points (snapshot_flow.go)
  const isQcow2 = !!detail && /\.qcow2$/i.test(detail.disk ?? '')
  const showSnapshots = !!detail && !detail.has_installer && !detail.recovery_mode && isQcow2
  const [snapshots, setSnapshots] = useState<DiskSnapshot[]>([])
  const [creatingSnap, setCreatingSnap] = useState(false)
  const [snapDraft, setSnapDraft] = useState('')
  const [snapBusy, setSnapBusy] = useState('')
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null)

  const loadSnapshots = () => {
    if (!showSnapshots) { setSnapshots([]); return }
    api.ListSnapshotsWithDriver(driverID, name).then((list) => setSnapshots(list ?? [])).catch(() => setSnapshots([]))
  }
  useEffect(() => {
    setCreatingSnap(false)
    setSnapDraft('')
    setRestoreTarget(null)
    loadSnapshots()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverID, name, showSnapshots, state])

  const handleCreateSnapshot = async () => {
    const label = snapDraft.trim()
    if (!label) return
    setSnapBusy('create')
    try {
      await api.CreateSnapshotWithDriver(driverID, name, label)
      setSnapDraft('')
      setCreatingSnap(false)
      onToast(tr('toastSnapshotCreated', { name: label }))
      loadSnapshots()
    } catch (e) {
      onError(tr('failSnapshot'), e)
    } finally {
      setSnapBusy('')
    }
  }
  const handleRestoreSnapshot = async (snapName: string) => {
    setRestoreTarget(null)
    setSnapBusy(`restore:${snapName}`)
    try {
      await api.RestoreSnapshotWithDriver(driverID, name, snapName)
      onToast(tr('toastSnapshotRestored', { name: snapName }))
      loadSnapshots()
    } catch (e) {
      onError(tr('failSnapshot'), e)
    } finally {
      setSnapBusy('')
    }
  }
  const handleDeleteSnapshot = async (snapName: string) => {
    setSnapBusy(`delete:${snapName}`)
    try {
      await api.DeleteSnapshotWithDriver(driverID, name, snapName)
      onToast(tr('toastSnapshotDeleted', { name: snapName }))
      loadSnapshots()
    } catch (e) {
      onError(tr('failSnapshot'), e)
    } finally {
      setSnapBusy('')
    }
  }
  const formatSnapTime = (sec: number) => {
    if (!sec) return ''
    try {
      const loc = locale === 'en-XA' ? 'en-US' : locale
      return new Intl.DateTimeFormat(loc, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(sec * 1000))
    } catch {
      return ''
    }
  }

  // One primary action per state (see docs/design-guidelines.md): Start while
  // stopped, Resume while suspended, Show Window while running. Ctrl+Enter triggers it (App.tsx).
  let primary: React.ReactNode = null
  let secondary: React.ReactNode = null
  if (state === 'stopped') {
    primary = (
      <Tip label={tr('start')} shortcut={PRIMARY_SHORTCUT}>
        <Button variant="primary" icon={<Play size={14} aria-hidden="true" />} busy={busyAction === 'start'} disabled={busy} onClick={() => onAction('start')}>
          {tr('start')}
        </Button>
      </Tip>
    )
  } else if (suspended) {
    primary = (
      <Tip label={tr('resume')} shortcut={PRIMARY_SHORTCUT} disabled={!canSuspend}>
        <Button
          variant={canSuspend ? 'primary' : 'secondary'}
          icon={<Play size={14} aria-hidden="true" />}
          busy={busyAction === 'resume'}
          disabled={busy || !canSuspend}
          aria-describedby={!canSuspend ? resumeHintId : undefined}
          onClick={() => onAction('resume')}
        >
          {tr('resume')}
        </Button>
      </Tip>
    )
  } else if (state === 'starting') {
    primary = <Button variant="primary" busy>{tr('state_starting')}</Button>
  } else if (state === 'stopping') {
    primary = <Button busy>{tr('state_stopping')}</Button>
  } else if (state === 'suspending') {
    primary = <Button busy>{tr('state_suspending')}</Button>
  } else if (state === 'resuming') {
    primary = <Button variant="primary" busy>{tr('state_resuming')}</Button>
  } else if (running) {
    const showLabel = tr(guideActive ? 'showInstallGuide' : 'showWindow')
    primary = (
      <Tip label={showLabel} shortcut={PRIMARY_SHORTCUT}>
        <Button variant="primary" icon={<AppWindow size={14} aria-hidden="true" />} busy={busyAction === 'focus'} disabled={busy} onClick={() => onAction('focus')}>
          {showLabel}
        </Button>
      </Tip>
    )
    secondary = (
      <>
        {canSuspend && (
          <Button icon={<Pause size={13} aria-hidden="true" />} busy={busyAction === 'suspend'} disabled={busy} onClick={() => onAction('suspend')}>
            {tr('suspend')}
          </Button>
        )}
        <ShutdownButton key={name} locale={locale} busyAction={busyAction} onAction={onAction} />
      </>
    )
  } else if (state === 'broken') {
    primary = <Button variant="primary" icon={<Terminal size={14} aria-hidden="true" />} onClick={onViewLogs}>{tr('viewLogs')}</Button>
  }

  // "More" menu, grouped by purpose with destructive items last (see docs/design-guidelines.md).
  const menu = (
    <Menu.Root
      dir={localeDir(locale)}
      open={moreMenuOpen}
      onOpenChange={(o) => {
        if (o) morePointerClosed.current = false
        setMoreMenuOpen(o)
      }}
    >
      <Tip label={tr('more')} disabled={moreMenuOpen}>
        <Menu.Trigger asChild>
          <button
            type="button"
            className="icon-btn rg-p-icon-button"
            aria-label={tr('more')}
            onPointerDown={() => { moreOpenedByPointer.current = true }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
                moreOpenedByPointer.current = false
              }
            }}
          >
            <Ellipsis size={15} />
          </button>
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Content
          className="menu rg-p-menu"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          onPointerDownCapture={(e) => {
            if (!(e.target as HTMLElement | null)?.closest('[data-disabled]')) {
              morePointerClosed.current = true
            }
          }}
          onKeyDownCapture={() => { morePointerClosed.current = false }}
          onPointerDownOutside={() => { morePointerClosed.current = true }}
          onCloseAutoFocus={(e) => {
            if (renameFromMenu.current) {
              renameFromMenu.current = false
              e.preventDefault()
              nameInputRef.current?.focus()
              return
            }
            if (
              moreOpenedByPointer.current
              || morePointerClosed.current
              || hasVisibleDialog()
            ) {
              e.preventDefault()
            }
          }}
        >
          {running && (
            <>
              {detail?.graphics !== 'vmware-svga' && (
                <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('fullscreen')}>
                  {stats?.window_fullscreen
                    ? <><Minimize2 size={14} /> {tr('exitFullscreen')}</>
                    : <><Maximize2 size={14} /> {tr('enterFullscreen')}</>}
                </Menu.Item>
              )}
              <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('restart')}>
                <HostIcon name="restart"><RotateCw size={14} /></HostIcon> {tr('restart')}
              </Menu.Item>
              <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('sendText')}>
                <Keyboard size={14} /> {tr('sendText')}
              </Menu.Item>
              <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('type')}>
                <Keyboard size={14} /> {tr('typeClipboard')}
              </Menu.Item>
              <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('screenshot')}>
                <HostIcon name="screenshot"><Camera size={14} /></HostIcon> {tr('copyScreenshot')}
              </Menu.Item>
              <Menu.Separator className="menu-sep" />
            </>
          )}
          {detail && (
            <>
              {installing ? (
                <Menu.Item className="menu-item rg-p-menu-item" disabled={busy || suspended || transitioning} onSelect={() => onAction('finishInstall')}>
                  <LifeBuoy size={14} /> {tr('finishInstall')}
                </Menu.Item>
              ) : (
                <>
                  <Menu.Item className="menu-item rg-p-menu-item" disabled={busy || suspended || transitioning} onSelect={() => onAction('enterRecovery')}>
                    <LifeBuoy size={14} /> {tr('enterRecovery')}
                  </Menu.Item>
                  <Menu.Item className="menu-item rg-p-menu-item" disabled={running || suspended || transitioning || busy} onSelect={() => onAction('cloneVM')}>
                    <HostIcon name="clone"><CopyPlus size={14} /></HostIcon> {tr('cloneVM')}
                  </Menu.Item>
                </>
              )}
              <Menu.Item className="menu-item rg-p-menu-item" onSelect={onOpenAffinity}>
                <Cpu size={14} /> {tr('affinityMenu')}
              </Menu.Item>
              <Menu.Item className="menu-item rg-p-menu-item" onSelect={() => { renameFromMenu.current = true; startRename() }}>
                <Pencil size={14} /> {tr('displayNameEditEllipsis')}
              </Menu.Item>
              <Menu.Separator className="menu-sep" />
            </>
          )}
          <Menu.Item className="menu-item rg-p-menu-item" onSelect={() => onAction('openFolder')}>
            <HostIcon name="folder"><FolderOpen size={14} /></HostIcon> {tr('openFolder')}
          </Menu.Item>
          <Menu.Item className="menu-item rg-p-menu-item" onSelect={onViewLogs}>
            <HostIcon name="logs"><Terminal size={14} /></HostIcon> {tr('viewLogs')}
          </Menu.Item>
          <Menu.Item className="menu-item rg-p-menu-item" disabled={busy} onSelect={() => onAction('exportDiagnostics')}>
            <Archive size={14} /> {tr('exportDiagnostics')}
          </Menu.Item>
          {(pluginUI?.menus ?? [])
            .filter((m) => m.slot === 'vm.toolbar' && (!m.when || (m.when === 'vm.running' ? running : m.when === 'vm.stopped' ? state === 'stopped' : false)))
            .map((m) => (
            <Menu.Item
              key={`${m.pluginId}:${m.id}`}
              className="menu-item rg-p-menu-item"
              onSelect={() => {
                void api.InvokePluginCommand(m.pluginId ?? '', m.command, { vm: name })
                  .then(() => onToast(locText(m.title, locale, m.id)))
                  .catch((e) => onError(tr('failGeneric'), e))
              }}
            >
              {locText(m.title, locale, m.id)}
            </Menu.Item>
          ))}
          <Menu.Separator className="menu-sep" />
          {suspended && (
            <Menu.Item className="menu-item rg-p-menu-item danger" disabled={busy} onSelect={() => onAction('discardSuspend')}>
              <Power size={14} /> {tr('discardSuspend')}
            </Menu.Item>
          )}
          {(running || transitioning) && (
            <Menu.Item className="menu-item rg-p-menu-item danger" disabled={busyAction === 'forceStop'} onSelect={() => onAction('forceStop')}>
              <HostIcon name="force-stop"><Power size={14} /></HostIcon> {tr('forceStop')}
            </Menu.Item>
          )}
          <Menu.Item className="menu-item rg-p-menu-item danger" disabled={running || suspended || transitioning || busy} onSelect={onDelete}>
            <HostIcon name="delete"><Trash size={14} /></HostIcon> {tr('delete')}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )

  // Summary presents each fact once in user-facing words; raw upstream values stay in "Technical details".
  const specs: Spec[] = []
  if (detail) {
    const live = running && !!stats
    const cpuPct = live ? clampPct(stats!.cpu_percent || 0) : 0
    const memGB = parseMemoryGB(detail.memory) ?? 0
    const rss = live ? stats!.memory_rss_bytes : 0
    const memPct = memGB > 0 && rss > 0 ? clampPct((rss / (memGB * 1024 ** 3)) * 100) : 0
    const diskKnown = !!stats && stats.disk_virtual_bytes > 0 && stats.disk_actual_bytes > 0
    const diskPct = diskKnown ? clampPct((stats!.disk_actual_bytes / stats!.disk_virtual_bytes) * 100) : 0
    const mem = formatMemory(detail.memory, locale)

    specs.push(
      {
        key: 'cpu', label: tr('factCPU'), icon: <Cpu size={15} aria-hidden="true" />, value: tr('cores', { n: detail.cpus }),
        tip: live ? tr('specCPULiveTip', { n: detail.cpus, pct: Math.round(cpuPct) }) : tr('specCPUTip', { n: detail.cpus }),
        meter: { pct: cpuPct, tone: meterTone(cpuPct), idle: !live },
      },
      {
        key: 'mem', label: tr('factMemory'), icon: <MemoryStick size={15} aria-hidden="true" />, value: mem,
        tip: live && rss > 0 ? tr('specMemLiveTip', { mem, used: formatBytes(rss, locale) }) : tr('specMemTip', { mem }),
        meter: { pct: memPct, tone: '', idle: !live },
      },
      {
        key: 'disk', label: tr('factDisk'), icon: <HardDrive size={15} aria-hidden="true" />,
        value: diskKnown ? formatDiskUsage(stats!.disk_actual_bytes, stats!.disk_virtual_bytes, locale) : controllerLabel(detail.disk_controller),
        tip: diskKnown
          ? tr('specDiskUsage', { ctl: controllerLabel(detail.disk_controller), used: formatBytes(stats!.disk_actual_bytes, locale), max: formatBytes(stats!.disk_virtual_bytes, locale) })
          : tr('specDiskTip', { ctl: controllerLabel(detail.disk_controller) }),
        meter: { pct: diskPct, tone: meterTone(diskPct, 85, 95), idle: !diskKnown },
      },
      {
        key: 'gfx', label: tr('factGraphics'), icon: <Monitor size={15} aria-hidden="true" />,
        value: graphicsLabel(locale, detail, host),
        tip: tr('specGraphicsTip', { gfx: graphicsLabel(locale, detail, host) }),
      },
      {
        key: 'net', label: tr('fieldNetwork'), icon: <Network size={15} aria-hidden="true" />,
        value: detail.network ? tr('netShared') : tr('netOff'),
        tip: !detail.network ? tr('specNetOffTip') : detail.ssh_port > 0 ? tr('specNetSSHTip', { port: detail.ssh_port }) : tr('specNetTip'),
      },
    )
    if (detail.guest_lang) {
      const lang = resolveGuestLang(locale, detail.guest_lang)
      specs.push({
        key: 'lang', label: tr('specLang'), icon: <Globe size={15} aria-hidden="true" />, value: lang.label,
        tip: lang.detail
          ? tr('specLangTipDetail', { label: lang.label, detail: lang.detail })
          : tr('specLangTip', { label: lang.label }),
      })
    }
  }

  const copyTechSummary = () => {
    if (!detail) return
    const rows = [
      `${tr('fieldKind')}: ${detail.kind || '—'}`,
      `${tr('fieldCPUModel')}: ${detail.cpu_model || 'auto'}`,
      `${tr('fieldGraphicsBackend')}: ${detail.graphics}`,
      ...(detail.gpu && detail.gpu !== 'auto' ? [`${tr('fieldICD')}: ${detail.gpu}`] : []),
      `${tr('resolution')}: ${detail.displays} × ${detail.resolution}`,
      `${tr('fieldController')}: ${detail.disk_controller}`,
      `${tr('fieldDisk')}: ${detail.disk}`,
      `${tr('fieldNetwork')}: ${detail.network_summary || tr('off')}`,
      `${tr('fieldAudio')}: ${detail.audio_raw || tr('off')}`,
      ...(detail.guest_lang ? [`${tr('guestLang')}: ${detail.guest_lang}`] : []),
      `${tr('fieldDir')}: ${detail.directory}`,
    ]
    onCopy(rows.join('\n'))
  }

  const pillClass = running ? ' is-running' : suspended ? ' is-suspended' : state === 'broken' ? ' is-broken' : transitioning ? ' is-busy' : ''
  const dropStyle = detail && !installing
    ? ({ '--wails-drop-target': 'drop' } as React.CSSProperties)
    : undefined

  const formatSuspendTime = (iso?: string) => {
    if (!iso) return ''
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return ''
    try {
      const loc = locale === 'en-XA' ? 'en-US' : locale
      return new Intl.DateTimeFormat(loc, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))
    } catch {
      return ''
    }
  }

  return (
    <div className="page vm-page vm-page-drop rg-p-vm-page" data-vm-state={state} data-driver={driverID} style={dropStyle}>
      {dropping && (
        <div className="drop-banner" role="status" aria-live="polite">
          <Upload size={16} aria-hidden="true" />
          <span>{tr('dropFilesHint')}</span>
        </div>
      )}
      {/* Screen + summary: stacked, or side by side when the column is wide (container query in app.css). */}
      <div className="vm-top">
      <section className="vm-hero rg-p-vm-header" aria-labelledby="vm-name">
        <div className="rg-p-vm-preview" style={{ position: 'relative' }}>
          <span data-rg-slot="vm.preview.tl" className="rg-preview-anchor tl" />
          <span data-rg-slot="vm.preview.tr" className="rg-preview-anchor tr" />
          <span data-rg-slot="vm.preview.bl" className="rg-preview-anchor bl" />
          <span data-rg-slot="vm.preview.br" className="rg-preview-anchor br" />
        <VMScreen
          thumb={thumb}
          art={<VersionArt shape="screen" className="vm-screen-art" major={macosMajor} name={shownName} />}
          running={running}
          startLabel={suspended ? tr('resume') : tr('start')}
          showLabel={tr('showWindow')}
          shotLabel={tr('copyScreenshot')}
          onStart={!busy && (state === 'stopped' || (suspended && canSuspend)) ? () => onAction(suspended ? 'resume' : 'start') : undefined}
          onShow={running && !busy ? () => onAction('focus') : undefined}
          onScreenshot={running && !busy ? () => onAction('screenshot') : undefined}
        />
        </div>
        {editingName ? (
          <input
            ref={nameInputRef}
            className="vm-name-input"
            value={nameDraft}
            maxLength={60}
            placeholder={name}
            aria-label={tr('displayNameLabel')}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => void saveName()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void saveName() }
              if (e.key === 'Escape') { e.preventDefault(); setEditingName(false) }
            }}
          />
        ) : (
          <h1 className="vm-hero-name" id="vm-name">
            <Tip label={displayName ? tr('displayNameTip', { name }) : tr('displayNameEdit')}>
              <button type="button" className="vm-name-btn" onClick={startRename}>
                <span>{shownName}</span>
                <Pencil size={15} className="vm-name-pencil" aria-hidden="true" />
              </button>
            </Tip>
          </h1>
        )}
        <div className={`vm-hero-pill${pillClass}`} role="status">
          <StatusShape kind={statusKind(state)} />
          <span>{tr(`state_${state}` as I18nKey)}</span>
          {running && stats && stats.uptime_seconds > 0 && <span className="vm-hero-uptime">· {formatUptime(stats.uptime_seconds, locale)}</span>}
        </div>
        <span className="rg-slot-anchor" data-rg-slot="vm.header.trailing" />
        <div className="vm-hero-actions rg-p-vm-actions">
          {primary}
          {secondary}
          <Tip label={suspended ? tr('suspendedSettingsHint') : tr('settings')} shortcut={suspended ? undefined : 'Ctrl+,'}>
            <span>
              <Button icon={<Settings size={14} aria-hidden="true" />} disabled={!detail || suspended || transitioning} onClick={onSettings}>{tr('settingsEllipsis')}</Button>
            </span>
          </Tip>
          {menu}
          <span className="rg-slot-anchor" data-rg-slot="vm.toolbar" />
        </div>
      </section>

      {specs.length > 0 && (
        <div className={`vm-spec-card rg-p-vm-summary${running ? ' is-live' : ''}`} role="list" data-rg-slot="vm.card">
          {specs.map((s) => (
            <Tip key={s.key} label={s.tip}>
              <div className="vm-spec-cell" role="listitem" tabIndex={0}>
                <span className="vm-spec-icon">{s.icon}</span>
                <span className="vm-spec-label">{s.label}</span>
                <span className="vm-spec-val">{s.value}</span>
                {s.meter && (
                  <span className="vm-spec-meter" data-idle={s.meter.idle || undefined} aria-hidden="true">
                    <span className={`meter-fill${s.meter.tone}`} style={{ transform: `scaleX(${s.meter.idle ? 0 : s.meter.pct / 100})` }} />
                  </span>
                )}
              </div>
            </Tip>
          ))}
        </div>
      )}
      </div>

      {state === 'broken' && (
        <div className="notice notice-error" role="alert">
          <span className="notice-main">
            <AlertTriangle size={15} className="notice-icon" aria-hidden="true" />
            <span>{tr('brokenHint')}</span>
          </span>
        </div>
      )}

      {suspended && (() => {
        const suspTime = formatSuspendTime(detail?.suspend_info?.created_at)
        const suspSize = detail?.suspend_info?.vmstate_size
          ? formatBytes(detail.suspend_info.vmstate_size, locale)
          : (detail?.memory ? formatMemory(detail.memory, locale) : '—')
        return (
          <div className="notice notice-info">
            <span className="notice-main">
              <Pause size={15} className="notice-icon" aria-hidden="true" />
              <span className="notice-text">
                <span className="notice-title">{tr('suspendedNoticeTitle')}</span>
                <span className="notice-sub">
                  {suspTime
                    ? tr('suspendedNoticeDescWithTime', { time: suspTime, size: suspSize })
                    : tr('suspendedNoticeDesc', { size: suspSize })}
                </span>
                {!canSuspend && <span id={resumeHintId} className="notice-sub">{tr('resumeUnavailable')}</span>}
              </span>
            </span>
          </div>
        )
      })()}

      {pending.length > 0 && (
        <div className="notice notice-info">
          <span className="notice-main">
            <Info size={15} className="notice-icon" aria-hidden="true" />
            <span className="notice-text">
              <span className="notice-title">{running ? tr('pendingRestartHint') : tr('pendingTitle')}</span>
              <span className="notice-sub">{pending.map((p) => pendingChangeText(locale, p, host)).join(' · ')}</span>
            </span>
          </span>
          {running && (
            <Button busy={busyAction === 'restart'} disabled={busy} onClick={() => onAction('restart')}>
              {tr('restartToApply')}
            </Button>
          )}
        </div>
      )}

      {(host.data_root_drive_type === 'usb' || host.data_root_drive_type === 'removable' || host.data_root_drive_type === 'network') && (
        <div className="notice">
          <span className="notice-main">
            <AlertTriangle size={15} className="notice-icon" aria-hidden="true" />
            <span>{tr('diagExternalDriveWarn', { dir: host.data_root })}</span>
          </span>
        </div>
      )}

      {stats && (stats.disk_backing_depth_warn || (stats.disk_backing_depth ?? 0) >= 2 || stats.disk_backing_broken) && (
        <div className="notice">
          <span className="notice-main">
            <AlertTriangle size={15} className="notice-icon" aria-hidden="true" />
            <span>
              {stats.disk_backing_broken
                ? tr('diagBackingChainBroken', { depth: stats.disk_backing_depth ?? 1 })
                : tr('diagBackingChainWarn', { depth: stats.disk_backing_depth ?? 2 })}
            </span>
          </span>
        </div>
      )}

      {(host.memory_load_pct ?? 0) >= 85 && (
        <div className="notice">
          <span className="notice-main">
            <AlertTriangle size={15} className="notice-icon" aria-hidden="true" />
            <span>{tr('diagHighMemWarn', { pct: host.memory_load_pct ?? 0 })}</span>
          </span>
        </div>
      )}

      {detail && !detail.has_installer && detail.disk_controller === 'ahci' && (
        <div className="notice notice-info">
          <span className="notice-main">
            <Info size={15} className="notice-icon" aria-hidden="true" />
            <span>{tr('diagAhciUpgradeHint')}</span>
          </span>
          <Button busy={busyAction === 'upgradeNVMe'} disabled={busy} onClick={() => onAction('upgradeNVMe')}>
            {tr('upgradeToNVMe')}
          </Button>
        </div>
      )}

      {detail && installing && (!installGuideEnabled || state === 'stopped') && (() => {
        const hasInstaller = detail.has_installer
        const isOffline = hasInstaller && /offline-installer/i.test(detail.installer_path ?? '')
        const badgeKey: I18nKey = !hasInstaller
          ? 'guideKindBuiltIn'
          : isOffline
            ? 'guideKindOffline'
            : 'guideKindOnline'
        if (installGuideEnabled) {
          return (
            <section className="card rg-p-card" aria-labelledby="guide-title">
              <h2 className="card-title" id="guide-title">
                {tr('guideTitle')}{' '}
                <span className="badge rg-p-badge">{tr(badgeKey)}</span>
              </h2>
              <p className="card-desc">{tr('guideStartHint')}</p>
              <div className="card-foot">
                {!hasInstaller && (
                  <Button
                    icon={<Disc size={14} aria-hidden="true" />}
                    busy={busyAction === 'attachInstaller'}
                    disabled={busy}
                    onClick={() => onAction('attachInstaller')}
                  >
                    {tr('attachInstaller')}
                  </Button>
                )}
                <Button busy={busyAction === 'finishInstall'} disabled={busy} onClick={() => onAction('finishInstall')}>
                  {tr('finishInstall')}
                </Button>
              </div>
            </section>
          )
        }
        const finish = (
          <Button
            variant={running ? 'primary' : 'secondary'}
            busy={busyAction === 'finishInstall'}
            disabled={busy}
            onClick={() => onAction('finishInstall')}
          >
            {tr('finishInstall')}
          </Button>
        )
        // Each step's number is a checkbox the user ticks off (kept per VM).
        const step = (n: number, body: React.ReactNode) => {
          const done = doneSteps.includes(n)
          return (
            <li className={`guide-step${done ? ' is-done' : ''}`}>
              <button
                type="button"
                className={`guide-step-btn${done ? ' done' : ''}`}
                aria-pressed={done}
                onClick={() => toggleGuideStep(n)}
              >
                {done ? <Check size={12} aria-hidden="true" /> : n}
              </button>
              <span className="guide-step-body">{body}</span>
            </li>
          )
        }
        return (
          <section className="card rg-p-card" aria-labelledby="guide-title">
            <h2 className="card-title" id="guide-title">
              {tr('guideTitle')}{' '}
              <span className={`badge rg-p-badge ${isOffline ? 'badge-ok' : ''}`}>{tr(badgeKey)}</span>
            </h2>
            {!hasInstaller ? (
              <>
                <ol className="guide-steps">
                  {step(1, tr('guideBuiltIn1'))}
                  {step(2, tr('guideBuiltIn2'))}
                  {step(3, tr('guideBuiltIn3'))}
                </ol>
                <div className="card-foot">
                  <Button
                    icon={<Disc size={14} aria-hidden="true" />}
                    busy={busyAction === 'attachInstaller'}
                    disabled={busy}
                    onClick={() => onAction('attachInstaller')}
                  >
                    {tr('attachInstaller')}
                  </Button>
                  {finish}
                </div>
              </>
            ) : isOffline ? (
              <>
                <ol className="guide-steps">
                  {step(1, tr('guideOffline1'))}
                  {step(2, (
                    <>
                      {tr('guideOffline2')}
                      <div className="cmd-line guide-cmd">
                        <code>{OFFLINE_INSTALL_CMD}</code>
                        <IconButton small label={tr('copy')} icon={<Copy size={14} />} onClick={() => onCopy(OFFLINE_INSTALL_CMD)} />
                        {running && (
                          <IconButton small label={tr('typeIntoVM')} icon={<Keyboard size={14} />} busy={busyAction === 'type'} disabled={busy} onClick={() => onTypeText(OFFLINE_INSTALL_CMD)} />
                        )}
                      </div>
                    </>
                  ))}
                  {step(3, tr('guideOffline3'))}
                </ol>
                <div className="card-foot">{finish}</div>
              </>
            ) : (
              <>
                <ol className="guide-steps">
                  {step(1, tr('guideStep1'))}
                  {step(2, tr('guideStep2'))}
                  {step(3, tr('guideStep3'))}
                </ol>
                <div className="card-foot">{finish}</div>
              </>
            )}
          </section>
        )
      })()}

      {detail && (() => {
        const tools = !installing
        if (!tools && detail.ssh_port <= 0) return null
        const gtConnected = stats?.guest_tools_connected ?? detail.guest_tools_connected ?? false
        const gtMountMode = stats?.guest_tools_mount_mode || detail.guest_tools_mount_mode || ''
        const gtSleepActive = stats?.guest_tools_sleep_guard ?? detail.guest_tools_sleep_active ?? false
        const gtAgentVersion = stats?.guest_tools_agent_version ?? detail.guest_tools_agent_version ?? 0
        const needsUpgrade = gtConnected && gtAgentVersion > 0 && gtAgentVersion < 12
        const gtAttachPending = running && pending.some((p) => p.field === 'guest_tools' && p.to === 'attached')
        // Plugin switched off: show the state and hide controls that would only fail.
        const gtOff = !!detail.guest_tools_disabled
        const gtAttached = detail.guest_tools_attached
        const showToolsAction = !gtOff && (gtAttached || !gtConnected || needsUpgrade)
        const toolsAction = gtAttached ? 'detachGuestTools' : 'attachGuestTools'
        const toolsActionLabel = gtAttached ? 'detachGuestTools' : needsUpgrade ? 'gtUpdate' : 'gtInstall'

        // One status word per state; how files are shared goes in the tooltip.
        let gtTone: 'ok' | 'warn' | 'idle' = 'idle'
        let gtStatus: string
        let gtTip: string
        if (gtOff) {
          gtStatus = tr('gtStatusOff'); gtTip = tr('gtStatusOffTip')
        } else if (needsUpgrade) {
          gtTone = 'warn'; gtStatus = tr('gtStatusUpgrade'); gtTip = tr('guestToolsUpgradeHint')
        } else if (gtConnected) {
          gtTone = 'ok'; gtStatus = tr('gtStatusConnected')
          gtTip = gtMountMode === 'webdav' ? tr('guestToolsModeWebDAV') : gtMountMode === 'sync' ? tr('guestToolsModeSync') : tr('gtStatusConnected')
        } else if (detail.guest_tools_configured) {
          gtStatus = running ? tr('gtStatusWaiting') : tr('gtStatusEnabled')
          gtTip = tr('gtStatusWaitingTip')
        } else {
          gtStatus = tr('gtStatusNone'); gtTip = tr('gtNotInstalledDesc')
        }
        const showInstallCmd = !gtOff && detail.guest_tools_attached && !gtAttachPending && (!gtConnected || needsUpgrade)
        const sshText = sshUser ? `ssh -p ${detail.ssh_port} ${sshUser}@127.0.0.1` : sshCommand(detail.ssh_port)

        return (
          <section className="section" aria-labelledby="conn-title">
            <h2 className="section-title" id="conn-title">{tr('connGroup')}</h2>
            <div className="conn-list">
              {detail.ssh_port > 0 && (
                <div className="conn-row">
                  <div className="conn-main">
                    <span className="conn-title">SSH</span>
                  </div>
                  <div className="conn-ctrl">
                    <div className="ssh-pill">
                      <code>{sshText}</code>
                      <IconButton small label={tr('copy')} icon={<Copy size={13} />} onClick={() => onCopy(sshText)} />
                    </div>
                    <Button icon={<Terminal size={13} aria-hidden="true" />} onClick={openSSHTerminal}>
                      {tr('sshOpenTerminal')}
                    </Button>
                    <Menu.Root
                      dir={localeDir(locale)}
                      open={sshMenuOpen}
                      onOpenChange={(o) => {
                        if (o) sshPointerClosed.current = false
                        setSshMenuOpen(o)
                      }}
                    >
                      <Tip label={tr('sshMore')} disabled={sshMenuOpen}>
                        <Menu.Trigger asChild>
                          <button
                            type="button"
                            className="icon-btn rg-p-icon-button sm"
                            aria-label={tr('sshMore')}
                            onPointerDown={() => { sshOpenedByPointer.current = true }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
                                sshOpenedByPointer.current = false
                              }
                            }}
                          >
                            <Ellipsis size={14} />
                          </button>
                        </Menu.Trigger>
                      </Tip>
                      <Menu.Portal>
                        <Menu.Content
                          className="menu rg-p-menu"
                          align="end"
                          sideOffset={4}
                          collisionPadding={8}
                          onPointerDownCapture={(e) => {
                            if (!(e.target as HTMLElement | null)?.closest('[data-disabled]')) {
                              sshPointerClosed.current = true
                            }
                          }}
                          onKeyDownCapture={() => { sshPointerClosed.current = false }}
                          onPointerDownOutside={() => { sshPointerClosed.current = true }}
                          onCloseAutoFocus={(e) => {
                            if (
                              sshOpenedByPointer.current
                              || sshPointerClosed.current
                              || hasVisibleDialog()
                            ) {
                              e.preventDefault()
                            }
                          }}
                        >
                          <Menu.Item className="menu-item rg-p-menu-item" onSelect={writeSSHConfig}>
                            <FileCode2 size={14} /> {tr('sshWriteConfig')}
                          </Menu.Item>
                          <Menu.Item className="menu-item rg-p-menu-item" onSelect={openVSCodeSSH}>
                            <Code2 size={14} /> {tr('sshOpenVSCode')}
                          </Menu.Item>
                          <Menu.Separator className="menu-sep" />
                          <Menu.Item className="menu-item rg-p-menu-item" onSelect={() => { setSshUserDraft(sshUser); setSshUserDialog(true) }}>
                            <UserRound size={14} /> {tr('sshSetUser')}
                          </Menu.Item>
                        </Menu.Content>
                      </Menu.Portal>
                    </Menu.Root>
                  </div>
                </div>
              )}
              {tools && (
                <div className="conn-row">
                  <div className="conn-main">
                    <span className="conn-title">{tr('guestToolsTitle')}</span>
                    <Tip label={gtTip}>
                      <span className={`conn-status is-${gtTone}`} tabIndex={0}>
                        <span className="conn-status-dot" aria-hidden="true" />
                        {gtStatus}
                      </span>
                    </Tip>
                  </div>
                  {suspended && showToolsAction && (
                    <span id={guestToolsHintId} className="hint">{tr('suspendedGuestToolsHint')}</span>
                  )}
                  <div className="conn-ctrl">
                    {showToolsAction && (
                      <Button
                        variant={gtAttached || detail.guest_tools_configured || guestToolsLocked ? 'secondary' : 'primary'}
                        icon={gtAttached ? undefined : <Disc size={13} aria-hidden="true" />}
                        busy={busyAction === toolsAction}
                        disabled={busy || guestToolsLocked}
                        aria-describedby={suspended ? guestToolsHintId : undefined}
                        onClick={() => onAction(toolsAction)}
                      >
                        {tr(toolsActionLabel)}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {tools && showInstallCmd && (
                <div className="conn-row conn-sub">
                  <div className="conn-main">
                    <span className="conn-meta">{tr('gtInstallSub')}</span>
                  </div>
                  <div className="conn-ctrl conn-ctrl-grow">
                    <div className="ssh-pill">
                      <code title={GUEST_TOOLS_INSTALL_CMD}>{GUEST_TOOLS_INSTALL_CMD}</code>
                      <IconButton small label={tr('copy')} icon={<Copy size={13} />} onClick={() => onCopy(GUEST_TOOLS_INSTALL_CMD)} />
                      {running && (
                        <IconButton small label={tr('typeIntoVM')} icon={<Keyboard size={13} />} busy={busyAction === 'type'} disabled={busy} onClick={() => onTypeText(GUEST_TOOLS_INSTALL_CMD)} />
                      )}
                    </div>
                  </div>
                </div>
              )}
              {tools && !gtOff && (
                <div className="conn-row">
                  <div className="conn-main">
                    <span className="conn-title">{tr('sharedFolder')}</span>
                    <span className="conn-meta mono" title="~/Desktop/ReimsShare">~/Desktop/ReimsShare</span>
                  </div>
                  <div className="conn-ctrl">
                    <Button icon={<Upload size={13} aria-hidden="true" />} disabled={busy} onClick={onDeliverFile}>{tr('deliverFileShort')}</Button>
                    <Button icon={<FolderOpen size={13} aria-hidden="true" />} disabled={busy} onClick={() => onAction('openSharedFolder')}>{tr('openShort')}</Button>
                  </div>
                </div>
              )}
              {tools && !gtOff && (
                <div className="conn-row">
                  <div className="conn-main">
                    <span className="conn-title">{tr('guestToolsPreventSleep')}</span>
                    {gtSleepActive && (
                      <span className="conn-meta ok-text"><Activity size={12} aria-hidden="true" /> {tr('guestToolsSleepActive')}</span>
                    )}
                  </div>
                  <div className="conn-ctrl">
                    <Switch label={tr('guestToolsPreventSleep')} checked={!!detail.guest_tools_prevent_sleep} onChange={onTogglePreventSleep} />
                  </div>
                </div>
              )}
              {canUseHostDNS && (() => {
                const dnsEnabled = hostDNS?.host_dns_enabled ?? false
                const dnsActive = hostDNS?.host_dns_active ?? false
                const dnsStale = hostDNS?.host_dns_config_stale ?? false
                const dnsReported = hostDNS?.host_dns_reported ?? false
                const toolsAttached = !!detail.guest_tools_attached
                const disableCmd = toolsAttached
                  ? HOST_DNS_DISABLE_CMD
                  : 'sh /private/etc/reims-host-dns/Disable-Host-DNS.command'
                const showApplySub = dnsEnabled && (dnsStale || !dnsActive)
                const showDisableSub = dnsActive || dnsStale || (dnsEnabled && running && !dnsReported)

                let dnsStatus: React.ReactNode
                if (hostDNSLoadErr && hostDNS === null) {
                  dnsStatus = <span className="conn-meta danger-text">{hostDNSLoadErr}</span>
                } else if (dnsEnabled && dnsReported && dnsStale) {
                  dnsStatus = (
                    <span className="conn-status is-warn">
                      <span className="conn-status-dot" aria-hidden="true" />
                      {tr('hostDNSStatusStale')}
                    </span>
                  )
                } else if (dnsEnabled && dnsReported && dnsActive) {
                  dnsStatus = (
                    <span className="conn-status is-ok">
                      <span className="conn-status-dot" aria-hidden="true" />
                      {tr('hostDNSStatusActive')}
                    </span>
                  )
                } else if (dnsEnabled) {
                  dnsStatus = (
                    <span className="conn-status">
                      <span className="conn-status-dot" aria-hidden="true" />
                      {tr('hostDNSStatusPending')}
                    </span>
                  )
                } else if (dnsReported && (dnsActive || dnsStale)) {
                  dnsStatus = (
                    <span className="conn-status is-warn">
                      <span className="conn-status-dot" aria-hidden="true" />
                      {tr('hostDNSStatusStillActive')}
                    </span>
                  )
                } else {
                  dnsStatus = (
                    <span className="conn-meta" title={tr('hostDNSOffHint')}>
                      {tr('hostDNSOffHint')}
                    </span>
                  )
                }

                return (
                  <>
                    <div className="conn-row">
                      <div className="conn-main">
                        <span className="conn-title">{tr('guestToolsHostDNS')}</span>
                        {dnsStatus}
                      </div>
                      <div className="conn-ctrl">
                        <Switch
                          label={tr('guestToolsHostDNS')}
                          checked={dnsEnabled}
                          disabled={busy || guestToolsLocked || hostDNSBusy || hostDNS === null || (dnsEnabled && (dnsActive || dnsStale))}
                          onChange={(checked) => void handleToggleHostDNS(checked)}
                        />
                      </div>
                    </div>
                    {showApplySub && (
                      <div className="conn-row conn-sub">
                        <div className="conn-main">
                          <span className="conn-meta">
                            {tr(!toolsAttached ? 'hostDNSAttachHint' : dnsStale ? 'hostDNSStaleHint' : 'hostDNSApplyHint')}
                          </span>
                        </div>
                        {toolsAttached && (
                          <div className="conn-ctrl conn-ctrl-grow">
                            <div className="ssh-pill">
                              <code title={HOST_DNS_APPLY_CMD}>{HOST_DNS_APPLY_CMD}</code>
                              <IconButton small label={tr('copy')} icon={<Copy size={13} />} onClick={() => onCopy(HOST_DNS_APPLY_CMD)} />
                              {running && (
                                <IconButton small label={tr('typeIntoVM')} icon={<Keyboard size={13} />} busy={busyAction === 'type'} disabled={busy} onClick={() => onTypeText(HOST_DNS_APPLY_CMD)} />
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    {showDisableSub && (
                      <div className="conn-row conn-sub">
                        <div className="conn-main">
                          <span className="conn-meta">{tr('hostDNSDisableCmdHint')}</span>
                        </div>
                        <div className="conn-ctrl conn-ctrl-grow">
                          <div className="ssh-pill">
                            <code title={disableCmd}>{disableCmd}</code>
                            <IconButton small label={tr('copy')} icon={<Copy size={13} />} onClick={() => onCopy(disableCmd)} />
                            {running && (
                              <IconButton small label={tr('typeIntoVM')} icon={<Keyboard size={13} />} busy={busyAction === 'type'} disabled={busy} onClick={() => onTypeText(disableCmd)} />
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
          </section>
        )
      })()}

      {showSnapshots && (
        <section className="section">
          <div className="section-title">
            <span className="hstack">
              <HostIcon name="snapshot"><History size={14} aria-hidden="true" /></HostIcon>
              <span>{tr('snapshotsTitle')}</span>
              <span className="snap-meta-hint">· {tr('snapshotHint')}</span>
            </span>
            <Tip label={running || suspended || transitioning ? tr('snapshotStopFirst') : tr('snapshotCreate')}>
              <span>
                <Button
                  variant="ghost"
                  icon={<Plus size={13} aria-hidden="true" />}
                  disabled={running || suspended || transitioning || !!snapBusy}
                  onClick={() => setCreatingSnap((v) => !v)}
                >
                  {tr('snapshotCreate')}
                </Button>
              </span>
            </Tip>
          </div>
          <div className="conn-list">
            {creatingSnap && (
              <div className="snap-create-bar">
                <input
                  className="input rg-p-input"
                  value={snapDraft}
                  maxLength={64}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={tr('snapshotNamePlaceholder')}
                  autoFocus
                  onChange={(e) => setSnapDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && snapDraft.trim()) { e.preventDefault(); void handleCreateSnapshot() }
                    if (e.key === 'Escape') { e.preventDefault(); setCreatingSnap(false) }
                  }}
                />
                <Button variant="primary" busy={snapBusy === 'create'} disabled={!snapDraft.trim() || !!snapBusy} onClick={() => void handleCreateSnapshot()}>
                  {tr('save')}
                </Button>
                <Button variant="ghost" onClick={() => setCreatingSnap(false)}>{tr('cancel')}</Button>
              </div>
            )}
            {snapshots.length === 0 ? (
              <div className="conn-row">
                <span className="conn-meta">{tr('snapshotEmpty')}</span>
              </div>
            ) : (
              snapshots.map((s) => (
                <div className="conn-row" key={s.id || s.name}>
                  <div className="conn-main">
                    <span className="conn-title">{s.name}</span>
                    {s.created_at > 0 && <span className="conn-meta tnum">{formatSnapTime(s.created_at)}</span>}
                  </div>
                  <div className="conn-ctrl">
                    <Button
                      icon={<RotateCcw size={13} aria-hidden="true" />}
                      busy={snapBusy === `restore:${s.name}`}
                      disabled={running || suspended || transitioning || !!snapBusy}
                      onClick={() => setRestoreTarget(s.name)}
                    >
                      {tr('snapshotRestore')}
                    </Button>
                    <IconButton
                      small
                      label={tr('snapshotDelete')}
                      icon={<Trash size={14} />}
                      busy={snapBusy === `delete:${s.name}`}
                      disabled={running || suspended || transitioning || !!snapBusy}
                      onClick={() => void handleDeleteSnapshot(s.name)}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {detail && (
        <details className="tech">
          <summary><ChevronRight size={14} aria-hidden="true" /> {tr('techInfo')}</summary>
          <div className="tech-body">
            <IconButton small className="tech-copy" label={tr('copyTechInfo')} icon={<Copy size={14} />} onClick={copyTechSummary} />
            <dl className="kv-list">
              <dt>{tr('fieldVMName')}</dt><dd className="mono">{name}</dd>
              <dt>{tr('fieldKind')}</dt><dd>{detail.kind || '—'}</dd>
              <dt>{tr('fieldCPUModel')}</dt><dd className="mono">{detail.cpu_model || 'auto'}</dd>
              <dt>{tr('fieldGraphicsBackend')}</dt><dd>{detail.graphics}</dd>
              {detail.gpu && detail.gpu !== 'auto' && (<><dt>{tr('fieldICD')}</dt><dd className="mono">{detail.gpu}</dd></>)}
              <dt>{tr('resolution')}</dt><dd>{detail.displays} × {detail.resolution}</dd>
              <dt>{tr('fieldController')}</dt><dd>{detail.disk_controller}</dd>
              <dt>{tr('fieldDisk')}</dt><dd className="mono">{detail.disk}</dd>
              <dt>{tr('fieldNetwork')}</dt><dd className="mono">{detail.network_summary || tr('off')}</dd>
              <dt>{tr('fieldAudio')}</dt><dd>{detail.audio_raw || tr('off')}</dd>
              {detail.guest_lang && (<><dt>{tr('guestLang')}</dt><dd className="mono">{detail.guest_lang}</dd></>)}
              <dt>{tr('fieldDir')}</dt><dd className="mono">{detail.directory}</dd>
            </dl>
          </div>
        </details>
      )}

      {/* These keys only work inside the VM window, so they show while it runs. */}
      {detail && running && (detail.graphics === 'vmware-svga' ? (
        <p className="vm-footnote">
          <kbd>Ctrl+Alt+F</kbd> {tr('shortcutBarFullscreen')}
          <span className="sep">·</span>
          <kbd>Ctrl+Alt+G</kbd> {tr('shortcutBarRelease')}
        </p>
      ) : detail.capture ? (
        <p className="vm-footnote">
          <kbd>Ctrl+Alt+Win</kbd> {tr('shortcutBarRelease')}
        </p>
      ) : null)}

      {sshUserDialog && (
        <Alert.Root open onOpenChange={(open) => { if (!open) setSshUserDialog(false) }}>
          <Alert.Portal>
            <Alert.Overlay className="overlay" />
            <Alert.Content className="dialog rg-p-dialog sm" data-tone="neutral">
              <div className="dialog-body">
                <Alert.Title className="dialog-title">{tr('sshUserTitle')}</Alert.Title>
                <Alert.Description className="dialog-desc">{tr('sshUserDesc')}</Alert.Description>
                <div className="field field-spaced">
                  <input
                    className="input rg-p-input mono"
                    value={sshUserDraft}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={tr('sshUserPlaceholder')}
                    autoFocus
                    onChange={(e) => setSshUserDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveSSHUser() } }}
                  />
                </div>
              </div>
              <div className="dialog-foot">
                <Alert.Cancel asChild><button type="button" className="btn rg-p-button">{tr('cancel')}</button></Alert.Cancel>
                <Alert.Action asChild>
                  <button type="button" className="btn rg-p-button btn-primary" onClick={() => void saveSSHUser()}>{tr('save')}</button>
                </Alert.Action>
              </div>
            </Alert.Content>
          </Alert.Portal>
        </Alert.Root>
      )}

      {restoreTarget && (
        <Alert.Root open onOpenChange={(open) => { if (!open) setRestoreTarget(null) }}>
          <Alert.Portal>
            <Alert.Overlay className="overlay" />
            <Alert.Content className="dialog rg-p-dialog sm" data-tone="danger">
              <div className="dialog-body">
                <Alert.Title className="dialog-title">{tr('snapshotRestoreTitle', { name: restoreTarget })}</Alert.Title>
                <Alert.Description className="dialog-desc">{tr('snapshotRestoreDesc')}</Alert.Description>
              </div>
              <div className="dialog-foot">
                <Alert.Cancel asChild><button type="button" className="btn rg-p-button">{tr('cancel')}</button></Alert.Cancel>
                <Alert.Action asChild>
                  <button type="button" className="btn rg-p-button btn-danger" onClick={() => void handleRestoreSnapshot(restoreTarget)}>
                    {tr('snapshotRestore')}
                  </button>
                </Alert.Action>
              </div>
            </Alert.Content>
          </Alert.Portal>
        </Alert.Root>
      )}
    </div>
  )
}

/**
 * The VM's own screen as its picture (as UTM and Parallels do): live while it
 * runs (click to bring its window forward; a camera button copies a
 * screenshot), the last frame dimmed while it is stopped (hover shows a start
 * button), and its macOS version artwork until a frame exists. Each new frame
 * fades in over the previous one.
 */
const VMScreen: React.FC<{
  thumb: VMThumbnail | null
  art: React.ReactNode
  running: boolean
  startLabel: string
  showLabel: string
  shotLabel: string
  onStart?: () => void
  onShow?: () => void
  onScreenshot?: () => void
}> = ({ thumb, art, running, startLabel, showLabel, shotLabel, onStart, onShow, onScreenshot }) => {
  const prev = useRef<string>('')
  const shown = thumb?.data_url ?? ''
  const under = prev.current !== shown ? prev.current : ''
  useEffect(() => { prev.current = shown }, [shown])

  // The page's own buttons are the keyboard path; the screen is a pointer shortcut.
  const act = onShow ?? onStart
  const overlay = onShow ? (
    <span className="vm-screen-chip" aria-hidden="true"><AppWindow size={13} /> {showLabel}</span>
  ) : onStart ? (
    <span className="vm-screen-play" aria-hidden="true"><Play size={18} fill="currentColor" /></span>
  ) : null

  return (
    <div
      className={`vm-display-unit${act ? ' is-actionable' : ''}`}
      onClick={act}
      title={onShow ? showLabel : onStart ? startLabel : undefined}
    >
      <div
        className={`vm-screen${running ? ' is-live' : ' is-idle'}`}
        style={shown && under ? { backgroundImage: `url(${under})` } : undefined}
      >
        {shown ? <img key={thumb?.captured_at} className="vm-screen-img" src={shown} alt="" draggable={false} /> : art}
        {running && <span className="vm-screen-live" aria-hidden="true" />}
        {running && shown && onScreenshot && (
          <Tip label={shotLabel} side="left">
            <button
              type="button"
              className="vm-screen-shot"
              aria-label={shotLabel}
              onClick={(e) => { e.stopPropagation(); onScreenshot() }}
            >
              <Camera size={14} aria-hidden="true" />
            </button>
          </Tip>
        )}
        {overlay}
      </div>
      <div className="vm-display-stand" aria-hidden="true" />
    </div>
  )
}
