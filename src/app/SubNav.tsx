import type { LucideIcon } from 'lucide-react'
import { useIsMobile } from './hooks'
import { navigate } from './router'
import { Select } from '@/ui'
import './subnav.css'

export interface SubNavItem { id: string; label: string; icon: LucideIcon; href: string }

/** Second-level navigation: a column beside the page, or a select on small screens. */
export function SubNav({ label, groups, current }: { label: string; groups: { label?: string; items: SubNavItem[] }[]; current: string }) {
  const mobile = useIsMobile()
  if (mobile) {
    const items = groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label })))
    return (
      <div className="subnav-select no-print">
        <Select
          label={label} hideLabel value={current} searchable={false} onChange={(id) => navigate(items.find((i) => i.id === id)!.href)}
          options={items.map((i) => ({ value: i.id, label: i.label, group: i.group, icon: <i.icon size={17} strokeWidth={1.75} aria-hidden /> }))}
        />
      </div>
    )
  }
  return (
    <nav className="subnav no-print" aria-label={label}>
      {groups.map((g, n) => (
        <div key={g.label ?? n} className="subnav-group">
          {g.label && <div className="subnav-label">{g.label}</div>}
          <ul>
            {g.items.map((i) => (
              <li key={i.id}>
                <a href={i.href} aria-current={i.id === current ? 'page' : undefined}><i.icon size={18} strokeWidth={1.75} aria-hidden />{i.label}</a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}
