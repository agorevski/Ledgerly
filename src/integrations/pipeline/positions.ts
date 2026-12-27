import { addDays } from '@/core/dates'
import type { Activity, Cents, ISODate, LedgerData, SourceRecord } from '@/core/types'
import { Dec, dec, investmentBook, investmentEntries, toCents, type HoldingFact } from '@/engine'
import { push } from './known'
import type { Work } from './work'

/**
 * Shares known only from a stated count. They stand in for activity nobody has imported yet, so they are worked out
 * again whenever the real activity changes: the count a source stated for a day keeps holding.
 */
const POSITION = 'position-'
export const isPosition = (id: string) => id.startsWith(POSITION)
/** Share counts closer than this differ only by rounding. */
export const ROUNDING = new Dec('0.0005')
const ZERO = new Dec(0)

export interface StatedCount extends HoldingFact { /** The import that brought it. */ batchId?: string }
/** Share counts in the import history, oldest first. */
export const statedCounts = (records: SourceRecord[]): StatedCount[] =>
  records.flatMap((r) => {
    const fact = r.applied as HoldingFact | undefined
    return r.kind === 'holding' && r.targetId && fact?.quantity !== undefined && r.outcome !== 'review' && r.outcome !== 'rejected' && r.outcome !== 'removed' ? [{ ...fact, holdingId: r.targetId, batchId: r.batchId }] : []
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

export const newPosition = (id: string, more: Pick<Activity, 'accountId' | 'date' | 'kind' | 'quantity' | 'createdAt'> & Partial<Activity>): Activity =>
  ({ id: POSITION + id, fee: 0, cash: 0, description: 'Shares stated by the source', ...more })

/** Only what can change this holding: its own rows, or its whole account when a merger or spin-off ties holdings together. */
const around = (data: LedgerData, holdingId: string): LedgerData => {
  const holding = data.holdings.find((h) => h.id === holdingId)
  if (!holding) return { ...data, holdings: [], trades: [], activities: [] }
  const mine = data.activities.filter((a) => a.holdingId === holdingId)
  const tied = mine.some((a) => a.kind === 'merger' || a.kind === 'spin-off')
  const ids = tied ? new Set(data.holdings.filter((h) => h.accountId === holding.accountId).map((h) => h.id)) : new Set([holdingId])
  return {
    ...data, holdings: data.holdings.filter((h) => ids.has(h.id)), trades: data.trades.filter((t) => ids.has(t.holdingId)),
    activities: tied ? data.activities.filter((a) => a.holdingId && ids.has(a.holdingId)) : mine,
  }
}
/** Shares at the end of any day, and the first sales of shares that were not there. */
const counted = (data: LedgerData, holdingId: string) => {
  const book = investmentBook(data)
  const rows = book.holdings.get(holdingId)?.rows ?? []
  const on = (date: ISODate) => rows.findLast((r) => r.date <= date)?.held ?? ZERO
  return {
    on,
    /** A count may have been taken before the trades of its day. */
    agrees: (f: { date: ISODate; quantity: string }) => {
      const q = dec(f.quantity)!
      return near(on(f.date), q) || (!q.isZero() && near(on(addDays(f.date, -1)), q) && !rows.some((r) => r.date === f.date && isPosition(r.id)))
    },
    short: book.issues.filter((i) => i.code === 'oversold' && i.holdingId === holdingId).map((i) => i.entryId),
  }
}
const near = (a: Dec, b: Dec) => a.minus(b).abs().lt(ROUNDING)

/** Shares that must have been there before the first entry for the stated count to be right. Undefined when that cannot be worked out exactly. */
export const startingShares = (entries: ReturnType<typeof investmentEntries>, stated: Dec): Dec | undefined => {
  let scale = new Dec(1)
  let moved = ZERO
  for (const e of entries) {
    if (e.kind === 'merger' || e.kind === 'spin-off') return undefined
    if (e.kind === 'split') {
      const ratio = dec(e.activity?.ratio)
      if (!ratio || ratio.lte(0)) return undefined
      scale = scale.times(ratio)
      moved = moved.times(ratio)
    } else if (e.quantity && e.kind !== 'dividend' && e.kind !== 'interest' && e.kind !== 'other' && e.kind !== 'return-of-capital') {
      const out = e.kind === 'sell' || e.kind === 'transfer-out' || e.kind === 'distribution' || e.kind === 'fee'
      moved = out ? moved.minus(e.quantity) : moved.plus(e.quantity)
    }
  }
  const start = stated.minus(moved).div(scale).toDecimalPlaces(12)
  return start.gt(ROUNDING) ? start : undefined
}

/**
 * The cost of stated shares, when the source gives the cost of everything held and all the rest is known. Undefined as
 * soon as anything was sold, because which shares were sold is then a matter of method.
 */
export const costOfPosition = (data: LedgerData, holdingId: string, date: ISODate, total: Cents | undefined): { id: string; cost: Cents } | undefined => {
  if (total === undefined) return undefined
  const own = around(data, holdingId)
  const book = investmentBook(own, date)
  const lots = book.holdings.get(holdingId)?.lots ?? []
  const open = lots.filter((l) => !l.cost)
  if (open.length !== 1 || !isPosition(open[0].activityId) || book.disposals.some((d) => d.holdingId === holdingId)) return undefined
  if (own.activities.some((a) => a.holdingId === holdingId && a.date <= date && (a.kind === 'transfer-out' || a.kind === 'distribution') && a.quantity)) return undefined
  const cost = new Dec(total).minus(lots.reduce((s, l) => s.plus(l.cost ?? 0), ZERO))
  return cost.isNegative() ? undefined : { id: open[0].activityId, cost: toCents(cost) }
}

export interface Settled { accountId: string; holdingId: string; date: ISODate; /** Signed change in stated shares. */ shares: Dec; /** Shares left that no activity explains. */ unexplained: boolean }

/**
 * Keeps every stated count that was right before the change right after it. Real purchases take the place of stated
 * shares; shares sold before they were stated were there earlier; anything still unexplained is added or taken off on
 * the day of the statement. Counts that did not agree before are left alone.
 * `fresh` are counts that arrive with the change. Activity they confirm is never cancelled by an older count.
 */
export const settlePositions = (work: Work, stated: StatedCount[], o: { createId: () => string; now: number; fresh?: HoldingFact[] }): Settled[] => {
  const touched = new Set([...work.touched('activities')].flatMap((t) => [t.before?.holdingId, t.after?.holdingId]))
  const counts = new Map<string, StatedCount[]>()
  for (const s of stated) if (touched.has(s.holdingId)) push(counts, s.holdingId, s)
  const out: Settled[] = []
  for (const id of touched) {
    const holding = work.get('holdings', id)
    if (!id || !holding) continue
    const was = around(work.data, id)
    const past = counted(was, id)
    const anchors = new Map<ISODate, StatedCount>()
    for (const f of counts.get(id) ?? []) if (past.agrees(f)) anchors.set(f.date, f)
    // Stated shares whose statement is not in the history any more, or that the user adjusted, hold as they are.
    const latest = [...anchors.keys()].reduce((m, d) => (d > m ? d : m), '')
    for (const a of was.activities) if (a.holdingId === id && isPosition(a.id) && a.date > latest && work.get('activities', a.id)) anchors.set(a.date, { holdingId: id, date: a.date, quantity: past.on(a.date).toFixed(), ...(a.batchId ? { batchId: a.batchId } : {}) })

    let previous = ''
    for (const f of [...anchors.values()].sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const [from, date, quantity] = [previous, f.date, dec(f.quantity)!]
      previous = date
      const own = around(work.ledger(), id)
      const now = counted(own, id)
      const short = now.short.some((e) => !past.short.includes(e) && own.activities.some((a) => a.id === e && a.date > from && a.date <= date))
      const old = own.activities.filter((a) => a.holdingId === id && isPosition(a.id) && a.date > from && a.date <= date)
      // Shares were added to make the closing count of the day right, so that is what has to hold.
      const holds = (c: typeof now) => (old.length ? near(c.on(date), quantity) : c.agrees(f))
      const rest = { ...own, activities: own.activities.filter((a) => !old.includes(a)) }
      const real = old.length ? counted(rest, id) : now
      // With everything imported, an addition and a removal can cancel out and say nothing any more.
      const needless = old.length > 0 && near(real.on(date), quantity) && !real.short.length
      if (holds(now) && !short && !needless) continue
      const entries = investmentEntries({ ...rest, holdings: [holding], activities: rest.activities.filter((a) => a.holdingId === id), trades: rest.trades.filter((t) => t.holdingId === id) }, date)
      const wanted: Pick<Activity, 'kind' | 'quantity' | 'date'>[] = []
      const like = (): LedgerData => ({ ...rest, activities: [...rest.activities, ...wanted.map((w, i) => newPosition(`new-${i}`, { accountId: holding.accountId, holdingId: id, createdAt: o.now, ...w }))] })
      if (!from && entries.length && (counted(rest, id).short.length || old.some((a) => a.date < date))) {
        const start = startingShares(entries, quantity)
        if (start) wanted.push({ kind: 'transfer-in', quantity: start.toFixed(), date: addDays(entries[0].date, -1) })
      }
      const trial = counted(like(), id)
      const gap = quantity.minus(trial.on(date))
      if (!holds(trial)) {
        const confirmed = gap.isNegative() && o.fresh?.some((x) => x.holdingId === id && x.date >= date && near(trial.on(x.date), dec(x.quantity)!))
        if (!confirmed) wanted.push({ kind: gap.isNegative() ? 'transfer-out' : 'transfer-in', quantity: gap.abs().toFixed(), date })
      }
      const left = [...old]
      const pick = (fits: (a: Activity) => boolean) => { const i = left.findIndex(fits); return i < 0 ? undefined : left.splice(i, 1)[0] }
      for (const w of wanted) {
        const is = pick((a) => a.kind === w.kind && a.date === w.date && dec(a.quantity)?.eq(w.quantity!) === true)
        if (is) continue
        const { costBasis: _c, ...row } = pick((a) => a.kind === w.kind) ?? newPosition(o.createId(), { accountId: holding.accountId, holdingId: id, createdAt: o.now, ...(f.batchId ? { batchId: f.batchId } : {}), ...w })
        work.put('activities', { ...row, ...w })
      }
      for (const a of left) work.remove('activities', a.id)
      const known = f.costBasis ?? (!from && old.length === 1 && old[0].kind === 'transfer-in' ? old[0].costBasis : undefined)
      const cost = costOfPosition(work.ledger(), id, date, known)
      if (cost) work.put('activities', { ...work.get('activities', cost.id)!, costBasis: cost.cost })
      const signed = (list: Pick<Activity, 'kind' | 'quantity' | 'date'>[]) => {
        for (const a of list) out.push({ accountId: holding.accountId, holdingId: id, date: a.date, shares: dec(a.quantity)!.times((a.kind === 'transfer-out' ? -1 : 1) * (list === wanted ? 1 : -1)), unexplained: list === wanted && a.kind === 'transfer-out' })
      }
      signed(old)
      signed(wanted)
    }
  }
  return out
}
