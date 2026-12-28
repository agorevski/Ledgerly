import DecimalJs from 'decimal.js'
import { addMonths } from '@/core/dates'
import type { Activity, ActivityKind, Cents, Decimal, Holding, ISODate, LedgerData, Trade } from '@/core/types'

/*
 * Investment accounting: one pass over everything that ever happened to a holding.
 *
 * Trades (the older, simpler record) and activities are read together and never copied, so an older ledger keeps its
 * figures. A row with the same id in both tables is the same event, and the activity wins.
 *
 * Trades use average cost, as they always have, and also floating-point rounding, until something other than a trade
 * changes the shares or their cost. Activities use exact decimals, and first in, first out unless lots are chosen.
 */

/**
 * Shares known only because a source stated how many there are. No activity explains them, so the day they are dated is
 * the first day they are known to be there, and not the day they were bought.
 */
export const POSITION = 'position-'
export const isPosition = (id: string) => id.startsWith(POSITION)

/** Rounds halves up, as Math.round does. */
export const Dec = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_CEIL, toExpNeg: -40, toExpPos: 40 })
export type Dec = DecimalJs
const ZERO = new Dec(0)
/** Undefined for missing or unreadable text, so that it is never mistaken for zero. */
export const dec = (s: Decimal | undefined): Dec | undefined => {
  if (s === undefined || !/^-?\d+(\.\d+)?$/.test(s)) return undefined
  return new Dec(s)
}
/** The first rounding removes what a division such as 1 ÷ 3 leaves behind, so that an exact half still rounds up. */
export const toCents = (d: Dec): Cents => d.toDecimalPlaces(20).toDecimalPlaces(0).toNumber() || 0
const sum = (list: Dec[]) => list.reduce((s, x) => s.plus(x), ZERO)

/** Whole cents for each part, adding up exactly to the rounded total. */
export const allocate = (parts: Dec[]): Cents[] => {
  let exact = ZERO
  let given = 0
  return parts.map((p) => {
    exact = exact.plus(p)
    const c = toCents(exact) - given
    given += c
    return c
  })
}

export type Term = 'short' | 'long' | 'unknown'
/** Shares that arrived together. */
export interface Lot {
  /** The activity or trade that brought them in. Several lots share one after a merger or spin-off. */
  activityId: string
  /** Undefined when the original purchase date is not known, as after a transfer. */
  acquired?: ISODate
  /** When they came into this account. */
  arrived: ISODate
  quantity: Dec
  /** Exact cents. Null means unknown, never zero. */
  cost: Dec | null
}

/** More than a year is long. A transfer hides the purchase date, but a year in this account settles it. */
export const termOf = (lot: Pick<Lot, 'acquired' | 'arrived'>, on: ISODate): Term =>
  on > addMonths(lot.acquired ?? lot.arrived, 12) ? 'long' : lot.acquired ? 'short' : 'unknown'

export type CostMethod = 'fifo' | 'specific' | 'average'
export interface DisposalPart {
  /** Undefined for shares that were sold but never recorded as bought. */
  activityId?: string
  acquired?: ISODate
  quantity: Dec
  /** These three are null when the cost or the proceeds are unknown. */
  proceeds: Cents | null
  cost: Cents | null
  gain: Cents | null
  term: Term
}
export interface Disposal {
  id: string
  holdingId: string
  accountId: string
  date: ISODate
  kind: ActivityKind
  method: CostMethod
  quantity: Dec
  /** After fees. Null when the record does not say. */
  proceeds: Cents | null
  /** Of the parts whose cost is known. */
  cost: Cents
  gain: Cents
  /** False when some of the gain is unknown. */
  complete: boolean
  parts: DisposalPart[]
}

export interface InvestmentIncome {
  id: string
  date: ISODate
  accountId: string
  holdingId?: string
  kind: 'dividend' | 'interest'
  reinvested: boolean
  amount: Cents
}

