import { addDays, diffDays, monthEnd, monthOf, monthRange } from '@/core/dates'
import type { Account, AccountKind, Category, Cents, ISODate, ISOMonth, LedgerData, Transaction } from '@/core/types'
import { investmentBook, isPosition, toCents, valueAt, valueSteps, type Book, type Entry } from './accounting'

export type Step = 'day' | 'week' | 'month'

/** Checking, savings and cash accounts make up liquid cash. */
export const isLiquid = (kind: AccountKind | undefined) => kind === 'checking' || kind === 'savings' || kind === 'cash'
export const isDebt = (kind: AccountKind | undefined) => kind === 'credit' || kind === 'loan'

/** Signed change a transaction makes to an account (0 when it does not touch it). */
export const txEffect = (tx: Pick<Transaction, 'type' | 'amount' | 'accountId' | 'toAccountId'>, accountId: string): Cents => {
  if (tx.type === 'transfer') return (tx.toAccountId === accountId ? tx.amount : 0) - (tx.accountId === accountId ? tx.amount : 0)
  if (tx.accountId !== accountId) return 0
  return tx.type === 'income' ? tx.amount : -tx.amount
}

/**
 * The row as an entry of `accountId` alone, in `category` or in none. Its effect on that account stays the same:
 * money in is income, or a negative expense, which is a refund.
 */
export const recategorise = (tx: Transaction, accountId: string, category: Pick<Category, 'id' | 'kind'> | undefined): Transaction => {
  const signed = txEffect(tx, accountId)
  const { categoryId: _c, splits: _s, toAccountId: _t, ...rest } = tx
  const type = category?.kind ?? (signed > 0 ? 'income' : 'expense')
  return { ...rest, type, amount: (type === 'income' ? signed : -signed) || 0, accountId, ...(category ? { categoryId: category.id } : {}) }
}

/** Oldest first; ties resolve by creation time, then id. */
export const compareTx = (a: Transaction, b: Transaction) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Everything in the book that counts, holding by holding, then cash-only activity. */
export const bookRows = (book: Book): Entry[] => [...[...book.holdings.values()].flatMap((s) => s.rows as Entry[]), ...book.loose]

/** Shares that came from outside, so no cash was spent on them here. */
export const arrivedFromOutside = (e: Entry) =>
  (e.kind === 'buy' && !e.cash) || e.kind === 'contribution' || (e.kind === 'transfer-in' && !!e.quantity)

/** The first day the matching accounts are worth anything: when they were opened, or when shares or contributions arrived before that. */
export const trackedFrom = (data: LedgerData, match: (a: Account) => boolean = () => true): ISODate | undefined => {
  const accounts = data.accounts.filter(match)
  const ids = new Set(accounts.map((a) => a.id))
  const dates = [...accounts.map((a) => a.openingDate), ...bookRows(investmentBook(data)).filter((e) => ids.has(e.accountId) && arrivedFromOutside(e)).map((e) => e.date)]
  return dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : undefined
}

const byDate = <T extends { date: ISODate }>(rows: T[]) => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

export interface Worth {
  /** In data.accounts order. */
  values: Cents[]
  /** For each account, whether some of its value rests on a price that was not known on that day. */
  estimated: boolean[]
}
/**
 * Value of every account at each date, in one sweep. Dates must ascend.
 * This is the single source for balances and net worth, so all figures agree.
 */
