import { addDays, addMonths, addMonthsToMonth, diffDays, monthEnd, monthOf, monthRange, monthStart } from '@/core/dates'
import type { Cents, ISODate, ISOMonth, LedgerData, Transaction } from '@/core/types'

/** All conditions must hold. Empty or missing lists do not restrict. Dates are inclusive. */
export interface Filter {
  from?: ISODate
  to?: ISODate
  accountIds?: string[]
  /** null matches uncategorised. Applied to split lines, not whole transactions. */
  categoryIds?: (string | null)[]
  /** Matches transactions carrying any of these tags. */
  tags?: string[]
  /** Case-insensitive exact merchant. */
  payee?: string
}

/** One categorised part of an income or expense transaction. Refunds have a negative amount. */
export interface Line {
  tx: Transaction
  date: ISODate
  type: 'expense' | 'income'
  categoryId: string | null
  amount: Cents
  payee: string
}

/** The name as typed, ignoring case and spacing, for grouping by payee. merchantKey in core/text also ignores codes and store numbers. */
export const payeeKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** Middle value, or the mean of the two middle values; 0 when empty. */
export const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0
}

/** Date of the first transaction, or today when there is none before it. */
export const firstTransactionDate = (data: LedgerData, today: ISODate): ISODate => data.transactions.reduce((m, t) => (t.date < m ? t.date : m), today)

/** Expands transactions into lines: one per split, none for transfers. */
export const lines = (data: LedgerData, f: Filter = {}): Line[] => {
  const accounts = f.accountIds?.length ? new Set(f.accountIds) : null
  const cats = f.categoryIds?.length ? new Set(f.categoryIds) : null
  const tags = f.tags?.length ? new Set(f.tags) : null
  const payee = f.payee === undefined ? null : payeeKey(f.payee)
  const out: Line[] = []
  for (const tx of data.transactions) {
    if (tx.type === 'transfer' || (f.from && tx.date < f.from) || (f.to && tx.date > f.to)) continue
    if (accounts && !accounts.has(tx.accountId)) continue
    if (tags && !tx.tags.some((t) => tags.has(t))) continue
    if (payee !== null && payeeKey(tx.payee) !== payee) continue
    const rows = tx.splits?.length ? tx.splits : [{ categoryId: tx.categoryId, amount: tx.amount }]
    for (const s of rows) {
      const categoryId = s.categoryId || null
      if (!cats || cats.has(categoryId)) out.push({ tx, date: tx.date, type: tx.type, categoryId, amount: s.amount, payee: tx.payee })
    }
  }
  return out
}

/** (income − expenses) ÷ income, or null when there is no income to compare with. */
export const savingsRate = (income: Cents, expenses: Cents): number | null => (income > 0 ? (income - expenses) / income : null)

export interface Summary { income: Cents; expenses: Cents; net: Cents; savingsRate: number | null }
const summarise = (rows: Line[]): Summary => {
  let income = 0
  let expenses = 0
  for (const l of rows) if (l.type === 'income') income += l.amount
  else expenses += l.amount
  return { income, expenses, net: income - expenses, savingsRate: savingsRate(income, expenses) }
}

/** Income, expenses (net of refunds) and savings rate. Transfers never count. */
export const summary = (data: LedgerData, filter: Filter = {}): Summary => summarise(lines(data, filter))

export interface Group {
  amount: Cents
  /** Number of transactions. */
  count: number
  /** Share of the positive total, 0 to 1. */
  share: number
}
export interface CategoryGroup extends Group { categoryId: string | null; name: string }
export interface MerchantGroup extends Group { payee: string; lastDate: ISODate }

const group = (rows: Line[], keyOf: (l: Line) => string) => {
  const map = new Map<string, { amount: Cents; ids: Set<string>; last: Line }>()
  for (const l of rows) {
    const k = keyOf(l)
    const g = map.get(k)
    if (!g) map.set(k, { amount: l.amount, ids: new Set([l.tx.id]), last: l })
    else {
      g.amount += l.amount
      g.ids.add(l.tx.id)
      if (l.date >= g.last.date) g.last = l
    }
  }
  const total = [...map.values()].reduce((s, g) => s + Math.max(0, g.amount), 0)
  return [...map.values()]
    .map((g) => ({ last: g.last, amount: g.amount, count: g.ids.size, share: total ? Math.max(0, g.amount) / total : 0 }))
    .sort((a, b) => b.amount - a.amount)
}