export type IssueCode =
  | 'oversold' | 'missing-quantity' | 'missing-amount' | 'missing-ratio' | 'lots-short' | 'merger-basis' | 'merger-incomplete' | 'merger-direction'
  | 'spin-off-basis' | 'spin-off-parent' | 'cash-unexplained' | 'quantity-ignored'
export interface Issue { code: IssueCode; entryId: string; holdingId?: string; accountId: string; date: ISODate; /** Shares, for 'oversold' and 'lots-short'. */ quantity?: Dec }

/** One event, whichever table it came from. */
export interface Entry {
  id: string
  accountId: string
  holdingId?: string
  date: ISODate
  kind: ActivityKind
  /** Signed effect on the account's cash. */
  cash: Cents
  fee: Cents
  quantity?: Dec
  /** Cents per share. */
  price?: Dec
  /** What arriving shares cost, fee included. Undefined means unknown. */
  cost?: Cents
  activity?: Activity
  trade?: Trade
}
export interface EntryRow extends Entry {
  /** Signed change in shares, and what was held afterwards. */
  shares: Dec
  held: Dec
}

interface Averages { shares: number; cost: number; realised: number }
interface Change { date: ISODate; held: Dec; /** Set while every change so far was a trade. */ float?: number; price?: Dec; ratio?: Dec }
export interface HoldingState {
  holding: Holding
  lots: Lot[]
  /** Shares held: the sum of the lots. */
  held: Dec
  rows: EntryRow[]
  /** Gains so far, exact and as reported. */
  realised: Dec
  reported: Cents
  realisedComplete: boolean
  averages?: Averages
  changes: Change[]
}
export interface Book {
  holdings: Map<string, HoldingState>
  /** Rows without a holding, and rows whose holding is missing. They only move cash. */
  loose: Entry[]
  disposals: Disposal[]
  income: InvestmentIncome[]
  issues: Issue[]
}

const INCOMING: ActivityKind[] = ['buy', 'reinvest', 'transfer-in', 'contribution', 'spin-off', 'merger']
/** Leaves the shares and their cost as they were. */
const cashOnly = (e: Entry) => e.kind === 'dividend' || e.kind === 'interest' || e.kind === 'other'
  || (!e.quantity && (e.kind === 'fee' || e.kind === 'contribution' || e.kind === 'distribution' || e.kind === 'transfer-in' || e.kind === 'transfer-out'))
const amountOf = (quantity?: Dec, price?: Dec): Dec | undefined => quantity && price && quantity.times(price)

/** Price and cost are derived only from amounts the row itself states. */
export const activityEntry = (a: Activity): Entry => {
  const raw = dec(a.quantity)?.abs()
  const quantity = raw && !raw.isZero() ? raw : undefined
  const stated = dec(a.price)?.times(100)
  const paid = quantity && a.cash
    ? a.kind === 'sell' ? new Dec(a.cash).plus(a.fee) : a.kind === 'buy' || a.kind === 'reinvest' ? new Dec(-a.cash).minus(a.fee) : undefined
    : undefined
  const price = stated ?? (paid?.gte(0) ? paid.div(quantity!) : undefined)
  const gross = amountOf(quantity, price)
  const purchase = a.kind === 'buy' || a.kind === 'reinvest' || a.kind === 'contribution'
  const cost = a.costBasis ?? (!purchase || !quantity ? undefined : a.cash < 0 ? -a.cash : gross ? toCents(gross) + a.fee : undefined)
  return { id: a.id, accountId: a.accountId, holdingId: a.holdingId, date: a.date, kind: a.kind, cash: a.cash, fee: a.fee, quantity, price, cost, activity: a }
}

/** Order within a day: corporate actions happen before trading, and purchases count before sales. */
const RANK: Partial<Record<ActivityKind, number>> = { split: 0, merger: 0, 'spin-off': 0, sell: 2, 'transfer-out': 2, distribution: 2, fee: 2 }
const rank = (kind: ActivityKind) => RANK[kind] ?? 1

