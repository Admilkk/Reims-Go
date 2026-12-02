import * as Ctx from '@radix-ui/react-context-menu'
import { AppWindow, Camera, CopyPlus, Cpu, Download, FolderOpen, Info, Maximize2, Pause, Play, Plus, Power, Puzzle, RotateCw, Settings, Square, Trash } from 'lucide-react'
import React, { useRef } from 'react'
import { I18nKey, localeDir, t } from '../i18n'
import { Locale, VMListItem } from '../types'
import { hasVisibleDialog } from '../lib/dialogState'
import { vmRefKey } from '../lib/vmRef'
import { IconButton, StatusShape, Tip, statusKind } from '../ui/controls'
import { VersionArt } from '../macos/VersionArt'
import { BrandMark, HostIcon } from '../ui/themeVisuals'
import { VMAction } from './VMPage'

export const HOST_ID = '__host__'
export const INSTALLERS_ID = '__installers__'
export const PLUGINS_ID = '__plugins__'
export const SETTINGS_ID = '__settings__'
export const ABOUT_ID = '__about__'

/** Pages that are not VMs; everything else selectable in the sidebar is a VM name. */
export const PAGE_IDS: readonly string[] = [HOST_ID, INSTALLERS_ID, PLUGINS_ID, SETTINGS_ID, ABOUT_ID]

interface Props {
  locale: Locale
  vms: VMListItem[]
  transitions: Record<string, string>
  /** VM name → currently running action (disables conflicting context menu actions). */
  busyActions?: Record<string, VMAction>
  selected: string
  hostReady: boolean
  /** Whether the active runtime supports VM suspend/resume. */
  canSuspend: boolean
  onSelect: (id: string) => void
  /** VM name → display name (its note); empty or missing shows the name. */
  displayNames?: Record<string, string>
  /** VM name → macOS major version for its icon; null shows the name's initial. */
  macosMajors?: Record<string, number | null>
  /** Double-click on a VM: its main action (start, or show its window). */
  onActivate?: (name: string) => void
  onNew: () => void
  onVMContextAction?: (name: string, action: VMAction | 'settings') => void
  /** An installer download is running (busy dot on the Installers entry). */
  downloading?: boolean
  /** Safe mode is active (third-party plugins skipped). */
  safeMode?: boolean
  /** Update capsule card shown under the brand (null when nothing to show). */
  updateCard?: React.ReactNode
  /** A newer release exists: dot on the About entry. */
  updateDot?: boolean
}

