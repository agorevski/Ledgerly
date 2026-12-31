import { ChevronDown, RotateCcw, type LucideIcon } from 'lucide-react'
import { useLedger } from '@/core/store'
import type { MenuId, MenuPrefs } from '@/core/types'
import { Button, Checkbox, Dialog, ReorderList, Switch, toast } from '@/ui'
import { saveSettings } from './appearance'
import { orderGroups, type MenuGroup } from './menu'
import './menu.css'

export interface MenuItem { id: string; label: string; icon: LucideIcon; href: string }

const saved = (menu: MenuId): MenuPrefs => useLedger.getState().settings.menus?.[menu] ?? { order: [], closed: [], pinned: [] }
const replace = (menu: MenuId, prefs: MenuPrefs) => saveSettings({ menus: { ...useLedger.getState().settings.menus, [menu]: prefs } })
const update = (menu: MenuId, patch: Partial<MenuPrefs>) => replace(menu, { ...saved(menu), ...patch })
const toggled = (list: string[], value: string, on: boolean) => (on ? [...list.filter((x) => x !== value), value] : list.filter((x) => x !== value))
const setClosed = (menu: MenuId, label: string, closed: boolean) => update(menu, { closed: toggled(saved(menu).closed, label, closed) })

export const useMenuPrefs = (menu: MenuId | undefined): MenuPrefs | undefined => useLedger((s) => (menu ? s.settings.menus?.[menu] : undefined))

/** Heading of a menu section that opens and closes it. */
export function MenuHeading({ menu, label, closed, className }: { menu: MenuId; label: string; closed: boolean; className: string }) {
  return (
    <button type="button" className={`${className} menu-heading`} aria-expanded={!closed} onClick={() => setClosed(menu, label, !closed)}>
      {label}<ChevronDown size={14} aria-hidden />
    </button>
  )
}

export function CustomizeMenu({ menu, title, groups, onClose }: { menu: MenuId; title: string; groups: readonly MenuGroup<MenuItem>[]; onClose: () => void }) {
  const prefs = useMenuPrefs(menu) ?? saved(menu)
  const sections = orderGroups(groups, prefs.order).map((g) => ({ ...g, id: g.label }))
  const pages = sections.flatMap((s) => s.items)
  const pinned = prefs.pinned.flatMap((id) => pages.find((p) => p.id === id) ?? [])
  const isDefault = !pinned.length && !prefs.closed.length && sections.every((s, i) => s.label === orderGroups(groups, [])[i].label)
  const reset = () => {
    replace(menu, { order: [], closed: [], pinned: [] })
    toast({ id: `menu-reset-${menu}`, message: `${title[0].toUpperCase()}${title.slice(1)} menu reset to default`, action: { label: 'Undo', onClick: () => replace(menu, prefs) } })
  }
  return (
    <Dialog
      open onClose={onClose} title={`Customize ${title} menu`} placement="right" size="sm"
      description="Drag to reorder, or focus a handle and use the arrow keys."
      footer={<><Button variant="ghost" icon={<RotateCcw size={16} aria-hidden />} disabled={isDefault} onClick={reset}>Reset to default</Button><span className="grow" /><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      <section className="menu-part">
        <h3>Sections</h3>
        <p className="hint">Switch a section off to collapse it. You can also click its heading in the menu.</p>
        <ReorderList items={sections} nameOf={(s) => s.label} onChange={(next) => update(menu, { order: next.map((s) => s.label) })}>
          {(s) => <Switch hideLabel label={`Expand ${s.label}`} checked={!prefs.closed.includes(s.label)} onChange={(open) => setClosed(menu, s.label, !open)} />}
        </ReorderList>
      </section>
      <section className="menu-part">
        <h3>Pinned pages</h3>
        <p className="hint">Pinned pages stay at the top of the menu.</p>
        {pinned.length > 1 && <ReorderList items={pinned} nameOf={(p) => p.label} onChange={(next) => update(menu, { pinned: next.map((p) => p.id) })} />}
        {sections.map((s) => (
          <fieldset key={s.id} className="menu-pins">
            <legend className="hint">{s.label}</legend>
            {s.items.map((p) => <Checkbox key={p.id} label={p.label} checked={prefs.pinned.includes(p.id)} onChange={(on) => update(menu, { pinned: toggled(saved(menu).pinned, p.id, on) })} />)}
          </fieldset>
        ))}
      </section>
    </Dialog>
  )
}
