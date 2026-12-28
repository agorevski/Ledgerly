import { addDays } from '@/core/dates'
import type { Change } from '@/core/store'
import type { Activity, Cents, ISODate, LedgerData, SourceRecord } from '@/core/types'
import { Dec, dec, investmentBook, investmentEntries, isPosition, POSITION, toCents, type HoldingFact } from '@/engine'
import { push } from './known'
import { Work } from './work'

/**
 * Shares known only from a stated count. They stand in for activity nobody has imported yet, so they are worked out
 * again whenever the real activity changes: the count a source stated for a day keeps holding.
 */
export { isPosition }
/** Share counts closer than this differ only by rounding. */
export const ROUNDING = new Dec('0.0005')
const ZERO = new Dec(0)

export interface StatedCount extends HoldingFact {
  /** The import that brought it. */
  batchId?: string
  /** The import had all activity from this day on, so shares it does not explain were there before. */
  since?: ISODate
}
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
const runSteps = <T>(steps: Generator<void, T>): T => { let s = steps.next(); while (!s.done) s = steps.next(); return s.value }
const near = (a: Dec, b: Dec) => a.minus(b).abs().lt(ROUNDING)

type Entries = ReturnType<typeof investmentEntries>
/**
 * How many shares must have been there before these entries for a count stated on a later day to be right. Can be
 * negative. The answer is undefined where that cannot be worked out exactly. The entries are added up only once.
 */