export const worthAt = (data: LedgerData, dates: ISODate[]): Worth[] => {
  const index = new Map(data.accounts.map((a, i) => [a.id, i]))
  const cash = data.accounts.map(() => 0)
  const events: { date: ISODate; i: number; v: Cents }[] = []
  const add = (date: ISODate, id: string | undefined, v: Cents) => {
    const i = id === undefined ? undefined : index.get(id)
    if (i !== undefined && v) events.push({ date, i, v })
  }
  for (const a of data.accounts) add(a.openingDate, a.id, a.openingBalance)
  for (const t of data.transactions) {
    add(t.date, t.accountId, t.type === 'income' ? t.amount : -t.amount)
    if (t.type === 'transfer') add(t.date, t.toAccountId, t.amount)
  }
  const book = investmentBook(data)
  for (const e of bookRows(book)) add(e.date, e.accountId, e.cash)
  const holdings = [...book.holdings.values()].flatMap((s) => {
    const i = index.get(s.holding.accountId)
    return i === undefined ? [] : [{ i, steps: valueSteps(s), n: 0 }]
  })
  const assets = data.accounts.flatMap((a, i) =>
    a.kind === 'asset' && a.valuations?.length ? [{ i, rows: byDate(a.valuations), n: 0 }] : [])
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  let e = 0
  return dates.map((d) => {
    for (; e < events.length && events[e].date <= d; e++) cash[events[e].i] += events[e].v
    const out = [...cash]
    const estimated = cash.map(() => false)
    for (const h of holdings) {
      while (h.n < h.steps.length && h.steps[h.n].date <= d) h.n++
      if (!h.n) continue
      const step = h.steps[h.n - 1]
      out[h.i] += step.value
      if (step.estimated && step.value) estimated[h.i] = true
    }
    for (const a of assets) {
      while (a.n < a.rows.length && a.rows[a.n].date <= d) a.n++
      if (a.n) out[a.i] = a.rows[a.n - 1].value
    }
    return { values: out, estimated }
  })
}
export const valuesAt = (data: LedgerData, dates: ISODate[]): Cents[][] => worthAt(data, dates).map((w) => w.values)

export interface Tracked { date: ISODate; accountId: string; amount: Cents }
/**
 * Value that came into view without a record of how it arose: what an account held when it was added, shares that were
 * already owned or that only a statement shows, and shares moved in from elsewhere. Negative for debts and for shares
 * that left the same way. None of it is growth. Shares moved between two tracked accounts cancel out.
 */
export const trackedValues = (data: LedgerData): Tracked[] => {
  const openings = data.accounts.flatMap((a): Tracked[] => {
    const [first] = a.kind === 'asset' ? byDate(a.valuations ?? []) : []
    if (first && (first.date <= a.openingDate || !a.openingBalance)) return [{ date: first.date, accountId: a.id, amount: first.value }]
    return [{ date: a.openingDate, accountId: a.id, amount: a.openingBalance }]
  })
  const shares = [...investmentBook(data).holdings.values()].flatMap((s) => {
    const steps = valueSteps(s)
    return s.rows.flatMap((e): Tracked[] => {
      const entered = e.kind === 'transfer-in' || e.kind === 'transfer-out' || (e.kind === 'buy' && !e.cash) || isPosition(e.id)
      const price = entered && !e.shares.isZero() && valueAt(steps, e.date)?.price
      return price ? [{ date: e.date, accountId: e.accountId, amount: toCents(e.held.times(price)) - toCents(e.held.minus(e.shares).times(price)) }] : []
    })
  })
  return [...openings, ...shares].filter((t) => t.amount)
}

export interface Changed {
  start: Cents
  end: Cents
  /** Came into view during the period, which is not growth. */
  tracked: Cents
  /** What really changed: end − start − tracked. */
  change: Cents
  /** Prices at the start or the end were not known, so the nearest known ones are used. */
  estimated: boolean
}
export interface WorthChange extends Changed {
  /** In data.accounts order. */
  accounts: Changed[]
  /** The parts of `change` in what is owned and in what is owed: change = assets − liabilities. */
  assets: Cents
  liabilities: Cents
}
/** How net worth changed from the end of one day to the end of another, apart from what is newly tracked. */
export const worthChange = (data: LedgerData, from: ISODate, to: ISODate): WorthChange => {
  const [a, b] = worthAt(data, [from, to])
  const tracked = new Map<string, Cents>()
  for (const t of trackedValues(data)) if (t.date > from && t.date <= to) tracked.set(t.accountId, (tracked.get(t.accountId) ?? 0) + t.amount)
  const accounts = data.accounts.map((x, i): Changed => {
    const [start, end, entered] = [a.values[i], b.values[i], tracked.get(x.id) ?? 0]
    return { start, end, tracked: entered, change: end - start - entered, estimated: a.estimated[i] || b.estimated[i] }
  })
  const sum = (f: (c: Changed) => Cents) => accounts.reduce((s, c) => s + f(c), 0)
  return {
    accounts, start: sum((c) => c.start), end: sum((c) => c.end), tracked: sum((c) => c.tracked), change: sum((c) => c.change), estimated: accounts.some((c) => c.estimated),
    assets: sum((c) => Math.max(0, c.end) - Math.max(0, c.start + c.tracked)), liabilities: sum((c) => Math.max(0, -c.end) - Math.max(0, -c.start - c.tracked)),
  }
}

