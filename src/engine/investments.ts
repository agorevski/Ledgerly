import { addDays, byDate, diffDays } from '@/core/dates'
import type { AssetClass, Cents, Decimal, Holding, ISODate, LedgerData } from '@/core/types'
import {
  allocate, Dec, investmentBook, isPosition, termOf, toCents, valueAt, valueSteps,
  type Disposal, type Entry, type HoldingState, type InvestmentIncome, type Issue, type Term,
} from './accounting'
import { bookRows, sampleDates, trackedValues, txEffect, valuesAt, worthAt, type Step } from './ledger'

/** Whether what the shares cost is known for all of them, some of them, or none. */
export type BasisStatus = 'known' | 'partial' | 'unknown'

export interface OpenLot {
  key: string
  activityId: string
  /** Undefined when the purchase date is not known. */
  acquired?: ISODate
  arrived: ISODate
  quantity: Decimal
  value: Cents
  /** These two are null when unknown. */
  cost: Cents | null
  gain: Cents | null
  term: Term
}

export interface Position {
  holding: Holding
  /** Exact shares. */
  quantity: Decimal
  /** `quantity` as a number, for showing and for testing whether anything is held. Never count with it. */
  shares: number
  /** Cents per share including buy fees, worked out exactly and then shown; may be fractional. 0 when nothing is held or no cost is known. */
  averageCost: number
  /** Of the shares whose cost is known. Check `basis` before calling it the whole cost. */
  costBasis: Cents
  basis: BasisStatus
  /** Latest price on or before the date, else the price of the last activity. */
  price: number
  /** Undefined when no price has been entered yet. */
  priceDate?: ISODate
  value: Cents
  /** No price was known yet on that date, so price and value come from the first one that follows. No gain is given. */
  estimated: boolean
  /** Of the shares whose cost is known. */
  unrealised: Cents
  /** unrealised ÷ cost basis; null when nothing is held or no cost is known. */
  unrealisedRatio: number | null
  /** Gains from sales so far, after fees, where the cost is known. */
  realised: Cents
  /** False when some of those sales have an unknown gain. */
  realisedComplete: boolean
}

const basisOf = (s: HoldingState): BasisStatus => {
  const unknown = s.lots.filter((l) => !l.cost).length
  return !unknown ? 'known' : unknown === s.lots.length ? 'unknown' : 'partial'
}

const position = (s: HoldingState, date: ISODate): Position => {
  const at = valueAt(valueSteps(s), date)
  const held = s.held
  const known = s.lots.filter((l) => l.cost)
  const basis = basisOf(s)
  const price = at?.price?.toNumber() ?? 0
  const cost = Dec.sum(0, ...known.map((l) => l.cost!))
  const costBasis = toCents(cost)
  const value = at?.value ?? 0
  const knownShares = Dec.sum(0, ...known.map((l) => l.quantity))
  const knownValue = basis === 'known' ? value : at?.price ? toCents(knownShares.times(at.price)) : 0
  const estimated = !!at?.estimated
  const priced = !!at?.price && !estimated
  const unrealised = priced ? knownValue - costBasis : 0
  return {
    holding: s.holding, quantity: held.toString(), shares: held.toNumber(), averageCost: knownShares.isZero() ? 0 : cost.div(knownShares).toNumber(), costBasis, basis, price, priceDate: at?.priceDate, value, estimated,
    unrealised, unrealisedRatio: costBasis > 0 && priced ? unrealised / costBasis : null, realised: s.reported, realisedComplete: s.realisedComplete,
  }
}

/** Shares, average cost, value and gains per holding at a date. Includes sold-out holdings. */
export const positions = (data: LedgerData, date: ISODate, accountId?: string): Position[] =>
  [...investmentBook(data, date).holdings.values()].filter((s) => !accountId || s.holding.accountId === accountId).map((s) => position(s, date))