/** Every trade and activity in the order it is counted. */
export const investmentEntries = (data: Pick<LedgerData, 'trades' | 'activities' | 'holdings'>, through?: ISODate): Entry[] => {
  const replaced = new Set(data.activities.map((a) => a.id))
  const holdings = new Map(data.holdings.map((h) => [h.id, h]))
  const trades = data.trades.flatMap((t): Entry[] => {
    const holding = holdings.get(t.holdingId)
    // A trade reaches its account only through the holding.
    if (!holding || replaced.has(t.id)) return []
    const cost = t.kind === 'buy' ? Math.round(t.shares * t.price) + t.fee : undefined
    return [{
      id: t.id, accountId: holding.accountId, holdingId: t.holdingId, date: t.date, kind: t.kind, fee: t.fee,
      cash: cost === undefined || t.alreadyOwned ? 0 : -cost, quantity: new Dec(t.shares), price: new Dec(t.price), cost, trade: t,
    }]
  })
  const activities = [...data.activities].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(activityEntry)
  return [...trades, ...activities].filter((e) => !through || e.date <= through)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a.kind) - rank(b.kind)))
}

/**
 * Which rows of a merger give shares up and which receive them. The source's own direction counts first. Rows stored
 * before directions were kept are read only where one reading is possible: shares of something not held must have
 * come in, and a merger takes all shares of the company that disappears. Undefined where both are possible.
 */
const mergerDirections = (group: Entry[], held: (e: Entry) => Dec): Map<Entry, 'in' | 'out' | undefined> => {
  const out = new Map<Entry, 'in' | 'out' | undefined>()
  const open: Entry[] = []
  for (const e of group) {
    const a = e.activity!
    if (a.direction) out.set(e, a.direction)
    else if (a.ratio || a.costBasis !== undefined || held(e).lte(0)) out.set(e, 'in')
    // A row typed in without shares gives up the whole holding. In an imported row they are missing.
    else if (!e.quantity) out.set(e, a.batchId ? undefined : 'out')
    else open.push(e)
  }
  const total = (id: string | undefined) => sum(open.filter((e) => e.holdingId === id).map((e) => e.quantity!))
  const whole = new Set(open.filter((e) => total(e.holdingId).eq(held(e))).map((e) => e.holdingId))
  const known = [...out.values()]
  const settled = known.includes('out') ? !whole.size
    : whole.size === 1 && (known.includes('in') || open.some((e) => !whole.has(e.holdingId)) || open.some((e) => e.cash > 0))
  for (const e of open) out.set(e, !settled || known.includes(undefined) ? undefined : whole.has(e.holdingId) ? 'out' : 'in')
  return out
}

interface Taken { lot?: Lot; quantity: Dec; cost: Dec | null; /** Set when the proceeds do not follow the number of shares. */ share?: Dec }