/** Totals per category, largest first, counting split lines. */
export const byCategory = (data: LedgerData, filter: Filter = {}, type: Line['type'] = 'expense'): CategoryGroup[] => {
  const names = new Map(data.categories.map((c) => [c.id, c.name]))
  return group(lines(data, filter).filter((l) => l.type === type), (l) => l.categoryId ?? '').map(({ last, ...g }) => ({
    ...g, categoryId: last.categoryId, name: last.categoryId === null ? 'Uncategorised' : names.get(last.categoryId) ?? 'Deleted category',
  }))
}

/** Totals per merchant, largest first, ignoring letter case and spacing. */
export const byMerchant = (data: LedgerData, filter: Filter = {}, type: Line['type'] = 'expense'): MerchantGroup[] =>
  group(lines(data, filter).filter((l) => l.type === type), (l) => payeeKey(l.payee)).map(({ last, ...g }) => ({
    ...g, payee: last.payee.trim() || 'No merchant', lastDate: last.date,
  }))

const bucket = (rows: Line[], keyOf: (l: Line) => string) => {
  const map = new Map<string, Line[]>()
  for (const l of rows) {
    const k = keyOf(l)
    const list = map.get(k)
    if (list) list.push(l)
    else map.set(k, [l])
  }
  return map
}
const span = (rows: Line[], f: Filter): [ISODate, ISODate] | null => {
  if (!rows.length && !(f.from && f.to)) return null
  let lo = f.from ?? rows[0].date
  let hi = f.to ?? rows[0].date
  for (const l of rows) {
    if (l.date < lo) lo = l.date
    if (l.date > hi) hi = l.date
  }
  return [lo, hi]
}

export interface MonthSummary extends Summary { month: ISOMonth }
/** Summary per calendar month, including months with no activity. */
export const byMonth = (data: LedgerData, filter: Filter = {}): MonthSummary[] => {
  const rows = lines(data, filter)
  const s = span(rows, filter)
  const map = bucket(rows, (l) => monthOf(l.date))
  return s ? monthRange(monthOf(s[0]), monthOf(s[1])).map((month) => ({ month, ...summarise(map.get(month) ?? []) })) : []
}

export interface DaySummary { date: ISODate; income: Cents; expenses: Cents; net: Cents }
/** Totals per day, including quiet days. */
export const byDay = (data: LedgerData, filter: Filter = {}): DaySummary[] => {
  const rows = lines(data, filter)
  const s = span(rows, filter)
  if (!s) return []
  const map = bucket(rows, (l) => l.date)
  return Array.from({ length: Math.max(0, diffDays(s[0], s[1]) + 1) }, (_, i) => {
    const date = addDays(s[0], i)
    const { income, expenses, net } = summarise(map.get(date) ?? [])
    return { date, income, expenses, net }
  })
}

/** The equal-length range just before; whole calendar months map to the same number of whole months. */
export const previousRange = (from: ISODate, to: ISODate): { from: ISODate; to: ISODate } => {
  const a = monthOf(from)
  const b = monthOf(to)
  if (from === monthStart(a) && to === monthEnd(b)) {
    const n = monthRange(a, b).length
    return { from: monthStart(addMonthsToMonth(a, -n)), to: monthEnd(addMonthsToMonth(a, -1)) }
  }
  return { from: addDays(from, -(diffDays(from, to) + 1)), to: addDays(from, -1) }
}

/** (now − before) ÷ |before|, or null when there is nothing to compare with. */
export const changeRatio = (now: Cents, before: Cents): number | null => (before ? (now - before) / Math.abs(before) : null)

export interface MonthToDate {
  current: Summary
  /** Last month up to the same day, clamped to its length. */
  previous: Summary
  previousTo: ISODate
  incomeChange: number | null
  expensesChange: number | null
}
/** This month so far against last month up to the same day. */
export const monthToDate = (data: LedgerData, today: ISODate, filter: Omit<Filter, 'from' | 'to'> = {}): MonthToDate => {
  const previousTo = addMonths(today, -1)
  const current = summary(data, { ...filter, from: monthStart(monthOf(today)), to: today })
  const previous = summary(data, { ...filter, from: monthStart(monthOf(previousTo)), to: previousTo })
  return {
    current, previous, previousTo,
    incomeChange: changeRatio(current.income, previous.income),
    expensesChange: changeRatio(current.expenses, previous.expenses),
  }
}
