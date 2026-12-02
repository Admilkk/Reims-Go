import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, PanelLeft } from 'lucide-react'
import React, { useRef, useState } from 'react'
import { I18nKey, localeDir, t } from '../i18n'
import { hasVisibleDialog } from '../lib/dialogState'
import { useVMStats } from '../lib/vmStats'
import { Locale } from '../types'
import { Tip } from '../ui/controls'
import type { ThemeMode } from './AppSettingsPage'
import { ABOUT_ID, HOST_ID, INSTALLERS_ID, PLUGINS_ID, SETTINGS_ID } from './Sidebar'
import { VMAction } from './VMPage'

export const REPO_URL = 'https://github.com/Nwflower/Reims-Go'

const MENU_IDS = ['vm', 'view', 'help'] as const
type MenuId = (typeof MENU_IDS)[number]

const HOVER_CLICK_GUARD_MS = 300

interface Props {
  locale: Locale
  sidebarOpen: boolean
  onToggleSidebar: () => void
  logsOpen: boolean
  onToggleLogs: () => void
  themeMode: ThemeMode
  canLight?: boolean
  canDark?: boolean
  onThemeMode: (mode: ThemeMode) => void
  /** The selected VM and its current state, or null on the system pages. */
  vm: { name: string; driver_id?: string; state: string; busy: boolean; graphics?: string; canSuspend: boolean } | null
  onNewVM: () => void
  onVMAction: (action: VMAction) => void
  onVMSettings: () => void
  onVMDelete: () => void
  onNavigate: (id: string) => void
  onOpenURL: (url: string) => void
  appVersion: string
}

/**
 * The title bar's left side: a sidebar toggle and a small menu bar (VM / View /
 * Help) that lists every command with its shortcut, so the keyboard paths are
 * discoverable and still reachable with the sidebar hidden. Once one menu is
 * open, hovering the next title switches to it, as in a native menu bar.
 */