/**
 * Every account's value at the end of a date, keyed by account id. Pending transactions count.
 * An asset is worth its latest valuation; until it has one, its opening balance plus transactions.
 */
export const balances = (data: LedgerData, date: ISODate): Record<string, Cents> => {
  const v = valuesAt(data, [date])[0]
  return Object.fromEntries(data.accounts.map((a, i) => [a.id, v[i]]))
}

/** One account's value at the end of a date. */
export const balanceAt = (data: LedgerData, accountId: string, date: ISODate): Cents => balances(data, date)[accountId] ?? 0

/** Opening balance plus cleared and reconciled transactions only, for reconciling against a statement. */
export const clearedBalance = (data: LedgerData, accountId: string, date: ISODate): Cents =>
  balanceAt({ ...data, transactions: data.transactions.filter((t) => t.status !== 'pending') }, accountId, date)

/** Checking + savings + cash at a date. */
export const liquidAt = (data: LedgerData, date: ISODate): Cents => {
  const b = balances(data, date)
  return data.accounts.reduce((s, a) => s + (isLiquid(a.kind) ? b[a.id] : 0), 0)
}

export interface RegisterRow {
  id: string
  date: ISODate
  /** Exactly one of tx and entry is set. Entries are trades and activities of investment accounts. */
  tx?: Transaction
  entry?: Entry
  effect: Cents
  /** Cash balance after this row. */
  balance: Cents
}

/** An account's rows, oldest first, with running balances. For investments the balance is the cash part. */
export const register = (data: LedgerData, accountId: string): RegisterRow[] => {
  const account = data.accounts.find((a) => a.id === accountId)
  const rows: Omit<RegisterRow, 'balance'>[] = data.transactions
    .filter((t) => t.accountId === accountId || (t.type === 'transfer' && t.toAccountId === accountId))
    .sort(compareTx)
    .map((tx) => ({ id: tx.id, date: tx.date, tx, effect: txEffect(tx, accountId) }))
  const entries = bookRows(investmentBook(data)).filter((e) => e.accountId === accountId)
  if (entries.length) {
    rows.push(...entries.map((entry) => ({ id: entry.id, date: entry.date, entry, effect: entry.cash })))
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  }
  let sum = 0
  return rows.map((r) => {
    sum += r.effect
    return { ...r, balance: sum + (account && r.date >= account.openingDate ? account.openingBalance : 0) }
  })
}

/** Dates to sample in a range, always starting on `from` and ending on `to`. Months sample at month end in between. */
export const sampleDates = (from: ISODate, to: ISODate, step: Step = 'day'): ISODate[] => {
  if (from > to) return []
  const out: ISODate[] = []
  if (step === 'month') {
    if (from < to) out.push(from)
    for (const m of monthRange(monthOf(from), monthOf(to))) if (monthEnd(m) > from && monthEnd(m) < to) out.push(monthEnd(m))
  } else for (let d = from; d < to; d = addDays(d, step === 'day' ? 1 : 7)) out.push(d)
  out.push(to)
  return out
}