/** The shares still held at a date, grouped by when they arrived, oldest first. */
export const openLots = (data: LedgerData, holdingId: string, date: ISODate): OpenLot[] => {
  const s = investmentBook(data, date).holdings.get(holdingId)
  if (!s) return []
  const price = valueAt(valueSteps(s), date)?.price
  const values = allocate(s.lots.map((l) => l.quantity.times(price ?? 0)))
  const costs = allocate(s.lots.map((l) => l.cost ?? new Dec(0)))
  return s.lots.map((l, i) => ({
    key: `${l.activityId}-${i}`, activityId: l.activityId, ...(l.acquired ? { acquired: l.acquired } : {}), arrived: l.arrived, quantity: l.quantity.toString(), value: values[i],
    cost: l.cost ? costs[i] : null, gain: l.cost && price ? values[i] - costs[i] : null, term: termOf(l, date),
  }))
}

export interface Slice { key: string; label: string; value: Cents; share: number }
const CLASS_LABEL: Record<AssetClass, string> = {
  'us-stock': 'US stocks', 'intl-stock': 'International stocks', bond: 'Bonds', crypto: 'Crypto', cash: 'Cash', 'real-estate': 'Real estate', other: 'Other',
}

export interface Portfolio {
  positions: Position[]
  /** Holdings only. */
  holdingsValue: Cents
  /** Uninvested cash in investment accounts. */
  cash: Cents
  /** Holdings + cash; equals the investment accounts' part of net worth. */
  total: Cents
  costBasis: Cents
  unrealised: Cents
  realised: Cents
  /** Whether costBasis and unrealised cover everything held. */
  basis: BasisStatus
  realisedComplete: boolean
  allocation: { byClass: Slice[]; byHolding: Slice[]; byAccount: Slice[] }
}

const slices = (rows: { key: string; label: string; value: Cents }[]): Slice[] => {
  const map = new Map<string, { key: string; label: string; value: Cents }>()
  for (const r of rows) {
    const s = map.get(r.key)
    if (s) s.value += r.value
    else map.set(r.key, { ...r })
  }
  const list = [...map.values()].filter((s) => s.value > 0).sort((a, b) => b.value - a.value)
  const total = list.reduce((s, x) => s + x.value, 0)
  return list.map((s) => ({ ...s, share: s.value / total }))
}

/** Whole portfolio, or one investment account, at a date. Allocation includes uninvested cash. */
export const portfolio = (data: LedgerData, date: ISODate, accountId?: string): Portfolio => {
  const values = valuesAt(data, [date])[0]
  const accounts = data.accounts.map((a, i) => ({ a, value: values[i] })).filter(({ a }) => (accountId ? a.id === accountId : a.kind === 'investment'))
  const ids = new Set(accounts.map(({ a }) => a.id))
  const list = positions(data, date).filter((p) => ids.has(p.holding.accountId))
  const sum = (f: (p: Position) => Cents) => list.reduce((s, p) => s + f(p), 0)
  const total = accounts.reduce((s, x) => s + x.value, 0)
  const holdingsValue = sum((p) => p.value)
  const cash = total - holdingsValue
  const held = list.filter((p) => p.shares)
  const cashRow = { key: 'cash', label: 'Cash', value: cash }
  return {
    positions: list, holdingsValue, cash, total, costBasis: sum((p) => p.costBasis), unrealised: sum((p) => p.unrealised), realised: sum((p) => p.realised),
    basis: held.every((p) => p.basis === 'known') ? 'known' : held.every((p) => p.basis === 'unknown') ? 'unknown' : 'partial', realisedComplete: list.every((p) => p.realisedComplete),
    allocation: {
      byClass: slices([...list.map((p) => ({ key: p.holding.assetClass as string, label: CLASS_LABEL[p.holding.assetClass], value: p.value })), cashRow]),
      byHolding: slices([...list.map((p) => ({ key: p.holding.id, label: p.holding.symbol || p.holding.name, value: p.value })), cashRow]),
      byAccount: slices(accounts.map(({ a, value }) => ({ key: a.id, label: a.name, value }))),
    },
  }
}

interface Flow { date: ISODate; amount: Cents; /** Valued at a price from a later day. */ estimated?: boolean; /** Came into view without a history. */ entered?: boolean }
/**
 * What moved in or out of the chosen investment accounts from outside: opening balances, transfers, contributions,
 * distributions, and shares that arrived or left. Shares count at their cost if they were already owned, and otherwise
 * at what they were worth that day, or at the first known price after it.
 */
