import { SlidersHorizontal } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useLedger } from '@/core/store'
import { Dialog, Tooltip } from '@/ui'
import { AppearancePanel } from './AppearancePanel'
import { useIsMobile } from './hooks'
import { Logo } from './Logo'
import { arrangeMenu } from './menu'
import { CustomizeMenu, MenuHeading, useMenuPrefs } from './MenuParts'
import { NAV, PAGES } from './nav'
import { href, useRoute } from './router'
import { useUI } from './ui-store'

const GROUPS = NAV.map((g) => ({ label: g.label, items: g.items.map((id) => ({ id, label: PAGES[id].title, icon: PAGES[id].icon, href: href(id) })) }))

const closeDrawer = () => useUI.setState({ drawer: false })

export function Sidebar() {
  const mobile = useIsMobile()
  const drawer = useUI((s) => s.drawer)
  const collapsed = useLedger((s) => s.settings.sidebarCollapsed)
  if (mobile) {
    return (
      <Dialog bare open={drawer} onClose={closeDrawer} title="Navigation" placement="left" className="drawer">
        <SidebarContent extra={<div className="drawer-appearance"><AppearancePanel /></div>} />
      </Dialog>
    )
  }
  return <aside className={`sidebar ${collapsed ? 'is-collapsed' : ''}`}><SidebarContent collapsed={collapsed} /></aside>
}

function SidebarContent({ collapsed = false, extra }: { collapsed?: boolean; extra?: ReactNode }) {
  const { route } = useRoute()
  const [customizing, setCustomizing] = useState(false)
  const current = route === 'import' ? 'transactions' : route
  const sections = arrangeMenu(GROUPS, useMenuPrefs('main'))
  return (
    <>
      <a className="brand" href={href('dashboard')} aria-label="Ledgerly, dashboard" onClick={closeDrawer}><Logo /><span className="brand-name">Ledgerly</span></a>
      <nav aria-label="Main" className="nav">
        {sections.map((g) => (
          <div key={g.label} className="nav-group" role="group" aria-label={g.label}>
            {g.pinned ? <div className="nav-label" aria-hidden>{g.label}</div> : <MenuHeading menu="main" label={g.label!} closed={g.closed} className="nav-label" />}
            {/* The icon rail has no headings to open a section with, so it shows every page. The page on screen always stays in sight. */}
            {g.items.filter((i) => collapsed || !g.closed || i.id === current).map(({ id, label, icon: Glyph, href: to }) => (
              <Tooltip key={id} label={label} side="right" describe={false} disabled={!collapsed}>
                <a href={to} className="nav-item" aria-current={route === id ? 'page' : id === current ? 'true' : undefined} aria-label={label} onClick={closeDrawer}>
                  <Glyph size={18} strokeWidth={1.75} aria-hidden /><span className="truncate">{label}</span>
                </a>
              </Tooltip>
            ))}
          </div>
        ))}
        <Tooltip label="Customize menu" side="right" describe={false} disabled={!collapsed}>
          <button type="button" className="nav-item nav-customize" aria-label="Customize menu" onClick={() => setCustomizing(true)}>
            <SlidersHorizontal size={18} strokeWidth={1.75} aria-hidden /><span className="truncate">Customize menu</span>
          </button>
        </Tooltip>
        {extra}
      </nav>
      <Profile />
      {customizing && <CustomizeMenu menu="main" title="main" groups={GROUPS} onClose={() => setCustomizing(false)} />}
    </>
  )
}

function Profile() {
  const name = useLedger((s) => s.settings.name) || 'My ledger'
  const sample = useLedger((s) => s.settings.isSample)
  const error = useLedger((s) => s.saveError)
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0].toUpperCase()).join('')
  const status = error ? 'Not saved' : sample ? 'Sample data' : 'Saved on this device'
  return (
    <a className="profile" href={href('settings')} title={error ? `Your last change was not saved: ${error}` : undefined} aria-label={`${name}. ${status}. Open settings`} onClick={closeDrawer}>
      <span className="profile-avatar" aria-hidden>{initials}</span>
      <span className="profile-text">
        <span className="truncate profile-name">{name}</span>
        <span className={`profile-status ${error ? 'is-error' : ''}`}><i />{status}</span>
      </span>
    </a>
  )
}