export const Sidebar: React.FC<Props> = ({
  locale, vms, transitions, busyActions = {}, selected, hostReady, canSuspend, onSelect, displayNames = {}, macosMajors = {}, onActivate, onNew, onVMContextAction, downloading, safeMode, updateCard, updateDot,
}) => {
  const tr = (k: I18nKey) => t(locale, k)
  const listRef = useRef<HTMLDivElement>(null)
  const ctxOpenedByPointerRef = useRef(false)
  const ids = [...vms.map((v) => vmRefKey(v)), INSTALLERS_ID, PLUGINS_ID, HOST_ID, SETTINGS_ID, ABOUT_ID]

  // Listbox keyboard model: ↑/↓/Home/End move selection and focus together.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const idx = ids.indexOf(selected)
    let next = -1
    if (e.key === 'ArrowDown') next = Math.min(ids.length - 1, idx + 1)
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = ids.length - 1
    if (next < 0) return
    e.preventDefault()
    onSelect(ids[next])
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(ids[next])}"]`)?.focus()
  }

  const hasSelectedInList = ids.includes(selected)
  const navBtn = (
    id: string,
    label: string,
    icon: React.ReactNode,
    badgeClass: string,
    stateLabel: string,
    kind: ReturnType<typeof statusKind> | null,
    onDoubleClick?: () => void,
    dot?: boolean,
    vm?: { state: string; driver: string; busy: boolean },
  ) => (
    <button
      key={id}
      type="button"
      role="option"
      data-id={id}
      className="nav-item rg-p-nav-item"
      data-selected={selected === id ? 'true' : 'false'}
      data-vm-state={vm?.state}
      data-driver={vm?.driver}
      data-busy={vm ? (vm.busy ? 'true' : 'false') : undefined}
      aria-selected={selected === id}
      aria-label={stateLabel ? t(locale, 'sidebarItemAria', { label, state: stateLabel }) : label}
      tabIndex={selected === id || (!hasSelectedInList && id === ids[0]) ? 0 : -1}
      onClick={() => onSelect(id)}
      onDoubleClick={onDoubleClick}
    >
      <span className={`nav-icon-badge ${badgeClass}`} aria-hidden="true">{icon}</span>
      <span className="nav-label">{label}</span>
      {dot && <span className="nav-dot" aria-hidden="true" />}
      {kind && (
        <Tip label={stateLabel} side="right">
          <span className="hstack"><StatusShape kind={kind} /></span>
        </Tip>
      )}
      {vm && <span className="rg-slot-anchor nav-item-trailing" data-rg-slot="nav.item.trailing" data-rg-key={id} aria-hidden="true" />}
    </button>
  )

  return (
    <div className="sidebar-wrap">
      <aside className="sidebar rg-p-sidebar">
        <div className="sidebar-brand">
          <BrandMark className="sidebar-brand-mark" />
          <span className="sidebar-brand-name">Reims-Go</span>
        </div>
        <div className="rg-slot-anchor" data-rg-slot="sidebar.header" />
        {updateCard}
        <div className="sidebar-head rg-p-sidebar-head">
          <span>{tr('sidebarVMs')}</span>
          <IconButton small label={tr('newVM')} shortcut="Ctrl+N" icon={<HostIcon name="new-vm"><Plus size={15} /></HostIcon>} onClick={onNew} tipSide="right" />
        </div>
        <div className="nav rg-p-nav" role="listbox" aria-label={tr('sidebarVMs')} ref={listRef} onKeyDown={onKeyDown}>
          <div className="nav-group rg-p-nav-group nav-vms" role="group" aria-label={tr('sidebarVMs')}>
          {vms.length === 0 && <div className="nav-empty rg-p-empty" data-rg-slot="empty.state">{tr('emptyVMs')}</div>}
          {vms.map((vm) => {
            const st = transitions[vmRefKey(vm)] ?? vm.state
            const running = st === 'running'
            const stopped = st === 'stopped'
            const suspended = st === 'suspended'
            const transitioning = st === 'starting' || st === 'stopping' || st === 'suspending' || st === 'resuming'
            const busyAction = Object.prototype.hasOwnProperty.call(busyActions, vm.name) ? busyActions[vm.name] : undefined
            const vmBusy = !!busyAction
            const label = displayNames[vm.name] || vm.name
            const trigger = navBtn(
              vmRefKey(vm),
              label,
              <VersionArt shape="tile" major={macosMajors[vm.name] ?? null} name={label} />,
              'nav-icon-art',
              t(locale, `state_${st}` as I18nKey),
              statusKind(st),
              onActivate ? () => onActivate(vmRefKey(vm)) : undefined,
              undefined,
              { state: st, driver: vm.driver_id ?? '', busy: vmBusy || transitioning },
            )
            if (!onVMContextAction) return trigger
            return (
              <Ctx.Root key={vmRefKey(vm)} dir={localeDir(locale)}>
                <Ctx.Trigger
                  asChild
                  onContextMenu={(e) => {
                    ctxOpenedByPointerRef.current = e.button === 2 && (e.clientX !== 0 || e.clientY !== 0)
                  }}
                >
                  {trigger}
                </Ctx.Trigger>
                <Ctx.Portal>
                  <Ctx.Content
                    className="menu rg-p-menu"
                    onCloseAutoFocus={(e) => {
                      if (
                        ctxOpenedByPointerRef.current
                        || hasVisibleDialog()
                      ) {
                        e.preventDefault()
                      }
                    }}
                  >
                    {stopped && (
                      <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'start')}>
                        <HostIcon name="start"><Play size={14} /></HostIcon> {tr('start')}
                      </Ctx.Item>
                    )}
                    {suspended && (
                      <>
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy || !canSuspend} onSelect={() => onVMContextAction(vmRefKey(vm), 'resume')}>
                          <HostIcon name="resume"><Play size={14} /></HostIcon> {tr('resume')}
                        </Ctx.Item>
                        {!canSuspend && <Ctx.Label className="menu-group-label">{tr('resumeUnavailable')}</Ctx.Label>}
                        <Ctx.Item className="menu-item rg-p-menu-item danger" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'discardSuspend')}>
                          <Power size={14} /> {tr('discardSuspend')}
                        </Ctx.Item>
                      </>
                    )}
                    {running && (
                      <>
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'focus')}>
                          <HostIcon name="window"><AppWindow size={14} /></HostIcon> {tr('showWindow')}
                        </Ctx.Item>
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'fullscreen')}>
                          <HostIcon name="fullscreen"><Maximize2 size={14} /></HostIcon> {tr('toggleFullscreen')}
                        </Ctx.Item>
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'screenshot')}>
                          <HostIcon name="screenshot"><Camera size={14} /></HostIcon> {tr('copyScreenshot')}
                        </Ctx.Item>
                        {canSuspend && (
                          <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'suspend')}>
                            <HostIcon name="suspend"><Pause size={14} /></HostIcon> {tr('suspend')}
                          </Ctx.Item>
                        )}
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'stop')}>
                          <HostIcon name="stop"><Square size={14} /></HostIcon> {tr('stop')}
                        </Ctx.Item>
                        <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'restart')}>
                          <HostIcon name="restart"><RotateCw size={14} /></HostIcon> {tr('restart')}
                        </Ctx.Item>
                      </>
                    )}
                    {(running || transitioning) && (
                      <Ctx.Item className="menu-item rg-p-menu-item danger" disabled={busyAction === 'forceStop'} onSelect={() => onVMContextAction(vmRefKey(vm), 'forceStop')}>
                        <HostIcon name="force-stop"><Power size={14} /></HostIcon> {tr('forceStop')}
                      </Ctx.Item>
                    )}
                    <Ctx.Separator className="menu-sep" />
                    <Ctx.Item className="menu-item rg-p-menu-item" disabled={suspended || transitioning} onSelect={() => onVMContextAction(vmRefKey(vm), 'settings')}>
                      <HostIcon name="settings"><Settings size={14} /></HostIcon> {tr('settingsEllipsis')}
                    </Ctx.Item>
                    <Ctx.Item className="menu-item rg-p-menu-item" onSelect={() => onVMContextAction(vmRefKey(vm), 'openSharedFolder')}>
                      <HostIcon name="folder"><FolderOpen size={14} /></HostIcon> {tr('openSharedFolder')}
                    </Ctx.Item>
                    {stopped && (
                      <Ctx.Item className="menu-item rg-p-menu-item" disabled={vmBusy} onSelect={() => onVMContextAction(vmRefKey(vm), 'cloneVM')}>
                        <HostIcon name="clone"><CopyPlus size={14} /></HostIcon> {tr('cloneVM')}
                      </Ctx.Item>
                    )}
                    <Ctx.Item className="menu-item rg-p-menu-item" onSelect={() => onVMContextAction(vmRefKey(vm), 'openFolder')}>
                      <HostIcon name="folder"><FolderOpen size={14} /></HostIcon> {tr('openFolder')}
                    </Ctx.Item>
                    <Ctx.Separator className="menu-sep" />
                    <Ctx.Item className="menu-item rg-p-menu-item danger" disabled={vmBusy || running || suspended || transitioning} onSelect={() => onVMContextAction(vmRefKey(vm), 'delete')}>
                      <HostIcon name="delete"><Trash size={14} /></HostIcon> {tr('delete')}
                    </Ctx.Item>
                  </Ctx.Content>
                </Ctx.Portal>
              </Ctx.Root>
            )
          })}
          </div>
          <div className="nav-group rg-p-nav-group nav-system" role="group" aria-label={tr('sidebarSystem')}>
          {navBtn(
            INSTALLERS_ID,
            tr('sidebarInstallers'),
            <Download size={13} />,
            'nav-icon-installers',
            downloading ? tr('installersDownloading') : '',
            downloading ? 'busy' : null,
          )}
          {navBtn(
            PLUGINS_ID,
            tr('sidebarPlugins'),
            <HostIcon name="plugin"><Puzzle size={13} /></HostIcon>,
            'nav-icon-plugins',
            safeMode ? tr('pluginSafeModeShort') : '',
            safeMode ? 'warn' : null,
          )}
          {navBtn(
            HOST_ID,
            tr('sidebarHost'),
            <Cpu size={13} />,
            'nav-icon-host',
            tr(hostReady ? 'hostReady' : 'hostNeedsAction'),
            hostReady ? 'running' : 'warn',
          )}
          {navBtn(
            SETTINGS_ID,
            tr('sidebarSettings'),
            <HostIcon name="settings"><Settings size={13} /></HostIcon>,
            'nav-icon-settings',
            '',
            null,
          )}
          {navBtn(
            ABOUT_ID,
            tr('settingsAbout'),
            <HostIcon name="info"><Info size={13} /></HostIcon>,
            'nav-icon-about',
            '',
            null,
            undefined,
            updateDot,
          )}
          </div>
        </div>
        <div className="rg-slot-anchor" data-rg-slot="sidebar.footer" />
      </aside>
    </div>
  )
}