const build = (data: LedgerData, through?: ISODate): Book => {
  const book: Book = { holdings: new Map(), loose: [], disposals: [], income: [], issues: [] }
  for (const holding of data.holdings) {
    book.holdings.set(holding.id, { holding, lots: [], held: ZERO, rows: [], realised: ZERO, reported: 0, realisedComplete: true, averages: { shares: 0, cost: 0, realised: 0 }, changes: [] })
  }
  const list = investmentEntries(data, through)
  const issue = (code: IssueCode, e: Entry, quantity?: Dec) =>
    void book.issues.push({ code, entryId: e.id, holdingId: e.holdingId, accountId: e.accountId, date: e.date, ...(quantity ? { quantity } : {}) })

  const addLot = (s: HoldingState, lot: Lot) => {
    const key = (l: Lot) => l.acquired ?? l.arrived
    const last = s.lots.at(-1)
    const at = last && key(last) > key(lot) ? s.lots.findIndex((l) => key(l) > key(lot)) : -1
    s.held = s.held.plus(lot.quantity)
    s.lots.splice(at < 0 ? s.lots.length : at, 0, lot)
  }
  const arrive = (s: HoldingState, e: Entry, dated: boolean) =>
    addLot(s, { activityId: e.id, ...(dated ? { acquired: e.date } : {}), arrived: e.date, quantity: e.quantity!, cost: e.cost === undefined ? null : new Dec(e.cost) })

  /** Removes shares, from the chosen lots first and then the oldest. Anything never recorded comes back without a lot. */
  const take = (s: HoldingState, e: Entry, quantity: Dec): Taken[] => {
    const taken: Taken[] = []
    let left = quantity
    const from = (lot: Lot, wanted: Dec) => {
      const n = Dec.min(wanted, lot.quantity, left)
      if (n.lte(0)) return ZERO
      const cost = lot.cost && lot.cost.times(n).div(lot.quantity)
      taken.push({ lot: { ...lot }, quantity: n, cost })
      lot.quantity = lot.quantity.minus(n)
      if (cost) lot.cost = lot.quantity.isZero() ? ZERO : lot.cost!.minus(cost)
      left = left.minus(n)
      return n
    }
    let missing = ZERO
    for (const pick of e.activity?.lots ?? []) {
      let wanted = dec(pick.quantity)?.abs() ?? ZERO
      for (const lot of s.lots) if (lot.activityId === pick.activityId) wanted = wanted.minus(from(lot, wanted))
      missing = missing.plus(wanted)
    }
    if (e.activity?.lots?.length && (missing.gt(0) || left.gt(0))) issue('lots-short', e, Dec.max(missing, left))
    for (const lot of s.lots) {
      if (left.lte(0)) break
      from(lot, left)
    }
    s.held = s.held.minus(quantity.minus(left))
    s.lots = s.lots.filter((l) => l.quantity.gt(0))
    if (left.gt(0)) {
      issue('oversold', e, left)
      taken.push({ quantity: left, cost: null })
    }
    return taken
  }

  /** Records what a disposal earned. Rounding is carried over, so that the gains always add up to the total. */
  const dispose = (s: HoldingState, e: Entry, taken: Taken[], proceeds: Cents | null, method: CostMethod, averages?: Averages) => {
    const quantity = sum(taken.map((t) => t.quantity))
    const shares = allocate(taken.map((t) => t.share ?? (quantity.isZero() ? ZERO : new Dec(proceeds ?? 0).times(t.quantity).div(quantity))))
    const known = taken.map((t) => proceeds !== null && t.cost !== null)
    const exact = taken.map((t, i) => (known[i] ? new Dec(shares[i]).minus(t.cost!) : ZERO))
    s.realised = s.realised.plus(sum(exact))
    const reported = averages ? Math.round(averages.realised) || 0 : toCents(s.realised)
    const gain = reported - s.reported
    s.reported = reported
    const gains = allocate(exact)
    const last = known.lastIndexOf(true)
    if (last >= 0) gains[last] += gain - gains.reduce((a, b) => a + b, 0)
    const complete = known.every(Boolean)
    if (!complete) s.realisedComplete = false
    const parts = taken.map((t, i): DisposalPart => ({
      ...(t.lot ? { activityId: t.lot.activityId, ...(t.lot.acquired ? { acquired: t.lot.acquired } : {}) } : {}),
      quantity: t.quantity, proceeds: proceeds === null ? null : shares[i],
      cost: known[i] ? shares[i] - gains[i] : null, gain: known[i] ? gains[i] : null, term: t.lot ? termOf(t.lot, e.date) : 'unknown',
    }))
    book.disposals.push({
      id: e.id, holdingId: s.holding.id, accountId: e.accountId, date: e.date, kind: e.kind, method, quantity, proceeds,
      cost: parts.reduce((n, p) => n + (p.cost ?? 0), 0), gain, complete, parts,
    })
  }
  /** Cash that cannot be tied to shares: shown, with an unknown gain. */
  const unexplained = (s: HoldingState, e: Entry) => {
    issue('cash-unexplained', e)
    dispose(s, e, [{ quantity: ZERO, cost: null }], e.cash, 'fifo')
    book.disposals.at(-1)!.parts[0].proceeds = e.cash
  }

  const trade = (s: HoldingState, e: Entry): boolean => {
    const t = e.trade!
    const a = s.averages
    if (t.kind === 'buy') {
      if (t.shares <= 0) return false
      arrive(s, e, true)
      if (a) { a.cost += e.cost!; a.shares += t.shares }
      return true
    }
    const have = a ? a.shares : s.held.toNumber()
    const n = Math.min(t.shares, have)
    if (n <= 0) return false
    const all = n < t.shares || have - n < 1e-9
    e.cash = Math.round(n * t.price) - t.fee
    e.quantity = all ? s.held : new Dec(n)
    const known = s.lots.filter((l) => l.cost)
    const shares = sum(known.map((l) => l.quantity))
    const cost = sum(known.map((l) => l.cost!))
    const each = cost.div(shares)
    for (const l of known) l.cost = each.times(l.quantity)
    if (a) {
      const sold = (a.cost * n) / a.shares
      a.realised += e.cash - sold
      a.cost -= sold
      a.shares -= n
      if (Math.abs(a.shares) < 1e-9) a.shares = a.cost = 0
    }
    dispose(s, e, take(s, e, e.quantity), e.cash, 'average', a)
    return true
  }

  const received = (kind: InvestmentIncome['kind'], e: Entry, amount: Cents, reinvested = false) =>
    void book.income.push({ id: e.id, date: e.date, accountId: e.accountId, ...(e.holdingId ? { holdingId: e.holdingId } : {}), kind, reinvested, amount })
  const income = (e: Entry) => {
    if (e.kind === 'dividend' || e.kind === 'interest') e.cash ? received(e.kind, e, e.cash) : issue('missing-amount', e)
    if (e.kind === 'reinvest' && !e.cash) e.cost === undefined ? issue('missing-amount', e) : received('dividend', e, e.cost, true)
  }

  const split = (s: HoldingState, e: Entry) => {
    const held = s.held
    if (held.isZero()) return undefined
    const stated = dec(e.activity?.ratio)
    const added = e.activity?.direction === 'out' ? e.quantity?.neg() : e.quantity
    const ratio = stated ?? (added ? held.plus(added).div(held) : undefined)
    if (!ratio || ratio.lte(0)) return void issue('missing-ratio', e)
    // Twelve places hide the rounding of a ratio such as 3 for 7.
    for (const l of s.lots) l.quantity = l.quantity.times(ratio).toDecimalPlaces(12)
    s.held = sum(s.lots.map((l) => l.quantity))
    if (e.cash > 0) {
      const total = s.held
      const fraction = total.minus(total.floor())
      if (fraction.gt(0)) dispose(s, e, take(s, e, fraction), e.cash, 'fifo')
      else unexplained(s, e)
    }
    return ratio
  }

  const returnCapital = (s: HoldingState, e: Entry) => {
    const held = s.held
    if (held.isZero() || e.cash <= 0) return void issue(e.cash > 0 ? 'cash-unexplained' : 'missing-amount', e)
    const over: Taken[] = []
    let excess = ZERO
    for (const l of s.lots) {
      if (!l.cost) continue
      const share = new Dec(e.cash).times(l.quantity).div(held)
      const used = Dec.min(share, l.cost)
      l.cost = l.cost.minus(used)
      if (share.gt(used)) {
        excess = excess.plus(share.minus(used))
        over.push({ lot: { ...l }, quantity: l.quantity, cost: ZERO, share: share.minus(used) })
      }
    }
    if (toCents(excess)) dispose(s, e, over, toCents(excess), 'fifo')
  }

  /** Lots that keep their dates and cost while becoming shares of something else. */
  const carry = (to: HoldingState, e: Entry, from: Taken[], quantity: Dec) => {
    const total = sum(from.map((t) => t.quantity))
    let given = ZERO
    from.forEach((t, i) => {
      const n = i === from.length - 1 ? quantity.minus(given) : quantity.times(t.quantity).div(total).toDecimalPlaces(12)
      given = given.plus(n)
      if (n.gt(0)) addLot(to, { activityId: e.id, ...(t.lot?.acquired ? { acquired: t.lot.acquired } : {}), arrived: t.lot?.arrived ?? e.date, quantity: n, cost: t.cost })
    })
  }

  const stateOf = (e: Entry) => (e.holdingId ? book.holdings.get(e.holdingId) : undefined)
  const merger = (group: Entry[]) => {
    const directions = mergerDirections(group, (e) => stateOf(e)!.held)
    const outs = group.filter((e) => directions.get(e) === 'out')
    const ins = group.filter((e) => directions.get(e) === 'in')
    const unclear = group.filter((e) => !directions.get(e))
    for (const e of unclear) issue('merger-direction', e)
    const quantityOut = (e: Entry) => e.quantity ?? stateOf(e)!.held
    const cash = group.reduce((n, e) => n + e.cash, 0)
    if (outs.length === 1 && ins.length && !unclear.length) {
      const [out] = outs
      const from = stateOf(out)!
      const surrendered = quantityOut(out)
      const taken = take(from, out, surrendered)
      for (const e of ins) {
        const ratio = dec(e.activity!.ratio)
        e.quantity ??= ratio && ins.length === 1 ? surrendered.times(ratio).toDecimalPlaces(12) : undefined
      }
      const sized = ins.filter((e) => e.quantity)
      for (const e of ins) if (!e.quantity) issue('missing-quantity', e)
      const stated = ins.every((e) => e.cost !== undefined) ? ins.reduce((n, e) => n + e.cost!, 0) : undefined
      const old = taken.every((t) => t.cost) ? toCents(sum(taken.map((t) => t.cost!))) : undefined
      if (ins.length === 1 && sized.length && !cash && (stated === undefined || stated === old)) return carry(stateOf(ins[0])!, ins[0], taken, ins[0].quantity!)
      if (stated === undefined) issue('merger-basis', out)
      dispose(from, out, taken, stated === undefined ? null : stated + cash, 'fifo')
      for (const e of sized) arrive(stateOf(e)!, e, false)
      return
    }
    for (const e of outs) {
      const known = !ins.length && e.cash > 0
      if (!known) issue('merger-incomplete', e)
      dispose(stateOf(e)!, e, take(stateOf(e)!, e, quantityOut(e)), known ? e.cash : null, 'fifo')
    }
    for (const e of ins) {
      issue('merger-incomplete', e)
      if (e.quantity) arrive(stateOf(e)!, e, false)
    }
  }
  const spinOff = (all: Entry[]) => {
    const group = all.filter((e) => !e.quantity || e.activity!.direction !== 'out')
    for (const e of all) if (!group.includes(e)) {
      // Shares given up for the new company, or a correction. What they were worth is not stated.
      issue('merger-incomplete', e)
      dispose(stateOf(e)!, e, take(stateOf(e)!, e, e.quantity!), null, 'fifo')
    }
    const ins = group.filter((e) => e.quantity)
    const parents = group.filter((e) => !e.quantity)
    const [e] = ins
    const [p] = parents
    if (ins.length !== 1 || parents.length !== 1) {
      for (const x of ins) { issue('spin-off-parent', x); arrive(stateOf(x)!, x, false) }
      for (const x of parents) issue('missing-quantity', x)
    } else {
      const parent = stateOf(p)!
      const moved = e.cost ?? p.cost
      const held = parent.held
      if (moved === undefined || held.isZero()) {
        issue(held.isZero() ? 'spin-off-parent' : 'spin-off-basis', e)
        // Part of the parent's cost now belongs to the new shares, so what is left is unknown as well.
        if (moved === undefined) for (const l of parent.lots) l.cost = null
        arrive(stateOf(e)!, { ...e, cost: moved }, false)
      } else {
        const known = parent.lots.every((l) => l.cost)
        const total = known ? sum(parent.lots.map((l) => l.cost!)) : held
        const pieces = parent.lots.map((l): Taken => {
          const share = total.isZero() ? ZERO : new Dec(moved).times(known ? l.cost! : l.quantity).div(total)
          const cost = known ? Dec.min(share, l.cost!) : share
          if (l.cost) l.cost = Dec.max(ZERO, l.cost.minus(cost))
          return { lot: { ...l }, quantity: l.quantity, cost }
        })
        carry(stateOf(e)!, e, pieces, e.quantity!)
      }
    }
    for (const x of group) if (x.cash > 0) unexplained(stateOf(x)!, x)
  }

  const move = (s: HoldingState, e: Entry) => {
    const q = e.quantity
    switch (e.kind) {
      case 'buy': case 'reinvest':
        return q ? arrive(s, e, true) : void issue('missing-quantity', e)
      case 'contribution': return void (q && arrive(s, e, true))
      case 'transfer-in': return void (q && arrive(s, e, false))
      case 'sell': {
        if (!q) return void issue('missing-quantity', e)
        const gross = amountOf(q, e.price)
        const proceeds = e.cash || (gross ? toCents(gross) - e.fee : null)
        if (proceeds === null) issue('missing-amount', e)
        return dispose(s, e, take(s, e, q), proceeds, e.activity?.lots?.length ? 'specific' : 'fifo')
      }
      case 'fee': {
        if (!q) return
        // Shares given up to pay a charge are sold for the amount of that charge.
        const gross = amountOf(q, e.price)
        return dispose(s, e, take(s, e, q), gross ? toCents(gross) : null, 'fifo')
      }
      case 'transfer-out': case 'distribution': return void (q && take(s, e, q))
      case 'return-of-capital': return returnCapital(s, e)
      case 'other': return void (q && issue('quantity-ignored', e))
    }
  }

  const done = new Set<Entry>()
  for (const e of list) {
    if (done.has(e)) continue
    income(e)
    const group = e.kind === 'merger' || e.kind === 'spin-off'
      ? list.filter((x) => x.kind === e.kind && x.date === e.date && x.accountId === e.accountId && stateOf(x)) : [e]
    const states = group.map(stateOf)
    if (!states[0]) {
      book.loose.push(e)
      continue
    }
    const before = states.map((s) => s!.held)
    let ratio: Dec | undefined
    if (e.trade) {
      if (!trade(states[0], e)) continue
    } else {
      if (e.kind === 'merger') merger(group)
      else if (e.kind === 'spin-off') spinOff(group)
      else if (e.kind === 'split') ratio = split(states[0], e) ?? undefined
      else move(states[0], e)
      if (!cashOnly(e)) for (const s of states) s!.averages = undefined
    }
    group.forEach((x, i) => {
      done.add(x)
      const s = states[i]!
      const held = s.held
      s.rows.push({ ...x, shares: held.minus(before[i]), held })
      s.changes.push({
        date: x.date, held, ...(s.averages ? { float: s.averages.shares } : {}), ...(ratio ? { ratio } : {}),
        ...(x.price && (INCOMING.includes(x.kind) || x.kind === 'sell') ? { price: x.price } : {}),
      })
    })
  }
  return book
}