const externalFlows = (data: LedgerData, ids: string[]): Flow[] => {
  const book = investmentBook(data)
  const at = (e: Entry) => {
    const s = e.holdingId ? book.holdings.get(e.holdingId) : undefined
    return s && e.quantity ? valueAt(valueSteps(s), e.date) : undefined
  }
  // Shares that never had a price count as nothing here, as they do in the value.
  const worth = (e: Entry): Cents => { const price = at(e)?.price; return price ? toCents(e.quantity!.times(price)) : 0 }
  const flow = (e: Entry): Cents => {
    switch (e.kind) {
      case 'buy': return e.cash || !e.quantity ? 0 : e.cost ?? worth(e)
      case 'contribution': return e.cash + (e.quantity ? e.cost ?? worth(e) : 0)
      case 'transfer-in': return e.cash + worth(e)
      case 'transfer-out': case 'distribution': return e.cash - worth(e)
      default: return 0
    }
  }
  return [
    ...bookRows(book).filter((e) => ids.includes(e.accountId)).map((e) => ({ date: e.date, amount: flow(e), estimated: !!at(e)?.estimated, entered: isPosition(e.id) })),
    ...data.accounts.filter((a) => ids.includes(a.id)).map((a) => ({ date: a.openingDate, amount: a.openingBalance })),
    ...data.transactions.filter((t) => t.type === 'transfer').map((t) => ({ date: t.date, amount: ids.reduce((s, id) => s + txEffect(t, id), 0) })),
  ].filter((f) => f.amount)
}
const investmentIds = (data: LedgerData, accountId?: string) =>
  accountId ? [accountId] : data.accounts.filter((a) => a.kind === 'investment').map((a) => a.id)

interface InvestmentValue { value: Cents; estimated?: true }
const investmentValues = (data: LedgerData, ids: string[], dates: ISODate[]): InvestmentValue[] => {
  const use = data.accounts.map((a) => ids.includes(a.id))
  return worthAt(data, dates).map((w) => ({
    value: w.values.reduce((s, x, i) => s + (use[i] ? x : 0), 0),
    ...(w.estimated.some((e, i) => e && use[i]) ? { estimated: true as const } : {}),
  }))
}

export const investmentGain = (a: InvestmentValue, b: InvestmentValue, added: Cents, estimatedFlow: boolean): Cents | null =>
  a.estimated || b.estimated || estimatedFlow ? null : b.value - a.value - added

export interface InvestmentReturn {
  method: 'modified-dietz'
  /** Text to show beside the figure. */
  label: string
  /** Start used; later than requested when nothing was invested yet. */
  from: ISODate
  to: ISODate
  /** Null when an endpoint or a flow relies on an estimated price. */
  gain: Cents | null
  /** Null when no money was invested or the return is unknown. */
  ratio: number | null
  /** Only for periods over a year. */
  annualised: number | null
  /** Came into view during the period. It is not part of the gain. */
  tracked: Cents
  /** Why there is no return: some 'prices' are estimated, or something was first 'tracked' after the start. */
  unknown?: 'prices' | 'tracked'
  /** With 'prices': the first day from which every price is known. */
  knownFrom?: ISODate
}

/** The first day on which no price is estimated any more, looking at holdings that needed an estimate during the period. */
const pricesKnownFrom = (data: LedgerData, ids: string[], from: ISODate, to: ISODate): ISODate | undefined => {
  let last: ISODate | undefined
  for (const s of investmentBook(data).holdings.values()) {
    if (!ids.includes(s.holding.accountId)) continue
    const steps = valueSteps(s)
    steps.forEach((x, i) => {
      const until = steps[i + 1]?.date
      if (x.estimated && x.value && until && x.date <= to && until > from && (!last || until > last)) last = until
    })
  }
  return last
}

