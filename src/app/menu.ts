import type { MenuPrefs } from '@/core/types'

export interface MenuGroup<T> { label?: string; items: T[] }
/** `pinned` marks the group of pinned pages, which cannot be closed or moved. */
export interface MenuSection<T> extends MenuGroup<T> { closed: boolean; pinned?: true }

const NONE: MenuPrefs = { order: [], closed: [], pinned: [] }

/** The named groups in the saved order. One the saved order lacks keeps its place after the group that precedes it by default. */
export const orderGroups = <T>(groups: readonly MenuGroup<T>[], order: readonly string[]): (MenuGroup<T> & { label: string })[] => {
  const named = groups.filter((g): g is MenuGroup<T> & { label: string } => !!g.label)
  const out = order.flatMap((label) => named.find((g) => g.label === label) ?? [])
  named.forEach((g, i) => {
    if (!out.includes(g)) out.splice(i ? out.indexOf(named[i - 1]) + 1 : 0, 0, g)
  })
  return out
}

/** The menu as the user arranged it: groups without a name, pinned pages, then the other groups without what is pinned. */
export const arrangeMenu = <T extends { id: string }>(groups: readonly MenuGroup<T>[], prefs: MenuPrefs = NONE): MenuSection<T>[] => {
  const all = groups.flatMap((g) => g.items)
  const pinned = prefs.pinned.flatMap((id) => all.find((i) => i.id === id) ?? [])
  const rest = (g: MenuGroup<T>) => ({ ...g, items: g.items.filter((i) => !pinned.includes(i)), closed: !!g.label && prefs.closed.includes(g.label) })
  return [
    ...groups.filter((g) => !g.label).map(rest),
    { label: 'Pinned', items: pinned, closed: false, pinned: true as const },
    ...orderGroups(groups, prefs.order).map(rest),
  ].filter((g) => g.items.length)
}