interface Cached { trades: Trade[]; holdings: Holding[]; size: string; books: Map<string, Book> }
const cache = new WeakMap<Activity[], Cached>()
/** Everything known about the investments at the end of a date, or including what is dated later. Rows are never changed in place, so results are kept. */
export const investmentBook = (data: LedgerData, through?: ISODate): Book => {
  const size = `${data.trades.length} ${data.activities.length} ${data.holdings.length}`
  let c = cache.get(data.activities)
  if (!c || c.trades !== data.trades || c.holdings !== data.holdings || c.size !== size) {
    c = { trades: data.trades, holdings: data.holdings, size, books: new Map() }
    cache.set(data.activities, c)
  }
  const key = through ?? ''
  let book = c.books.get(key)
  if (!book) {
    if (c.books.size > 24) c.books.clear()
    c.books.set(key, (book = build(data, through)))
  }
  return book
}

export interface Valued {
  date: ISODate
  value: Cents
  /** Cents per share; undefined until there is any price. */
  price?: Dec
  /** Undefined while the price comes from an activity. */
  priceDate?: ISODate
  /** No price was known yet on that day. This is the first one that follows, adjusted for splits. */
  estimated?: true
}
const valued = new WeakMap<HoldingState, Valued[]>()
/**
 * What a holding was worth after each change of shares or price. The latest saved price counts, or else the last price
 * in an activity. A price from before a split is divided by it, so the value does not jump until a new price is saved.
 * Before the first known price, that price stands in for the missing ones. Such steps are marked and never saved.
 */
