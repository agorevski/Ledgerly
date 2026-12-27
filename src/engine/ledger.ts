import { addDays, monthEnd, monthOf, monthRange } from '@/core/dates'
import type { Account, AccountKind, Cents, ISODate, LedgerData, Trade, Transaction } from '@/core/types'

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

/** Oldest first; ties resolve by creation time, then id. */
export const compareTx = (a: Transaction, b: Transaction) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export interface EffectiveTrade { trade: Trade; date: ISODate; /** Signed. */ shares: number; /** Signed account cash; 0 for shares already owned. */ cash: Cents
  /** What a buy adds to the cost basis, fee included. 0 for sells. */
  cost: Cents
}

/** Trades per holding, oldest first (buys before sells on one day). Sells are capped at the shares held. */
export const effectiveTrades = (data: LedgerData): Map<string, EffectiveTrade[]> => {
  const out = new Map<string, EffectiveTrade[]>()
  const held = new Map<string, number>()
  const rank = (t: Trade) => t.date + (t.kind === 'buy' ? '0' : '1')
  for (const t of [...data.trades].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))) {
    const have = held.get(t.holdingId) ?? 0
    const n = t.kind === 'buy' ? t.shares : Math.min(t.shares, have)
    if (n <= 0) continue
    const left = have + (t.kind === 'buy' ? n : -n)
    held.set(t.holdingId, left < 1e-9 ? 0 : left)
    const gross = Math.round(n * t.price)
    const cost = t.kind === 'buy' ? gross + t.fee : 0
    const row = { trade: t, date: t.date, shares: t.kind === 'buy' ? n : -n, cash: t.kind === 'sell' ? gross - t.fee : t.alreadyOwned ? 0 : -cost, cost }
    const list = out.get(t.holdingId)
    if (list) list.push(row)
    else out.set(t.holdingId, [row])
  }
  return out
}

/** The first day the matching accounts are worth anything: when they were opened, or when shares already owned were bought. */
export const trackedFrom = (data: LedgerData, match: (a: Account) => boolean = () => true): ISODate | undefined => {
  const accounts = data.accounts.filter(match)
  const ids = new Set(accounts.map((a) => a.id))
  const holdings = new Set(data.holdings.filter((h) => ids.has(h.accountId)).map((h) => h.id))
  const dates = [...accounts.map((a) => a.openingDate), ...data.trades.filter((t) => t.kind === 'buy' && t.alreadyOwned && holdings.has(t.holdingId)).map((t) => t.date)]
  return dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : undefined
}

const byDate = <T extends { date: ISODate }>(rows: T[]) => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

/**
 * Value of every account (in data.accounts order) at each date, in one sweep. Dates must ascend.
 * This is the single source for balances and net worth, so all figures agree.
 */
export const valuesAt = (data: LedgerData, dates: ISODate[]): Cents[][] => {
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
  const trades = effectiveTrades(data)
  const holdings = data.holdings.flatMap((h) => {
    const i = index.get(h.accountId)
    if (i === undefined) return []
    const list = trades.get(h.id) ?? []
    for (const t of list) add(t.date, h.accountId, t.cash)
    return [{ i, list, prices: byDate(h.prices), t: 0, p: 0, shares: 0, price: 0 }]
  })
  const assets = data.accounts.flatMap((a, i) =>
    a.kind === 'asset' && a.valuations?.length ? [{ i, rows: byDate(a.valuations), n: 0 }] : [])
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  let e = 0
  return dates.map((d) => {
    for (; e < events.length && events[e].date <= d; e++) cash[events[e].i] += events[e].v
    const out = [...cash]
    for (const h of holdings) {
      for (; h.t < h.list.length && h.list[h.t].date <= d; h.t++) {
        h.shares += h.list[h.t].shares
        if (Math.abs(h.shares) < 1e-9) h.shares = 0
        if (!h.p) h.price = h.list[h.t].trade.price
      }
      for (; h.p < h.prices.length && h.prices[h.p].date <= d; h.p++) h.price = h.prices[h.p].price
      out[h.i] += Math.round(h.shares * h.price)
    }
    for (const a of assets) {
      while (a.n < a.rows.length && a.rows[a.n].date <= d) a.n++
      if (a.n) out[a.i] = a.rows[a.n - 1].value
    }
    return out
  })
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
  /** Exactly one of tx and trade is set. Trades only appear for investment accounts. */
  tx?: Transaction
  trade?: Trade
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
  const mine = new Set(data.holdings.filter((h) => h.accountId === accountId).map((h) => h.id))
  if (mine.size) {
    for (const [id, list] of effectiveTrades(data))
      if (mine.has(id)) rows.push(...list.map((t) => ({ id: t.trade.id, date: t.date, trade: t.trade, effect: t.cash })))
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
}
const toPoint = (date: ISODate, values: Cents[]): NetWorthPoint => {
  let assets = 0
  let liabilities = 0
  for (const v of values) if (v > 0) assets += v
  else liabilities -= v
  return { date, assets, liabilities, net: assets - liabilities }
}

/** Net worth at a date, across every account including archived ones. */
export const netWorth = (data: LedgerData, date: ISODate): NetWorthPoint => toPoint(date, valuesAt(data, [date])[0])

/** Net worth over time, computed in one pass. */
export const netWorthSeries = (data: LedgerData, from: ISODate, to: ISODate, step: Step = 'day'): NetWorthPoint[] => {
  const dates = sampleDates(from, to, step)
  return valuesAt(data, dates).map((v, i) => toPoint(dates[i], v))
}

/** Combined value over time of the accounts that match, e.g. one account or one kind. */
export const accountSeries = (
  data: LedgerData, match: string | ((a: Account) => boolean), from: ISODate, to: ISODate, step: Step = 'day',
): { date: ISODate; value: Cents }[] => {
  const dates = sampleDates(from, to, step)
  const use = data.accounts.map((a) => (typeof match === 'string' ? a.id === match : match(a)))
  return valuesAt(data, dates).map((v, i) => ({ date: dates[i], value: v.reduce((s, x, j) => s + (use[j] ? x : 0), 0) }))
}
