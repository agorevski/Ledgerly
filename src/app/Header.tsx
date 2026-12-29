import { Bell, BellOff, Eye, EyeOff, Menu as MenuIcon, Moon, PanelLeft, Plus, Search, Sun, X } from 'lucide-react'
import { useMemo } from 'react'
import { snapshot, useLedger } from '@/core/store'
import { Button, EmptyState, Icon, IconButton, Masked, PopoverTrigger } from '@/ui'
import { saveSettings, useResolvedTheme } from './appearance'
import { AppearancePanel } from './AppearancePanel'
import { useIsMobile, useToday } from './hooks'
import { getNotifications } from './integrations'
import { PAGES } from './nav'
import { useRoute } from './router'
import { keys } from './shortcuts'
import { openPalette, openTransaction, useUI } from './ui-store'

const setSlot = (el: HTMLElement | null) => useUI.setState({ headerSlot: el })

export function Header() {
  const mobile = useIsMobile()
  const { route } = useRoute()
  const title = useUI((s) => s.title) ?? PAGES[route].title
  const privacy = useLedger((s) => s.settings.privacy)
  const sidebarCollapsed = useLedger((s) => s.settings.sidebarCollapsed)
  const theme = useResolvedTheme()
  return (
    <header className="app-header">
      {mobile
        ? <IconButton label="Open menu" icon={<MenuIcon size={20} strokeWidth={1.75} />} onClick={() => useUI.setState({ drawer: true })} />
        : (
          <IconButton
            label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} icon={<PanelLeft size={19} strokeWidth={1.6} />}
            onClick={() => saveSettings({ sidebarCollapsed: !sidebarCollapsed })}
          />
        )}
      <h1 className="app-title truncate">{title}</h1>
      <button type="button" className="search-btn" aria-label="Search" aria-keyshortcuts="Control+K Meta+K" onClick={openPalette}>
        <Search size={17} strokeWidth={1.75} aria-hidden /><span className="grow">Search</span><kbd>{keys('K')}</kbd>
      </button>
      <div className="header-slot" ref={setSlot} />
      <IconButton
        label={privacy ? 'Show amounts' : 'Hide amounts'} icon={privacy ? <EyeOff size={19} strokeWidth={1.75} /> : <Eye size={19} strokeWidth={1.75} />}
        onClick={() => saveSettings({ privacy: !privacy })}
      />
      {!mobile && (
        <PopoverTrigger label="Appearance" align="end" width={280} trigger={<IconButton label="Appearance" icon={theme === 'dark' ? <Moon size={18} strokeWidth={1.75} /> : <Sun size={19} strokeWidth={1.75} />} />}>
          <AppearancePanel />
        </PopoverTrigger>
      )}
      <Notifications />
      <Button variant="primary" className="add-btn" icon={<Plus size={18} aria-hidden />} aria-label="Add transaction" aria-keyshortcuts="N" onClick={() => openTransaction()}>Add transaction</Button>
    </header>
  )
}

function Notifications() {
  const state = useLedger()
  const today = useToday()
  const { accounts, categories, transactions, recurring, budgets, goals, holdings, trades, activities, reminders, settings } = state
  const items = useMemo(
    () => getNotifications(snapshot(), today).filter((n) => !settings.dismissed.includes(n.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accounts, categories, transactions, recurring, budgets, goals, holdings, trades, activities, reminders, settings, today],
  )
  const dismiss = (ids: string[]) => saveSettings({ dismissed: [...settings.dismissed, ...ids].slice(-500) })
  return (
    <PopoverTrigger
      label="Notifications" align="end" width={380} className="notifications"
      trigger={<IconButton label={items.length ? `Notifications, ${items.length} new` : 'Notifications'} icon={<><Bell size={19} strokeWidth={1.75} />{items.length > 0 && <i className="dot" />}</>} />}
    >
      {(close) => items.length ? (
        <>
          <div className="notifications-head"><h2>Notifications</h2><Button size="sm" variant="ghost" onClick={() => dismiss(items.map((n) => n.id))}>Clear all</Button></div>
          <ul>
            {items.map((n) => {
              const body = (
                <>
                  <span className={`tile tile-md tone-${n.tone}`}><Icon name={n.icon} size={17} /></span>
                  <span className="grow"><b><Masked>{n.title}</Masked></b>{n.body && <span className="hint"><Masked>{n.body}</Masked></span>}</span>
                </>
              )
              return (
                <li key={n.id}>
                  {n.href ? <a href={n.href} onClick={close}>{body}</a> : <div>{body}</div>}
                  <button type="button" className="icon-btn icon-btn-sm" aria-label={`Dismiss ${n.title}`} onClick={() => dismiss([n.id])}><X size={15} /></button>
                </li>
              )
            })}
          </ul>
        </>
      ) : <EmptyState compact icon={<BellOff size={20} />} title="You’re all caught up">Bills, budgets and reminders that need attention show up here.</EmptyState>}
    </PopoverTrigger>
  )
}