/**
 * Day-weighted (Modified Dietz) return. Transfers, opening balances, contributions and shares from elsewhere are money put in;
 * income and expenses recorded in the account, such as dividends and fees, are part of the return.
 */
export const investmentReturn = (data: LedgerData, from: ISODate, to: ISODate, accountId?: string): InvestmentReturn => {
  const ids = investmentIds(data, accountId)
  const before = addDays(from, -1)
  const [opening, closing] = investmentValues(data, ids, [before, to])
  const flows = externalFlows(data, ids).filter((f) => f.date >= from && f.date <= to)
  const start = opening.value || !flows.length ? from : flows.reduce((m, f) => (f.date < m ? f.date : m), to)
  const days = diffDays(start, to) + 1
  const gain = investmentGain(opening, closing, flows.reduce((s, f) => s + f.amount, 0), flows.some((f) => f.estimated))
  const base = opening.value + flows.reduce((s, f) => s + (f.amount * (diffDays(f.date, to) + 1)) / days, 0)
  // Day-weighting would divide by next to nothing for shares that came into view late in the period.
  const unknown = gain === null ? 'prices' as const
    : flows.some((f) => f.entered && (opening.value || f.date > start)) ? 'tracked' as const : undefined
  const ratio = base > 0 && gain !== null && !unknown ? gain / base : null
  const since = opening.value ? before : start
  const knownFrom = unknown === 'prices' ? pricesKnownFrom(data, ids, before, to) : undefined
  return {
    method: 'modified-dietz', label: 'Day-weighted return (Modified Dietz)', from: start, to, gain, ratio,
    annualised: ratio !== null && ratio > -1 && days > 365 ? (1 + ratio) ** (365 / days) - 1 : null,
    tracked: trackedValues(data).reduce((s, t) => s + (ids.includes(t.accountId) && t.date > since && t.date <= to ? t.amount : 0), 0),
    ...(unknown ? { unknown } : {}), ...(knownFrom ? { knownFrom } : {}),
  }
}

/** Contributions are cumulative, but estimatedFlow only covers flows since the previous point. */
export const investmentSeries = (
  data: LedgerData, from: ISODate, to: ISODate, step: Step = 'day', accountId?: string,
) => {
  const ids = investmentIds(data, accountId)
  const flows = externalFlows(data, ids).sort(byDate)
  const dates = sampleDates(from, to, step)
  let i = 0
  let contributed = 0
  return investmentValues(data, ids, dates).map((w, k) => {
    let estimatedFlow = false
    for (; i < flows.length && flows[i].date <= dates[k]; i++) {
      contributed += flows[i].amount
      if (flows[i].estimated) estimatedFlow = true
    }
    return { ...w, date: dates[k], contributed, estimatedFlow }
  })
}

/* Gains, income and fees */

const inRange = (from: ISODate, to: ISODate, ids: string[]) => (r: { date: ISODate; accountId: string }) => r.date >= from && r.date <= to && ids.includes(r.accountId)

export interface GainsReport {
  disposals: Disposal[]
  /** Gains whose cost is known, by how long the shares were held. */
  gains: { short: Cents; long: Cents; unknown: Cents; total: Cents }
  /** Money received for shares whose cost is unknown, so the gain on it is unknown too. */
  unknownProceeds: Cents
  complete: boolean
  income: InvestmentIncome[]
  dividends: Cents
  /** The part of the dividends that bought more shares. */
  reinvested: Cents
  interest: Cents
  /** Income entries in these accounts that say neither dividend nor interest. */
  otherIncome: Cents
  /** Charges, including those inside purchases and sales, which have already lowered the gains. */
  fees: Cents
  tradingFees: Cents
  issues: Issue[]
}
/**
 * Realised gains, investment income and fees in a period. Income recorded as an ordinary transaction counts when its
 * classification or category says dividend or interest. An event must be recorded once, as an activity or as a transaction.
 */
