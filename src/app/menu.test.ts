import { expect, test } from 'vitest'
import { arrangeMenu, orderGroups } from './menu'

const groups = [
  { items: [{ id: 'home' }] },
  { label: 'A', items: [{ id: 'a1' }, { id: 'a2' }] },
  { label: 'B', items: [{ id: 'b1' }] },
  { label: 'C', items: [{ id: 'c1' }] },
]
const shown = (prefs?: Parameters<typeof arrangeMenu>[1]) => arrangeMenu(groups, prefs).map((g) => `${g.label ?? '-'}${g.closed ? ' closed' : ''}: ${g.items.map((i) => i.id).join(' ')}`)

test('a menu nobody arranged keeps its default order, with everything open', () => {
  expect(shown()).toEqual(['-: home', 'A: a1 a2', 'B: b1', 'C: c1'])
})

test('groups move and close, and pinned pages leave their group for the top in the order they were pinned', () => {
  expect(shown({ order: ['C', 'B', 'A'], closed: ['A'], pinned: ['b1', 'a2'] })).toEqual(['-: home', 'Pinned: b1 a2', 'C: c1', 'A closed: a1'])
})

test('saved names that no longer exist are ignored, and a new group appears after its default neighbour', () => {
  expect(shown({ order: ['C', 'gone', 'A'], closed: ['gone'], pinned: ['gone'] })).toEqual(['-: home', 'C: c1', 'A: a1 a2', 'B: b1'])
  expect(orderGroups(groups, ['C', 'B']).map((g) => g.label)).toEqual(['A', 'C', 'B'])
})