const neededBefore = (entries: Entries): ((date: ISODate, stated: Dec) => Dec | undefined) => {
  const steps: { date: ISODate; scale: Dec; moved: Dec }[] = []
  let scale = new Dec(1)
  let moved = ZERO
  let unclear: ISODate | undefined
  for (const e of entries) {
    const ratio = e.kind === 'split' ? dec(e.activity?.ratio) : undefined
    if (e.kind === 'merger' || e.kind === 'spin-off' || (e.kind === 'split' && !ratio?.gt(0))) { unclear = e.date; break }
    if (ratio) {
      scale = scale.times(ratio)
      moved = moved.times(ratio)
    } else if (e.quantity && e.kind !== 'dividend' && e.kind !== 'interest' && e.kind !== 'other' && e.kind !== 'return-of-capital') {
      const out = e.kind === 'sell' || e.kind === 'transfer-out' || e.kind === 'distribution' || e.kind === 'fee'
      moved = out ? moved.minus(e.quantity) : moved.plus(e.quantity)
    }
    steps.push({ date: e.date, scale, moved })
  }
  return (date, stated) => {
    if (unclear && unclear <= date) return undefined
    const at = steps.findLast((s) => s.date <= date)
    return (at ? stated.minus(at.moved).div(at.scale) : stated).toDecimalPlaces(12)
  }
}
export const startingShares = (entries: Entries, stated: Dec): Dec | undefined => {
  const start = neededBefore(entries)('9999', stated)
  return start?.gt(ROUNDING) ? start : undefined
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

export const HELD_BEFORE = 'Shares held before the imported activity begins'

/** What one source holds in an account, together with the day from which it has all of the activity. */
export interface FullRead { accountId: string; since: ISODate; /** The day of the holdings. */ date: ISODate; facts: HoldingFact[] }
/**
 * A full list of holdings also says what is not held any more. Imported activity of such a holding has to add up to zero,
 * so shares that were sold but never seen to arrive were there before the activity begins.
 */
export const withClosed = (data: LedgerData, read: FullRead): HoldingFact[] => {
  const listed = new Set(read.facts.map((f) => f.holdingId))
  const own = new Set(data.holdings.filter((h) => h.accountId === read.accountId && !listed.has(h.id)).map((h) => h.id))
  const traded = new Set(data.activities.flatMap((a) => (a.holdingId && a.batchId && !isPosition(a.id) && a.date <= read.date && own.has(a.holdingId) ? [a.holdingId] : [])))
  return [...read.facts, ...[...traded].map((holdingId) => ({ holdingId, date: read.date, quantity: '0' }))]
}

export interface Settled {
  accountId: string
  holdingId: string
  date: ISODate
  /** Signed change in stated shares. */
  shares: Dec
  /** Shares left that no activity explains. */
  unexplained: boolean
  /** Shares nobody had counted before. */
  added?: boolean
  /** Rests on more than counts that were right before: a complete read, or a count that something else had upset. */
  guess?: boolean
}
interface SettleOptions {
  createId: () => string
  now: number
  /** Counts that arrive with the change. Activity they confirm is never cancelled by an older count. */
  fresh?: HoldingFact[]
  /** Holdings of which this change has all activity from a day on. */
  since?: ReadonlyMap<string, ISODate>
  /** Stated shares the user changed. They count as entered by hand and stay as they are, except in `plain` holdings. */
  edited?: ReadonlySet<string>
  /** Holdings whose stated shares the user deleted. They stay away. Not given when nobody looked. */
  deleted?: ReadonlySet<string>
  /** The only holdings to look at, and those where only counts that were right before may be used. */
  only?: ReadonlySet<string>
  plain?: ReadonlySet<string>
  /** Holdings that are right already. */
  done?: ReadonlySet<string | undefined>
  /** Counts that have to hold for a holding, whatever held before. */
  anchors?: ReadonlyMap<string, StatedCount[]>
  /** The import that new rows belong to. */
  batchId?: string
}

/**
 * Keeps every stated count that was right before the change right after it. Real purchases take the place of stated
 * shares; shares sold before they were stated were there earlier; anything still unexplained is added or taken off on
 * the day of the statement. Counts that did not agree before are left alone.
 * Where a source has all activity since a day, unexplained shares were there before that day. One number of starting
 * shares that explains every count then comes before anything else.
 */
export function* settleSteps(work: Work, stated: StatedCount[], o: SettleOptions): Generator<void, Settled[]> {
  /** Holdings with stated shares beside other entries, which may be the same shares. */
  const guessed = new Set(work.data.activities.flatMap((a) => (isPosition(a.id) && a.holdingId ? [a.holdingId] : [])))
  const mixed = new Map<string, ISODate>()
  if (guessed.size) for (const e of [...work.data.trades, ...work.data.activities.filter((a) => !isPosition(a.id))]) if (guessed.has(e.holdingId ?? '') && e.date < (mixed.get(e.holdingId!) ?? '9999')) mixed.set(e.holdingId!, e.date)
  const statedNow = new Map((o.fresh ?? []).map((f) => [f.holdingId, f]))
  const whole = [...statedNow.keys()].some((id) => mixed.has(id)) ? investmentBook(work.data) : undefined
  const doubled = (f: HoldingFact) => !near(whole!.holdings.get(f.holdingId)?.rows.findLast((r) => r.date <= f.date)?.held ?? ZERO, dec(f.quantity)!)
  const touched = new Set([
    ...[...work.touched('activities'), ...work.touched('trades')].flatMap((t) => [t.before?.holdingId, t.after?.holdingId]), ...(o.since?.keys() ?? []), ...(o.anchors?.keys() ?? []),
    ...[...statedNow.values()].flatMap((f) => (mixed.has(f.holdingId) && !o.plain?.has(f.holdingId) && doubled(f) ? [f.holdingId] : [])),
  ])
  const counts = new Map<string, StatedCount[]>()
  for (const s of stated) if (touched.has(s.holdingId)) push(counts, s.holdingId, s)
  // Where the past is not corrected, today's count has to hold when older entries arrive, so the user's shares give way to them too.
  const replaceable = (a: Pick<Activity, 'id' | 'holdingId'>) => isPosition(a.id) && (!o.edited?.has(a.id) || !!o.plain?.has(a.holdingId ?? ''))
  const out: Settled[] = []
  for (const id of touched) {
    const holding = work.get('holdings', id)
    if (!id || !holding || o.done?.has(id) || (o.only && !o.only.has(id))) continue
    yield
    const was = around(work.data, id)
    const past = counted(was, id)
    const mine = counts.get(id) ?? []
    const anchors = new Map<ISODate, StatedCount>()
    const placedFor = new Set(was.activities.flatMap((a) => (a.holdingId === id && replaceable(a) && (mixed.get(id) ?? '9999') <= a.date ? [`${a.date}|${a.batchId}`] : [])))
    // The count was right when shares were added for it, so only another entry can have changed that: one typed since, or one that
    // an earlier version added on top.
    for (const f of o.anchors?.get(id) ?? mine) if (o.anchors?.has(id) || past.agrees(f)) anchors.set(f.date, f)
    let guess = !!o.since?.has(id)
    if (!o.anchors?.has(id) && !o.plain?.has(id)) for (const f of mine) if (!anchors.has(f.date) && placedFor.has(`${f.date}|${f.batchId}`)) { anchors.set(f.date, f); guess = true }
    // Stated shares whose statement is not in the history any more, or that the user adjusted, hold as they are.
    const latest = [...anchors.keys()].reduce((m, d) => (d > m ? d : m), '')
    const own = was.activities.filter((a) => a.holdingId === id && replaceable(a) && work.get('activities', a.id))
    const fresh = o.since?.has(id) ? o.fresh?.filter((f) => f.holdingId === id) ?? [] : []
    const unmoved = (a: Activity) => { const b = work.get('activities', a.id)!; return a.date === b.date && a.quantity === b.quantity }
    for (const a of own) if (a.date > latest && !fresh.length && !o.anchors?.has(id) && unmoved(a)) anchors.set(a.date, { holdingId: id, date: a.date, quantity: past.on(a.date).toFixed(), ...(a.batchId ? { batchId: a.batchId } : {}) })

    const since = [o.since?.get(id), ...mine.map((f) => f.since)].reduce((m, d) => (d && (!m || d < m) ? d : m), undefined)
    // With everything known, the source's own count of today decides. A missing row the user deleted stays away.
    const first = own.length > 0 || (o.deleted ? !o.deleted.has(id) : !mine.some((f) => fresh.every((x) => x.date > f.date)))
    if (since && (!anchors.size ? first : true)) for (const f of fresh) if (!anchors.size || own.length) anchors.set(f.date, { ...f, ...(o.batchId ? { batchId: o.batchId } : {}) })

    const entriesOf = (d: LedgerData, through?: ISODate) => investmentEntries({ ...d, holdings: [holding], activities: d.activities.filter((a) => a.holdingId === id), trades: d.trades.filter((t) => t.holdingId === id) }, through)
    /** Puts the wanted shares in place of the old ones, keeping rows that already say the same. */
    const replace = (old: Activity[], wanted: Pick<Activity, 'kind' | 'quantity' | 'date' | 'description'>[], f: StatedCount) => {
      const left = [...old]
      const pick = (fits: (a: Activity) => boolean) => { const i = left.findIndex(fits); return i < 0 ? undefined : left.splice(i, 1)[0] }
      for (const w of wanted) {
        const is = pick((a) => a.kind === w.kind && a.date === w.date && dec(a.quantity)?.eq(w.quantity!) === true)
        if (is) continue
        const from = pick((a) => a.kind === w.kind)
        const { costBasis, ...row } = from ?? newPosition(o.createId(), { accountId: holding.accountId, holdingId: id, createdAt: o.now, ...(f.batchId ? { batchId: f.batchId } : {}), ...w })
        // The same shares on another day still cost the same.
        work.put('activities', { ...row, ...w, ...(costBasis !== undefined && dec(from?.quantity)?.eq(w.quantity!) ? { costBasis } : {}) })
      }
      for (const a of left) work.remove('activities', a.id)
      const signed = (list: Pick<Activity, 'kind' | 'quantity' | 'date'>[]) => {
        for (const a of list) out.push({
          accountId: holding.accountId, holdingId: id, date: a.date, shares: dec(a.quantity)!.times((a.kind === 'transfer-out' ? -1 : 1) * (list === wanted ? 1 : -1)),
          unexplained: list === wanted && a.kind === 'transfer-out', ...(list === wanted && !own.length ? { added: true } : {}), ...(guess ? { guess: true } : {}),
        })
      }
      signed(old)
      signed(wanted)
    }
    const costOf = (f: StatedCount, known: Cents | undefined) => {
      const cost = costOfPosition(work.ledger(), id, f.date, known)
      if (cost) work.put('activities', { ...work.get('activities', cost.id)!, costBasis: cost.cost })
    }
    const held = (rest: LedgerData, wanted: Pick<Activity, 'kind' | 'quantity' | 'date'>[]): LedgerData =>
      ({ ...rest, activities: [...rest.activities, ...wanted.map((w, i) => newPosition(`new-${i}`, { accountId: holding.accountId, holdingId: id, createdAt: o.now, ...w }))] })

    /** One number of shares from before the activity begins that makes every count right. */
    const explained = (): boolean => {
      const list = [...anchors.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
      const all = around(work.ledger(), id)
      const old = all.activities.filter((a) => a.holdingId === id && replaceable(a))
      const rest = { ...all, activities: all.activities.filter((a) => !old.includes(a)) }
      const real = counted(rest, id)
      const entries = entriesOf(rest)
      const day = addDays(since!, -1)
      const days = entries.length && entries[0].date <= day ? [day, addDays(entries[0].date, -1)] : [day]
      for (const date of days) {
        const needed = neededBefore(entries.filter((e) => e.date > date))
        const there = real.on(date)
        // Many counts ask for the same start, and one of them is enough to try it.
        const tried = new Set<string>()
        for (const f of list) {
          const start = needed(f.date, dec(f.quantity)!)?.minus(there)
          if (!start || start.lt(ROUNDING.neg()) || tried.has(start.toFixed(6)) || tried.size > 8) continue
          tried.add(start.toFixed(6))
          const wanted = start.gt(ROUNDING) ? [{ kind: 'transfer-in' as const, quantity: start.toFixed(), date, description: HELD_BEFORE }] : []
          const trial = counted(held(rest, wanted), id)
          if (trial.short.some((e) => !past.short.includes(e)) || !list.every((x) => (x.date > date ? trial.agrees(x) : near(trial.on(x.date), dec(x.quantity)!) || !mine.includes(x)))) continue
          const known = f.costBasis ?? (old.length === 1 && old[0].kind === 'transfer-in' ? old[0].costBasis : undefined)
          replace(old, wanted, f)
          costOf(f, known)
          return true
        }
      }
      return false
    }
    if (since && anchors.size) {
      const now = counted(around(work.ledger(), id), id)
      const placed = !o.since?.has(id) && [...anchors.values()].every((f) => now.agrees(f)) && !now.short.some((e) => !past.short.includes(e))
      if (!placed && explained()) continue
    }

    let previous = ''
    /** Worked out again only after something was put in its place. */
    let state: { own: LedgerData; now: ReturnType<typeof counted>; short: Set<string> } | undefined
    const current = () => {
      if (state) return state
      const own = around(work.ledger(), id)
      const now = counted(own, id)
      return (state = { own, now, short: new Set(now.short.filter((e) => !past.short.includes(e))) })
    }
    for (const f of [...anchors.values()].sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const [from, date, quantity] = [previous, f.date, dec(f.quantity)!]
      previous = date
      const { own, now, short: fresh } = current()
      const short = fresh.size > 0 && own.activities.some((a) => fresh.has(a.id) && a.date > from && a.date <= date)
      const old = own.activities.filter((a) => a.holdingId === id && replaceable(a) && a.date > from && a.date <= date)
      // Shares were added to make the closing count of the day right, so that is what has to hold.
      const holds = (c: typeof now) => (old.length ? near(c.on(date), quantity) : c.agrees(f))
      const rest = { ...own, activities: own.activities.filter((a) => !old.includes(a)) }
      const real = old.length ? counted(rest, id) : now
      // With everything imported, an addition and a removal can cancel out and say nothing any more.
      const needless = old.length > 0 && near(real.on(date), quantity) && !real.short.length
      const start = since && addDays(since, -1)
      const late = !from && !!start && o.since?.has(id) && old.some((a) => a.kind === 'transfer-in' && a.date > start)
      if (holds(now) && !short && !needless && !late) continue
      const entries = entriesOf(rest, date)
      const wanted: Pick<Activity, 'kind' | 'quantity' | 'date' | 'description'>[] = []
      const before = entries.length ? addDays(entries[0].date, -1) : undefined
      if (!from && (late || (before && (real.short.length || old.some((a) => a.date < date))))) {
        const shares = startingShares(entries, quantity)
        const kept = old.find((a) => a.kind === 'transfer-in' && (!before || a.date < before))?.date
        const on = [start, kept, before].filter((d) => d !== undefined).reduce((m, d) => (d < m ? d : m))
        if (shares) wanted.push({ kind: 'transfer-in', quantity: shares.toFixed(), date: on, description: HELD_BEFORE })
      }
      const trial = counted(held(rest, wanted), id)
      const gap = quantity.minus(trial.on(date))
      if (!holds(trial)) {
        const confirmed = gap.isNegative() && o.fresh?.some((x) => x.holdingId === id && x.date >= date && near(trial.on(x.date), dec(x.quantity)!))
        if (!confirmed) wanted.push({ kind: gap.isNegative() ? 'transfer-out' : 'transfer-in', quantity: gap.abs().toFixed(), date, description: 'Shares stated by the source' })
      }
      const known = f.costBasis ?? (!from && old.length === 1 && old[0].kind === 'transfer-in' ? old[0].costBasis : undefined)
      replace(old, wanted, f)
      costOf(f, known)
      state = undefined
    }
  }
  return out
}
export const settlePositions = (work: Work, stated: StatedCount[], o: SettleOptions): Settled[] => runSteps(settleSteps(work, stated, o))

/** What sources and earlier updates say an account held, for the two sides of a merge that become one holding. `into` wins on a day that both state. */
export const mergedCounts = (data: LedgerData, stated: StatedCount[], ids: { from: string; into: string }): StatedCount[] => {
  const days = new Map<ISODate, StatedCount>()
  for (const id of [ids.from, ids.into]) {
    const past = counted(around(data, id), id)
    for (const a of data.activities) if (a.holdingId === id && isPosition(a.id)) days.set(a.date, { holdingId: ids.into, date: a.date, quantity: past.on(a.date).toFixed(), ...(a.batchId ? { batchId: a.batchId } : {}) })
    for (const f of stated) if (f.holdingId === id && past.agrees(f)) days.set(f.date, { ...f, holdingId: ids.into })
  }
  return [...days.values()]
}

/**
 * Changes made by hand, together with what they mean for shares that stand in for activity nobody had recorded: a typed
 * purchase takes the place of as many of them, and deleting it brings them back. As it only explains what was already
 * there, today's cash stays the same as well. Stated shares that the user edits or deletes stay as the user wants them.
 * `stated` are the counts of the import history for the holdings involved.
 */
export const withStatedShares = (data: LedgerData, changes: Change[], stated: StatedCount[], o: { createId: () => string; now: number }): Change[] => {
  const rows = changes.flatMap((c) => (c.table === 'activities' ? [{ before: data.activities.find((a) => a.id === c.id), after: c.row ?? undefined }] : []))
  const byHand = new Set(rows.flatMap(({ before, after }) => [before, after].flatMap((a) => (a && isPosition(a.id) ? [a.holdingId] : []))))
  const ids = new Set([...rows.flatMap(({ before, after }) => [before?.holdingId, after?.holdingId]), ...changes.flatMap((c) => (c.table === 'trades' ? [c.row?.holdingId, data.trades.find((t) => t.id === c.id)?.holdingId] : []))])
  if (!data.activities.some((a) => isPosition(a.id) && ids.has(a.holdingId) && !byHand.has(a.holdingId))) return changes
  const work = new Work(data)
  for (const c of changes) if (c.table === 'activities' || c.table === 'trades' || c.table === 'holdings') c.row ? work.put(c.table, c.row as never) : work.remove(c.table, c.id)
  const moved = new Set(settlePositions(work, stated, { ...o, done: byHand }).map((s) => s.holdingId))
  const last = new Map<string, ISODate>()
  for (const f of [...stated, ...data.activities.filter((a) => isPosition(a.id))]) if (f.holdingId && f.date > (last.get(f.holdingId) ?? '')) last.set(f.holdingId, f.date)
  for (const account of data.accounts) {
    const known = data.balanceSnapshots.find((b) => b.id === `opening-${account.id}`)
    const since = known && addDays(known.date, 1) >= account.openingDate ? addDays(known.date, 1) : account.openingDate
    const cash = (a: Activity | undefined) => (a?.holdingId && a.accountId === account.id && moved.has(a.holdingId) && a.date >= since && a.date <= (last.get(a.holdingId) ?? '') ? a.cash : 0)
    const spent = rows.reduce((n, r) => n + cash(r.after) - cash(r.before), 0)
    if (spent) work.put('accounts', { ...account, openingBalance: account.openingBalance - spent })
  }
  const own = new Set(changes.map((c) => c.id))
  return [...changes, ...work.changes().filter((c) => (c.table === 'activities' || c.table === 'accounts') && !own.has(c.id))]
}
