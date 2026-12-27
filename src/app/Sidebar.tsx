import type { ReactNode } from 'react'
import { useLedger } from '@/core/store'
import { Dialog, Tooltip } from '@/ui'
import { AppearancePanel } from './AppearancePanel'
import { useIsMobile } from './hooks'
import { Logo } from './Logo'
import { NAV, PAGES } from './nav'
import { href, useRoute } from './router'
import { useUI } from './ui-store'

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
  return (
    <>
      <a className="brand" href={href('dashboard')} aria-label="Ledgerly, dashboard" onClick={closeDrawer}><Logo /><span className="brand-name">Ledgerly</span></a>
      <nav aria-label="Main" className="nav">
        {NAV.map((g) => (
          <div key={g.label} className="nav-group" role="group" aria-label={g.label}>
            <div className="nav-label" aria-hidden>{g.label}</div>
            {g.items.map((id) => {
              const { title, icon: Glyph } = PAGES[id]
              return (
                <Tooltip key={id} label={title} side="right" describe={false} disabled={!collapsed}>
                  <a href={href(id)} className="nav-item" aria-current={route === id ? 'page' : route === 'import' && id === 'transactions' ? 'true' : undefined} aria-label={title} onClick={closeDrawer}>
                    <Glyph size={18} strokeWidth={1.75} aria-hidden /><span className="truncate">{title}</span>
                  </a>
                </Tooltip>
              )
            })}
          </div>
        ))}
        {extra}
      </nav>
      <Profile />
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
