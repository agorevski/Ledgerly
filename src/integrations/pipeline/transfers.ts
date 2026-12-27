import { addDays, diffDays } from '@/core/dates'
import type { Cents, ISODate } from '@/core/types'
import { push } from './known'

/** One side of a possible transfer. */
export interface Side {
  id: string
  accountId: string
  date: ISODate
  /** Signed cents. */
  amount: Cents
  /** The wording says that money moved between accounts, or that a card or loan was paid. */
  hint: boolean
  /** Account the source names on the other side. */
  named?: string
  /** False for rows the user has changed or reconciled: those are only ever proposed. */
  free: boolean
  incoming: boolean
}
export interface Pair { out: Side; into: Side; state: 'certain' | 'possible'; others: number }

export const WINDOW = 5
const SURE = 4

/**
 * Finds the two sides of transfers between owned accounts. Certain only when each side is the other's single best fit
 * and the wording or the source supports it. An equal amount alone is a coincidence until the user says otherwise.
 */
export const pairSides = (sides: Side[]): Pair[] => {
  /** Sides that differ in nothing but their id. Files can hold thousands of these, so each kind is compared once. */
  interface Kind { side: Side; at: number[]; next: number; left: number }
  const kinds = new Map<string, Kind>()
  const kindOf = sides.map((s, i) => {
    const key = JSON.stringify([s.accountId, s.date, s.amount, s.hint, s.named, s.free, s.incoming])
    let k = kinds.get(key)
    if (!k) kinds.set(key, (k = { side: s, at: [], next: 0, left: 0 }))
    k.at.push(i)
    k.left++
    return k
  })
  const ins = new Map<string, Kind[]>()
  for (const k of kinds.values()) if (k.side.amount > 0) push(ins, k.side.amount + '|' + k.side.date, k)
  const windows = new Map<ISODate, ISODate[]>()
  const around = (d: ISODate) => {
    let list = windows.get(d)
    if (!list) windows.set(d, (list = Array.from({ length: 2 * WINDOW + 1 }, (_, i) => addDays(d, i - WINDOW))))
    return list
  }
  const gapOf = (a: Side, b: Side) => Math.abs(diffDays(a.date, b.date))
  const fits = (out: Side, into: Side) => out.accountId !== into.accountId && (out.incoming || into.incoming) && gapOf(out, into) <= WINDOW
    && (!out.named || out.named === into.accountId) && (!into.named || into.named === out.accountId)
    && (out.hint || into.hint || !!out.named || !!into.named || gapOf(out, into) <= 1)
  const options = new Map<Kind, Kind[]>()
  const reverse = new Map<Kind, Kind[]>()
  const add = (map: Map<Kind, Kind[]>, a: Kind, b: Kind) => { const list = map.get(a); if (list) list.push(b); else map.set(a, [b]) }
  for (const out of kinds.values()) if (out.side.amount < 0) for (const day of around(out.side.date)) for (const into of ins.get(-out.side.amount + '|' + day) ?? []) if (fits(out.side, into.side)) {
    add(options, out, into)
    add(reverse, into, out)
  }
  const count = (list: Kind[]) => list.reduce((n, k) => n + k.left, 0)
  const best = (s: Side, list: Kind[]) => {
    const open = list.filter((k) => k.left)
    const gap = open.reduce((m, k) => Math.min(m, gapOf(s, k.side)), Infinity)
    return { open, near: open.filter((k) => gapOf(s, k.side) === gap), gap }
  }
  /** Several equal transfers between the same two accounts on the same days are interchangeable. */
  const alike = (list: Kind[]) => list.every((k) => k.side.accountId === list[0].side.accountId && k.side.date === list[0].side.date)
  const used = new Set<number>()
  const pairs: Pair[] = []
  for (const sure of [true, false]) {
    /** Kinds without a pair, and how many pairs there were then. The answer stays the same until another pair is made. */
    const without = new Map<Kind, number>()
    for (const [i, out] of sides.entries()) {
      const kind = kindOf[i]
      const list = options.get(kind)
      if (out.amount >= 0 || !list || used.has(i) || without.get(kind) === pairs.length) continue
      without.set(kind, pairs.length)
      const mine = best(out, list)
      if (!mine.near.length) continue
      // The earlier day first, then the order in which the rows came.
      const to = mine.near.reduce((a, b) => (b.side.date < a.side.date || (b.side.date === a.side.date && b.at[b.next] < a.at[a.next]) ? b : a))
      const into = sides[to.at[to.next]]
      const theirs = best(into, reverse.get(to)!)
      if (!theirs.near.includes(kind)) continue
      const supported = out.hint || into.hint || out.named === into.accountId || into.named === out.accountId
      const clear = alike(mine.near) && alike(theirs.near) && count(mine.near) === count(theirs.near)
      const certain = clear && supported && mine.gap <= SURE && out.free && into.free
      if (certain !== sure) continue
      pairs.push({ out, into, state: certain ? 'certain' : 'possible', others: Math.max(count(mine.open), count(theirs.open)) - 1 })
      used.add(i)
      kind.left--
      to.next++
      to.left--
    }
  }
  return pairs
}