export const TitleMenus: React.FC<Props> = ({
  locale, sidebarOpen, onToggleSidebar, logsOpen, onToggleLogs, themeMode, canLight = true, canDark = true, onThemeMode,
  vm, onNewVM, onVMAction, onVMSettings, onVMDelete, onNavigate, onOpenURL, appVersion,
}) => {
  const tr = (k: I18nKey, v?: Record<string, string | number>) => t(locale, k, v)
  const [menuState, setMenuState] = useState<{ id: MenuId | null; switched: boolean }>({ id: null, switched: false })
  const openRef = useRef<MenuId | null>(null)
  const navRef = useRef<HTMLElement>(null)
  const hoverOpenedRef = useRef<{ id: MenuId; at: number } | null>(null)
  const openedByPointerRef = useRef(false)
  const pointerClosedRef = useRef(false)

  const setActiveMenu = (next: MenuId | null, switched: boolean) => {
    openRef.current = next
    setMenuState({ id: next, switched })
  }

  const running = vm?.state === 'running'
  const stopped = vm?.state === 'stopped'
  const suspended = vm?.state === 'suspended'
  const transitioning = vm?.state === 'starting' || vm?.state === 'stopping' || vm?.state === 'suspending' || vm?.state === 'resuming'
  const vmBusy = !vm || vm.busy
  const canFullscreen = running && vm?.graphics !== 'vmware-svga'
  const stats = useVMStats(vm?.driver_id ?? '', canFullscreen && vm ? vm.name : null, running)
  const fullscreenLabel = !canFullscreen || !stats?.running
    ? tr('toggleFullscreen')
    : stats.window_fullscreen
      ? tr('exitFullscreen')
      : tr('enterFullscreen')

  const item = (label: string, onSelect: () => void, opts: { shortcut?: string; disabled?: boolean; danger?: boolean } = {}) => (
    <Menu.Item className={`menu-item rg-p-menu-item${opts.danger ? ' danger' : ''}`} disabled={opts.disabled} onSelect={onSelect}>
      <span className="menu-label">{label}</span>
      {opts.shortcut && <kbd className="menu-shortcut">{opts.shortcut}</kbd>}
    </Menu.Item>
  )
  const check = (label: string, checked: boolean, onSelect: () => void, shortcut?: string) => (
    <Menu.CheckboxItem className="menu-item rg-p-menu-item menu-item-check" checked={checked} onSelect={onSelect}>
      <Menu.ItemIndicator className="menu-check"><Check size={13} /></Menu.ItemIndicator>
      <span className="menu-label">{label}</span>
      {shortcut && <kbd className="menu-shortcut">{shortcut}</kbd>}
    </Menu.CheckboxItem>
  )

  // `indented`: the menu has check marks, so every row shares their indent.
  const menu = (id: MenuId, label: string, content: React.ReactNode, indented = false) => (
    <Menu.Root
      dir={localeDir(locale)}
      modal={false}
      open={menuState.id === id}
      onOpenChange={(o) => {
        if (o) {
          hoverOpenedRef.current = null
          pointerClosedRef.current = false
          setActiveMenu(id, openRef.current !== null && openRef.current !== id)
        } else if (openRef.current === id) {
          hoverOpenedRef.current = null
          setActiveMenu(null, false)
        }
      }}
    >
      <Menu.Trigger asChild>
        <button
          type="button"
          className="titlebar-menu"
          onPointerEnter={(e) => {
            if (e.pointerType !== 'mouse') return
            if (openRef.current && openRef.current !== id) {
              openedByPointerRef.current = true
              pointerClosedRef.current = false
              hoverOpenedRef.current = { id, at: performance.now() }
              setActiveMenu(id, true)
            }
          }}
          onPointerDown={(e) => {
            if (e.button === 0 && !e.ctrlKey) {
              openedByPointerRef.current = true
            }
            const h = hoverOpenedRef.current
            if (
              e.pointerType === 'mouse'
              && e.button === 0
              && !e.ctrlKey
              && openRef.current === id
              && h
              && h.id === id
              && performance.now() - h.at < HOVER_CLICK_GUARD_MS
            ) {
              hoverOpenedRef.current = null
              e.preventDefault()
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
              openedByPointerRef.current = false
            }
          }}
        >
          {label}
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className={`menu rg-p-menu titlebar-menu-content${indented ? ' menu-indented' : ''}`}
          data-menubar-switch={menuState.switched ? 'true' : undefined}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onPointerDownCapture={(e) => {
            if (!(e.target as HTMLElement | null)?.closest('[data-disabled]')) {
              pointerClosedRef.current = true
            }
          }}
          onKeyDownCapture={() => {
            pointerClosedRef.current = false
          }}
          onPointerDownOutside={(e) => {
            const orig = e.detail.originalEvent
            const target = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null
            const trigger = target?.closest('button.titlebar-menu') ?? null
            if (orig.button === 0 && !orig.ctrlKey && trigger && navRef.current?.contains(trigger)) {
              e.preventDefault()
              return
            }
            pointerClosedRef.current = true
          }}
          onCloseAutoFocus={(e) => {
            // Prevent Radix's deferred setTimeout(0) focus restoration from pulling focus
            // back to the old trigger when switching to a sibling menu (which triggers
            // onFocusOutside on the newly opened menu), when closed via pointer, or when
            // an item opens a modal dialog.
            if (
              openRef.current !== null
              || openedByPointerRef.current
              || pointerClosedRef.current
              || hasVisibleDialog()
            ) {
              e.preventDefault()
            }
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            const isRTL = navRef.current ? getComputedStyle(navRef.current).direction === 'rtl' : false
            const delta = (e.key === 'ArrowRight') !== isRTL ? 1 : -1
            const idx = MENU_IDS.indexOf(id)
            const nextId = MENU_IDS[(idx + delta + MENU_IDS.length) % MENU_IDS.length]
            hoverOpenedRef.current = null
            openedByPointerRef.current = false
            pointerClosedRef.current = false
            setActiveMenu(nextId, true)
          }}
        >
          {content}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )

  return (
    <div className="titlebar-left" onDoubleClick={(e) => e.stopPropagation()}>
      <Tip label={tr(sidebarOpen ? 'hideSidebar' : 'showSidebar')} shortcut="Ctrl+B" disabled={menuState.id !== null}>
        <button
          type="button"
          className="titlebar-icon"
          aria-label={tr(sidebarOpen ? 'hideSidebar' : 'showSidebar')}
          aria-pressed={sidebarOpen}
          onClick={onToggleSidebar}
        >
          <PanelLeft size={16} aria-hidden="true" />
        </button>
      </Tip>
      <nav ref={navRef} className="titlebar-menus" aria-label={tr('menuBar')}>
        {menu('vm', tr('menuVM'), (
          <>
            {item(tr('newVMEllipsis'), onNewVM, { shortcut: 'Ctrl+N' })}
            <Menu.Separator className="menu-sep" />
            {running
              ? item(tr('showWindow'), () => onVMAction('focus'), { shortcut: 'Ctrl+Enter', disabled: vmBusy })
              : suspended
                ? item(tr('resume'), () => onVMAction('resume'), { shortcut: vm?.canSuspend ? 'Ctrl+Enter' : undefined, disabled: vmBusy || !vm?.canSuspend })
                : item(tr('start'), () => onVMAction('start'), { shortcut: 'Ctrl+Enter', disabled: vmBusy || !stopped })}
            {suspended && !vm?.canSuspend && <Menu.Label className="menu-group-label">{tr('resumeUnavailable')}</Menu.Label>}
            {item(fullscreenLabel, () => onVMAction('fullscreen'), { disabled: vmBusy || !canFullscreen })}
            {item(tr('suspend'), () => onVMAction('suspend'), { disabled: vmBusy || !running || !vm?.canSuspend })}
            {item(tr('stop'), () => onVMAction('stop'), { disabled: vmBusy || !running })}
            {item(tr('restart'), () => onVMAction('restart'), { disabled: vmBusy || !running })}
            {item(tr('copyScreenshot'), () => onVMAction('screenshot'), { disabled: vmBusy || !running })}
            <Menu.Separator className="menu-sep" />
            {item(tr('settingsEllipsis'), onVMSettings, { shortcut: 'Ctrl+,', disabled: !vm || suspended || transitioning })}
            {item(tr('openFolder'), () => onVMAction('openFolder'), { disabled: !vm })}
            <Menu.Separator className="menu-sep" />
            {suspended && item(tr('discardSuspend'), () => onVMAction('discardSuspend'), { danger: true, disabled: vmBusy })}
            {item(tr('forceStop'), () => onVMAction('forceStop'), { danger: true, disabled: !vm || !(running || transitioning) })}
            {item(tr('deleteEllipsis'), onVMDelete, { danger: true, disabled: vmBusy || running || suspended || transitioning })}
          </>
        ))}
        {menu('view', tr('menuView'), (
          <>
            {check(tr('sidebarLabel'), sidebarOpen, onToggleSidebar, 'Ctrl+B')}
            {check(tr('logButton'), logsOpen, onToggleLogs, 'Ctrl+L')}
            <Menu.Separator className="menu-sep" />
            <Menu.Label className="menu-group-label">{tr('appearance')}</Menu.Label>
            <Menu.RadioGroup value={themeMode} onValueChange={(v) => onThemeMode(v as ThemeMode)}>
              {(['light', 'dark', 'system'] as const).map((m) => (
                <Menu.RadioItem
                  key={m}
                  className="menu-item rg-p-menu-item menu-item-check"
                  value={m}
                  disabled={(m === 'light' && !canLight) || (m === 'dark' && !canDark) || (m === 'system' && (!canLight || !canDark))}
                >
                  <Menu.ItemIndicator className="menu-check"><Check size={13} /></Menu.ItemIndicator>
                  <span className="menu-label">{tr(m === 'light' ? 'themeLight' : m === 'dark' ? 'themeDark' : 'themeSystem')}</span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator className="menu-sep" />
            {item(tr('sidebarInstallers'), () => onNavigate(INSTALLERS_ID))}
            {item(tr('sidebarPlugins'), () => onNavigate(PLUGINS_ID))}
            {item(tr('sidebarHost'), () => onNavigate(HOST_ID))}
            {item(tr('sidebarSettings'), () => onNavigate(SETTINGS_ID))}
          </>
        ), true)}
        {menu('help', tr('menuHelp'), (
          <>
            {item(tr('helpProjectPage'), () => onOpenURL(REPO_URL))}
            {item(tr('helpReportIssue'), () => onOpenURL(`${REPO_URL}/issues`))}
            {item(tr('helpCheckUpdate'), () => onNavigate(ABOUT_ID))}
            {item(tr('helpAbout'), () => onNavigate(ABOUT_ID))}
            <Menu.Separator className="menu-sep" />
            <Menu.Label className="menu-group-label">Reims-Go {appVersion}</Menu.Label>
          </>
        ))}
      </nav>
    </div>
  )
}