export interface NetWorthPoint {
  date: ISODate
  /** Sum of accounts with a positive value. */
  assets: Cents
  /** Sum owed on accounts with a negative value, as a positive number. */
  liabilities: Cents
  /** assets − liabilities */
  net: Cents
  /** Some prices were not known on that day, so the nearest known ones are used. */
  estimated?: true
}
const mark = (estimated: boolean) => (estimated ? { estimated: true as const } : {})
const toPoint = (date: ISODate, { values, estimated }: Worth): NetWorthPoint => {
  let assets = 0
  let liabilities = 0
  for (const v of values) if (v > 0) assets += v
  else liabilities -= v
  return { date, assets, liabilities, net: assets - liabilities, ...mark(estimated.includes(true)) }
}

/** Net worth at a date, across every account including archived ones. */
export const netWorth = (data: LedgerData, date: ISODate): NetWorthPoint => toPoint(date, worthAt(data, [date])[0])

/** Net worth over time, computed in one pass. */
export const netWorthSeries = (data: LedgerData, from: ISODate, to: ISODate, step: Step = 'day'): NetWorthPoint[] => {
  const dates = sampleDates(from, to, step)
  return worthAt(data, dates).map((w, i) => toPoint(dates[i], w))
}

/** Days for short ranges, weeks up to two years or so, then months. */
export const stepFor = (from: ISODate, to: ISODate): Step => {
  const days = diffDays(from, to)
  return days <= 120 ? 'day' : days <= 800 ? 'week' : 'month'
}

/**
 * First date to chart and compare from: the close of the day before the range, so that the first day's
 * activity counts as change, but never before the accounts have any history.
 */
export const baseDate = (data: LedgerData, start: ISODate, end: ISODate, match: (a: Account) => boolean = () => true): ISODate => {
  const ids = new Set(data.accounts.filter(match).map((a) => a.id))
  let first = end
  const tracked = trackedFrom(data, match)
  if (tracked && tracked < first) first = tracked
  for (const t of data.transactions) if (t.date < first && (ids.has(t.accountId) || (t.toAccountId && ids.has(t.toAccountId)))) first = t.date
  const before = addDays(start, -1)
  return before > first ? before : first
}

export interface WorthMonth extends NetWorthPoint {
  month: ISOMonth
  /** Came into view during the month, which is not growth. */
  tracked: Cents
  /** net − the previous month's net − tracked. The first month is measured from `start`. */
  change: Cents
}
/**
 * Net worth at the end of each month from `from` to `to`, the last one ending on `to`, and how it changed.
 * Measuring starts on baseDate, so months before there is any history are left out and opening balances are not growth.
 */
export const netWorthMonths = (data: LedgerData, from: ISODate, to: ISODate): { start: NetWorthPoint; months: WorthMonth[] } => {
  const startDate = baseDate(data, from, to)
  const ends = monthRange(monthOf(from), monthOf(to)).map((m) => [m, monthEnd(m) < to ? monthEnd(m) : to] as const).filter(([, d]) => d >= startDate)
  const [first, ...worths] = worthAt(data, [startDate, ...ends.map(([, d]) => d)])
  const start = toPoint(startDate, first)
  const ids = new Set(data.accounts.map((a) => a.id))
  const entered = trackedValues(data).filter((t) => ids.has(t.accountId))
  let before = start
  const months = ends.map(([month, date], i): WorthMonth => {
    const p = toPoint(date, worths[i])
    const tracked = entered.reduce((s, t) => s + (t.date > before.date && t.date <= p.date ? t.amount : 0), 0)
    const row = { ...p, month, tracked, change: p.net - before.net - tracked }
    before = p
    return row
  })
  return { start, months }
}

/** Combined value over time of the accounts that match, e.g. one account or one kind. */
export const accountSeries = (
  data: LedgerData, match: string | ((a: Account) => boolean), from: ISODate, to: ISODate, step: Step = 'day',
): { date: ISODate; value: Cents; estimated?: true }[] => {
  const dates = sampleDates(from, to, step)
  const use = data.accounts.map((a) => (typeof match === 'string' ? a.id === match : match(a)))
  return worthAt(data, dates).map((w, i) => ({ date: dates[i], value: w.values.reduce((s, x, j) => s + (use[j] ? x : 0), 0), ...mark(w.estimated.some((e, j) => e && use[j])) }))
}