export const valueSteps = (s: HoldingState): Valued[] => {
  const known = valued.get(s)
  if (known) return known
  const quotes = [...s.holding.prices].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const out: Valued[] = []
  let price: Dec | undefined
  let priceDate: ISODate | undefined
  let now: Change | undefined
  /** Steps still without a price, and how many of the shares of a later day one share has become since. */
  let waiting: { step: Valued; now: Change; ratio: Dec }[] = []
  const worth = (c: Change, p: Dec) => (c.float !== undefined ? Math.round(c.float * p.toNumber()) : toCents(c.held.times(p)))
  const push = (date: ISODate) => {
    const step: Valued = { date, value: !now || !price ? 0 : worth(now, price), ...(price ? { price } : {}), ...(priceDate ? { priceDate } : {}) }
    if (out.at(-1)?.date === date) {
      const old = out[out.length - 1]
      waiting = waiting.filter((w) => w.step !== old)
      out[out.length - 1] = step
    } else out.push(step)
    if (!price) {
      if (now && !now.held.isZero()) waiting.push({ step, now, ratio: new Dec(1) })
      return
    }
    for (const w of waiting) {
      const p = price.times(w.ratio)
      Object.assign(w.step, { price: p, value: worth(w.now, p), estimated: true })
    }
    waiting = []
  }
  let q = 0
  const quote = () => {
    price = new Dec(quotes[q].price)
    priceDate = quotes[q].date
    push(priceDate)
    q++
  }
  for (const c of s.changes) {
    while (q < quotes.length && quotes[q].date < c.date) quote()
    now = c
    if (c.ratio) {
      price = price?.div(c.ratio)
      for (const w of waiting) w.ratio = w.ratio.times(c.ratio)
    }
    if (c.price && !priceDate) price = c.price
    push(c.date)
  }
  while (q < quotes.length) quote()
  valued.set(s, out)
  return out
}
/** How many of today's shares one share of that date has become. Divide an older price by it to compare the two. */
export const splitFactor = (s: HoldingState, date: ISODate): number =>
  s.changes.reduce((f, c) => (c.ratio && c.date > date ? f.times(c.ratio) : f), new Dec(1)).toNumber()
/** The last step on or before a date. */
export const valueAt = (steps: Valued[], date: ISODate): Valued | undefined => {
  let lo = 0
  let hi = steps.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (steps[mid].date <= date) lo = mid + 1
    else hi = mid
  }
  return steps[lo - 1]
}