export const gainsReport = (data: LedgerData, from: ISODate, to: ISODate, accountId?: string): GainsReport => {
  const ids = investmentIds(data, accountId)
  const within = inRange(from, to, ids)
  const book = investmentBook(data, to)
  const disposals = book.disposals.filter(within)
  const gains = { short: 0, long: 0, unknown: 0, total: 0 }
  let unknownProceeds = 0
  for (const p of disposals.flatMap((d) => d.parts)) {
    if (p.gain === null) unknownProceeds += p.proceeds ?? 0
    else { gains[p.term] += p.gain; gains.total += p.gain }
  }
  const income = book.income.filter(within)
  let otherIncome = 0
  let fees = 0
  for (const t of data.transactions) {
    if (!within(t)) continue
    if (t.type === 'expense' && t.classification === 'fee') fees += t.amount
    if (t.type !== 'income' || t.classification === 'contribution') continue
    const kind = t.classification === 'dividend' || t.categoryId === 'dividends' ? 'dividend' : t.classification === 'interest' || t.categoryId === 'interest-income' ? 'interest' : null
    if (kind) income.push({ id: t.id, date: t.date, accountId: t.accountId, kind, reinvested: false, amount: t.amount })
    else otherIncome += t.amount
  }
  const total = (kind: InvestmentIncome['kind']) => income.reduce((s, i) => (i.kind === kind ? s + i.amount : s), 0)
  const rows = bookRows(book).filter(within)
  const tradingFees = rows.reduce((s, e) => (e.kind === 'fee' ? s : s + e.fee), 0)
  fees += tradingFees + rows.reduce((s, e) => (e.kind === 'fee' ? s + feeAmount(e) : s), 0)
  return {
    disposals, gains, unknownProceeds, complete: disposals.every((d) => d.complete), income: income.sort(byDate),
    dividends: total('dividend'), reinvested: income.reduce((s, i) => (i.reinvested ? s + i.amount : s), 0), interest: total('interest'), otherIncome, fees, tradingFees,
    issues: book.issues.filter((i) => ids.includes(i.accountId)),
  }
}
/** What a 'fee' row cost, in cash or in shares given up. */
export const feeAmount = (e: Entry): Cents => -e.cash || (e.quantity && e.price ? toCents(e.quantity.times(e.price)) : 0)

export interface CashDuplicate { entry: Entry; transactionId: string }
/**
 * Activities that also seem to be recorded as an ordinary transaction, which counts the money twice: the same amount
 * in the same account within three days. Only a suggestion, because two real events can look alike.
 */
export const cashDuplicates = (data: LedgerData, accountId?: string): CashDuplicate[] => {
  const used = new Set<string>()
  const ids = new Set(investmentIds(data, accountId))
  const buckets = new Map<string, number[]>()
  const key = (id: string, amount: Cents, date: ISODate) => `${id}:${amount}:${date}`
  // Store indices backwards so the earliest unused transaction is at the end of each stack.
  for (let i = data.transactions.length - 1; i >= 0; i--) {
    const t = data.transactions[i]
    for (const id of [t.accountId, t.toAccountId]) {
      if (!id || !ids.has(id)) continue
      const amount = txEffect(t, id)
      if (!amount) continue
      const k = key(id, amount, t.date)
      const bucket = buckets.get(k)
      if (bucket) bucket.push(i)
      else buckets.set(k, [i])
    }
  }
  const first = (id: string, amount: Cents, date: ISODate) => {
    const bucket = buckets.get(key(id, amount, date))
    // A transfer may already have matched on its other side.
    while (bucket?.length && used.has(data.transactions[bucket.at(-1)!].id)) bucket.pop()
    return bucket?.at(-1) ?? Infinity
  }
  return bookRows(investmentBook(data)).filter((e) => ids.has(e.accountId)).flatMap((entry) => {
    const amount = entry.cash || (entry.kind === 'reinvest' ? entry.cost ?? 0 : 0)
    if (!amount) return []
    const at = (offset: number) => first(entry.accountId, amount, offset ? addDays(entry.date, offset) : entry.date)
    let index = at(0)
    for (let days = 1; index === Infinity && days <= 3; days++) index = Math.min(at(-days), at(days))
    if (index === Infinity) return []
    const transactionId = data.transactions[index].id
    used.add(transactionId)
    return [{ entry, transactionId }]
  })
}
