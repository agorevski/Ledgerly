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

const WINDOW = 5
const SURE = 4

/**
 * Finds the two sides of transfers between owned accounts. Certain only when each side is the other's single best fit
 * and the wording or the source supports it. An equal amount alone is a coincidence until the user says otherwise.
 */
export const pairSides = (sides: Side[]): Pair[] => {
  const ins = new Map<string, Side[]>()
  for (const s of sides) if (s.amount > 0) push(ins, s.amount + '|' + s.date, s)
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
  const options = new Map<string, Side[]>()
  const reverse = new Map<string, Side[]>()
  const outs = sides.filter((s) => s.amount < 0)
  for (const out of outs) for (const day of around(out.date)) for (const into of ins.get(-out.amount + '|' + day) ?? []) if (fits(out, into)) {
    push(options, out.id, into)
    push(reverse, into.id, out)
  }
  const used = new Set<string>()
  const best = (s: Side, list: Side[]) => {
    const open = list.filter((x) => !used.has(x.id))
    const near = Math.min(...open.map((x) => gapOf(s, x)))
    return { open, near: open.filter((x) => gapOf(s, x) === near), gap: near }
  }
  /** Several equal transfers between the same two accounts on the same days are interchangeable. */
  const alike = (list: Side[]) => list.every((x) => x.accountId === list[0].accountId && x.date === list[0].date)
  const pairs: Pair[] = []
  for (const sure of [true, false]) {
    for (const out of outs) {
      if (used.has(out.id) || !options.has(out.id)) continue
      const mine = best(out, options.get(out.id)!)
      if (!mine.near.length) continue
      const into = mine.near[0]
      const theirs = best(into, reverse.get(into.id)!)
      if (!theirs.near.includes(out)) continue
      const supported = out.hint || into.hint || out.named === into.accountId || into.named === out.accountId
      const clear = alike(mine.near) && alike(theirs.near) && mine.near.length === theirs.near.length
      const certain = clear && supported && mine.gap <= SURE && out.free && into.free
      if (certain !== sure) continue
      used.add(out.id)
      used.add(into.id)
      pairs.push({ out, into, state: certain ? 'certain' : 'possible', others: Math.max(mine.open.length, theirs.open.length) - 1 })
    }
  }
  return pairs
}
