import { SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import type { MenuId } from '@/core/types'
import { IconButton, Select } from '@/ui'
import { useIsMobile } from './hooks'
import { arrangeMenu, type MenuGroup } from './menu'
import { CustomizeMenu, MenuHeading, useMenuPrefs, type MenuItem } from './MenuParts'
import { navigate } from './router'
import './subnav.css'

/** Second-level navigation: a column beside the page, or a select on small screens. With `menu` the user can arrange it. */
export function SubNav({ label, groups, current, menu }: { label: string; groups: MenuGroup<MenuItem>[]; current: string; menu?: MenuId }) {
  const mobile = useIsMobile()
  const [customizing, setCustomizing] = useState(false)
  const sections = arrangeMenu(groups, useMenuPrefs(menu))
  const dialog = menu && customizing && <CustomizeMenu menu={menu} title={label} groups={groups} onClose={() => setCustomizing(false)} />
  if (mobile) {
    const items = sections.flatMap((g) => g.items.map((i) => ({ ...i, group: g.label })))
    return (
      <div className="subnav-select no-print">
        <Select
          label={label} hideLabel value={current} searchable={false} onChange={(id) => navigate(items.find((i) => i.id === id)!.href)}
          options={items.map((i) => ({ value: i.id, label: i.label, group: i.group, icon: <i.icon size={17} strokeWidth={1.75} aria-hidden /> }))}
        />
        {menu && <IconButton variant="outline" label="Customize menu" icon={<SlidersHorizontal size={17} />} onClick={() => setCustomizing(true)} />}
        {dialog}
      </div>
    )
  }
  return (
    <nav className="subnav no-print" aria-label={label}>
      {sections.map((g, n) => (
        <div key={g.label ?? n} className="subnav-group">
          {g.label && (menu && !g.pinned ? <MenuHeading menu={menu} label={g.label} closed={g.closed} className="subnav-label" /> : <div className="subnav-label">{g.label}</div>)}
          <ul>
            {/* The page on screen stays in sight in a closed section. */}
            {g.items.filter((i) => !g.closed || i.id === current).map((i) => (
              <li key={i.id}>
                <a href={i.href} aria-current={i.id === current ? 'page' : undefined}><i.icon size={18} strokeWidth={1.75} aria-hidden />{i.label}</a>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {menu && <button type="button" className="subnav-customize" onClick={() => setCustomizing(true)}><SlidersHorizontal size={18} strokeWidth={1.75} aria-hidden />Customize menu</button>}
      {dialog}
    </nav>
  )
}
