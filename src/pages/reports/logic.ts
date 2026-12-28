import { addDays, addMonths, addMonthsToMonth, diffDays, fmtDate, fmtDay, fmtMonth, fmtMonthShort, fmtMonthYear, monthEnd, monthOf, monthRange, monthStart, monthsBetween, parts, weekday } from '@/core/dates'
import type { Account, AccountKind, Cents, ISODate, ISOMonth, LedgerData, Transaction } from '@/core/types'
import {
  byCategory, byDay, byMerchant, byMonth, investmentReturn, investmentSeries, isDebt, isLiquid, lines, netWorth, netWorthSeries, payeeKey, previousRange, savingsRate, summary, trackedFrom, trackedValues, txEffect, valuesAt, worthChange, type Changed, type WorthChange,
  type CategoryGroup, type Filter, type MerchantGroup, type MonthSummary, type NetWorthPoint, type Summary,
} from '@/engine'
import { csvText } from '@/data/export/csv'

export interface Span { from: ISODate; to: ISODate }
export const fmtSpan = (s: Span) => (s.from === s.to ? fmtDate(s.from) : `${fmtDate(s.from)} to ${fmtDate(s.to)}`)

/* Comparison */

export interface Comparison extends Span {
  /** 'partial' and 'none' mean there is too little history for a fair comparison. */
  status: 'full' | 'partial' | 'none'
  first?: ISODate
}

/** History may start a few days into the earlier period, e.g. when the first purchase was on the 3rd. */
export const covered = (span: Span, first: ISODate | undefined): Comparison['status'] => {
  if (!first || first > span.to) return 'none'
  return first <= addDays(span.from, Math.min(7, Math.floor(diffDays(span.from, span.to) / 10))) ? 'full' : 'partial'
}

/**
 * A running period that starts on the 1st compares with the same days one period earlier (Dec 1 to 27 with Nov 1 to 27),
 * which is also what the dashboard does. Anything else uses the engine's previousRange.
 */
export const comparisonSpan = ({ from, to }: Span): Span => {
  const n = monthsBetween(monthOf(from), monthOf(to)) + 1
  return from === monthStart(monthOf(from)) && to !== monthEnd(monthOf(to))
    ? { from: addMonths(from, -n), to: addMonths(to, -n) }
    : previousRange(from, to)
}
export const comparison = (span: Span, first: ISODate | undefined): Comparison => {
  const before = comparisonSpan(span)
  return { ...before, status: covered(before, first), first }
}

/** Date of the first transaction, optionally in one account. */
export const firstActivity = (data: LedgerData, accountId?: string): ISODate | undefined => {
  let first: ISODate | undefined
  for (const t of data.transactions)
    if ((!accountId || t.accountId === accountId || t.toAccountId === accountId) && (!first || t.date < first)) first = t.date
  return first
}

/* Periods */

export interface Bucket extends Span { key: string; label: string; title: string }
export type BucketUnit = 'Day' | 'Week' | 'Month'

const months = ({ from, to }: Span): Bucket[] => {
  const list = monthRange(monthOf(from), monthOf(to))
  const short = list.length > 12 ? fmtMonthYear : fmtMonthShort
  return list.map((m) => ({
    key: m, label: short(m), title: fmtMonth(m), from: monthStart(m) < from ? from : monthStart(m), to: monthEnd(m) > to ? to : monthEnd(m),
  }))
}
/** Days for up to a month, weeks for up to two, otherwise months. Edges are clipped to the range. */
export const buckets = (span: Span, weekStart: 0 | 1, unit?: BucketUnit): { unit: BucketUnit; list: Bucket[] } => {
  const days = diffDays(span.from, span.to) + 1
  const by = unit ?? (days <= 31 ? 'Day' : days <= 62 ? 'Week' : 'Month')
  if (by === 'Month') return { unit: by, list: months(span) }
  const list: Bucket[] = []
  for (let d = span.from; d <= span.to;) {
    const last = by === 'Day' ? d : addDays(d, 6 - ((weekday(d) - weekStart + 7) % 7))
    const end = last > span.to ? span.to : last
    list.push({ key: d, label: by === 'Day' && days > 7 ? String(parts(d).d) : fmtDay(d), title: by === 'Day' ? fmtDate(d) : fmtSpan({ from: d, to: end }), from: d, to: end })
    d = addDays(end, 1)
  }
  return { unit: by, list }
}

export type BucketSummary = Bucket & Summary
export const summariseBuckets = (data: LedgerData, filter: Filter, list: Bucket[]): BucketSummary[] => {
  const days = byDay(data, filter)
  let i = 0
  return list.map((b) => {
    let income = 0
    let expenses = 0
    for (; i < days.length && days[i].date <= b.to; i++) {
      income += days[i].income
      expenses += days[i].expenses
    }
    return { ...b, income, expenses, net: income - expenses, savingsRate: savingsRate(income, expenses) }
  })
}

/* Year over year */

export interface YearRow { month: ISOMonth; now: Span; before: Span; current: Summary; previous: Summary | null }
export interface YearOverYear {
  span: Span
  /** The range was cut to its last 12 months, so that no month is compared with itself. */
  capped: boolean
  rows: YearRow[]
  /** Totals over the months that have history on both sides. */
  matched: { months: number; now: Summary; before: Summary }
}
const oneYearBack = ({ from, to }: Span): Span => ({
  from: addMonths(from, -12),
  to: to === monthEnd(monthOf(to)) ? monthEnd(addMonthsToMonth(monthOf(to), -12)) : addMonths(to, -12),
})
const addUp = (list: Summary[]): Summary => {
  const income = list.reduce((s, x) => s + x.income, 0)
  const expenses = list.reduce((s, x) => s + x.expenses, 0)
  return { income, expenses, net: income - expenses, savingsRate: savingsRate(income, expenses) }
}
export const yearOverYear = (data: LedgerData, range: Span, accountIds: string[] | undefined, first: ISODate | undefined): YearOverYear => {
  const capped = monthsBetween(monthOf(range.from), monthOf(range.to)) > 11
  const span = capped ? { from: monthStart(addMonthsToMonth(monthOf(range.to), -11)), to: range.to } : range
  const rows = months(span).map((b): YearRow => {
    const now = { from: b.from, to: b.to }
    const before = oneYearBack(now)
    return {
      month: b.key, now, before, current: summary(data, { ...now, accountIds }),
      previous: covered(before, first) === 'full' ? summary(data, { ...before, accountIds }) : null,
    }
  })
  const both = rows.filter((r) => r.previous)
  return { span, capped, rows, matched: { months: both.length, now: addUp(both.map((r) => r.current)), before: addUp(both.map((r) => r.previous!)) } }
}

/* Cash flow */

export interface Flow { key: string; label: string; direction: 'in' | 'out'; amount: Cents; count: number }
export interface CashFlowReport { opening: Cents; closing: Cents; /** Already in accounts that were added during the period. */ tracked: Cents; moneyIn: Cents; moneyOut: Cents; periods: (Bucket & { moneyIn: Cents; moneyOut: Cents; net: Cents; balance: Cents })[]; flows: Flow[] }

const TRANSFER: Record<'cash' | 'credit' | 'investment' | 'loan' | 'asset', [into: string, out: string]> = {
  cash: ['From other cash accounts', 'To other cash accounts'], credit: ['From credit cards', 'Credit card payments'],
  investment: ['From investments', 'Moved to investments'], loan: ['From loans', 'Loan payments'], asset: ['From other assets', 'To other assets'],
}
const flowLabel = (t: Transaction, effect: Cents, other: AccountKind | undefined) => {
  if (t.type === 'income') return effect > 0 ? 'Income' : 'Income returned'
  if (t.type === 'expense') return effect > 0 ? 'Refunds' : 'Spending from cash accounts'
  const kind = !other || isLiquid(other) ? 'cash' : (other as 'credit' | 'investment' | 'loan' | 'asset')
  return TRANSFER[kind][effect > 0 ? 0 : 1]
}

/** Money moving in and out of cash accounts. opening + newly tracked + in − out = closing, and both ends match the account balances. */
export const cashFlowReport = (data: LedgerData, span: Span, list: Bucket[], accountId?: string): CashFlowReport => {
  const accounts = data.accounts.filter((a) => (accountId ? a.id === accountId : isLiquid(a.kind)))
  const kinds = new Map(data.accounts.map((a) => [a.id, a.kind]))
  const inScope = new Set(accounts.map((a) => a.id))
  const moves: { date: ISODate; effect: Cents; label: string }[] = []
  const tracked = accounts.reduce((s, a) => s + (a.openingDate >= span.from && a.openingDate <= span.to ? a.openingBalance : 0), 0)
  for (const t of data.transactions) {
    if (t.date < span.from || t.date > span.to) continue
    let effect = 0
    if (inScope.has(t.accountId)) effect += txEffect(t, t.accountId)
    if (t.type === 'transfer' && t.toAccountId && inScope.has(t.toAccountId)) effect += txEffect(t, t.toAccountId)
    if (!effect) continue
    moves.push({ date: t.date, effect, label: flowLabel(t, effect, kinds.get((inScope.has(t.accountId) ? t.toAccountId : t.accountId) ?? '')) })
  }
  const scoped = { ...data, accounts }
  const balances = valuesAt(scoped, [addDays(span.from, -1), ...list.map((b) => b.to)]).map((v) => v.reduce((s, x) => s + x, 0))
  const flows = new Map<string, Flow>()
  for (const m of moves) {
    const direction = m.effect > 0 ? 'in' : 'out'
    const key = `${direction}:${m.label}`
    const f = flows.get(key) ?? { key, label: m.label, direction, amount: 0, count: 0 }
    flows.set(key, { ...f, amount: f.amount + Math.abs(m.effect), count: f.count + 1 })
  }
  const total = (rows: typeof moves, sign: 1 | -1) => rows.reduce((s, m) => s + Math.max(0, m.effect * sign), 0)
  return {
    opening: balances[0], closing: balances[balances.length - 1], tracked, moneyIn: total(moves, 1), moneyOut: total(moves, -1),
    periods: list.map((b, i) => {
      const rows = moves.filter((m) => m.date >= b.from && m.date <= b.to)
      const moneyIn = total(rows, 1)
      const moneyOut = total(rows, -1)
      return { ...b, moneyIn, moneyOut, net: moneyIn - moneyOut, balance: balances[i + 1] }
    }),
    flows: [...flows.values()].sort((a, b) => (a.direction === b.direction ? b.amount - a.amount : a.direction === 'in' ? -1 : 1)),
  }
}

/* Subscriptions */

export interface Charge { recurringId: string; date: ISODate; amount: Cents; payee: string }
/** Payments that belong to subscriptions, by link or, when unlinked, by merchant name. */
export const subscriptionCharges = (data: LedgerData, span: Span, accountId?: string): Charge[] => {
  const subs = data.recurring.filter((r) => r.isSubscription && r.type === 'expense')
  const ids = new Set(subs.map((r) => r.id))
  const names = new Map(subs.map((r) => [payeeKey(r.name), r.id]))
  return data.transactions.flatMap((t) => {
    if (t.type !== 'expense' || t.date < span.from || t.date > span.to || (accountId && t.accountId !== accountId)) return []
    const id = t.recurringId ? (ids.has(t.recurringId) ? t.recurringId : undefined) : names.get(payeeKey(t.payee))
    return id ? [{ recurringId: id, date: t.date, amount: t.amount, payee: t.payee }] : []
  })
}

/* Category changes */

export interface CategoryChange { categoryId: string | null; name: string; now: Cents; before: Cents; change: Cents }
export const categoryChanges = (now: CategoryGroup[], before: CategoryGroup[]): CategoryChange[] => {
  const map = new Map<string | null, CategoryChange>()
  for (const c of now) map.set(c.categoryId, { categoryId: c.categoryId, name: c.name, now: c.amount, before: 0, change: c.amount })
  for (const c of before) {
    const x = map.get(c.categoryId) ?? { categoryId: c.categoryId, name: c.name, now: 0, before: 0, change: 0 }
    map.set(c.categoryId, { ...x, before: c.amount, change: x.now - c.amount })
  }
  return [...map.values()].sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
}

/* Net worth */

/** The first day there is anything to measure, so that opening balances do not look like growth. */
const measuredFrom = (data: LedgerData, from: ISODate) => {
  const opened = trackedFrom(data)
  const start = addDays(from, -1)
  return opened && opened > start ? opened : start
}
export interface NetWorthReport { start: NetWorthPoint; end: NetWorthPoint; change: WorthChange; months: (Bucket & NetWorthPoint & { change: Cents; tracked: Cents })[]; accounts: (Changed & { account: Account })[] }
export const netWorthReport = (all: LedgerData, span: Span, accountId?: string): NetWorthReport => {
  const data = accountId ? { ...all, accounts: all.accounts.filter((a) => a.id === accountId) } : all
  const from = measuredFrom(data, span.from)
  const start = netWorth(data, from < span.to ? from : span.to)
  const list = months(span).filter((b) => b.to >= start.date)
  const entered = trackedValues(data).filter((t) => data.accounts.some((a) => a.id === t.accountId))
  let before = start
  const rows = list.map((b) => {
    const p = netWorth(data, b.to)
    const tracked = entered.reduce((s, t) => s + (t.date > before.date && t.date <= p.date ? t.amount : 0), 0)
    const row = { ...b, ...p, tracked, change: p.net - before.net - tracked }
    before = p
    return row
  })
  const change = worthChange(data, start.date, span.to)
  return {
    start, end: netWorth(data, span.to), months: rows, change,
    accounts: data.accounts.map((account, i) => ({ account, ...change.accounts[i] })).filter((r) => r.start || r.end).sort((x, y) => Math.abs(y.end) - Math.abs(x.end)),
  }
}

/* Investments */

export type InvestmentMonth = Bucket & { value: Cents; /** Includes what was newly tracked. */ added: Cents; /** Null while prices are not known. */ gain: Cents | null }
/**
 * Money added and gained per month. The first month is measured from the close of the day before the range,
 * so that nothing earlier counts as added or gained in it. The months add up to investmentReturn's figures.
 */
export const investmentMonths = (data: LedgerData, span: Span, accountId?: string): InvestmentMonth[] => {
  const { from } = investmentReturn(data, span.from, span.to, accountId)
  const [baseline, ...ends] = investmentSeries(data, addDays(from, -1), span.to, 'month', accountId)
  return months({ from, to: span.to }).map((m, i) => {
    const a = i ? ends[i - 1] : baseline
    const b = ends[i]
    const added = b.contributed - a.contributed
    return { ...m, value: b.value, added, gain: a.estimated || b.estimated ? null : b.value - a.value - added }
  })
}

/* Annual review */

export interface AnnualReview {
  span: Span
  soFar: boolean
  /** Same days one year earlier; null without enough history. */
  previous: { span: Span; totals: Summary } | null
  totals: Summary
  months: MonthSummary[]
  categories: CategoryGroup[]
  merchants: MerchantGroup[]
  /** One-off spending only, so that rent does not fill the list. */
  purchases: Transaction[]
  netWorth: { start: NetWorthPoint; end: NetWorthPoint; points: NetWorthPoint[]; change: WorthChange }
  /** `tracked` is owed on accounts that were added during the year. */
  debt: { start: Cents; end: Cents; tracked: Cents }
  goals: Cents
  bestMonth?: MonthSummary
  costliestMonth?: MonthSummary
  busiestDay?: { date: ISODate; amount: Cents }
  quietDays: number
  daysCounted: number
  transactions: number
  subscriptions: Cents
}
export const reviewYears = (data: LedgerData, today: ISODate): number[] => {
  const first = Number((firstActivity(data) ?? today).slice(0, 4))
  const now = Number(today.slice(0, 4))
  return Array.from({ length: Math.max(1, now - first + 1) }, (_, i) => now - i)
}
export const annualReview = (data: LedgerData, year: number, today: ISODate): AnnualReview => {
  const from = `${year}-01-01`
  const to = `${year}-12-31` < today ? `${year}-12-31` : today
  const span = { from, to }
  const first = firstActivity(data)
  const before = oneYearBack(span)
  // Months before the ledger began are not quiet months.
  const start = first && first > from ? first : from
  const list = start <= to ? byMonth(data, { from: start, to }) : []
  const days = start <= to ? byDay(data, { from: start, to }) : []
  const spent = new Set(lines(data, span).filter((l) => l.type === 'expense').map((l) => l.date))
  const busiest = days.reduce<(typeof days)[number] | undefined>((m, d) => (d.expenses > (m?.expenses ?? 0) ? d : m), undefined)
  const worthFrom = measuredFrom(data, from)
  const debts = data.accounts.map((a) => isDebt(a.kind))
  const owed = (v: Cents[]) => v.reduce((s, x, i) => s + (debts[i] ? Math.max(0, -x) : 0), 0)
  const [a, b] = valuesAt(data, [worthFrom < to ? worthFrom : to, to])
  const full = list.filter((m) => m.income || m.expenses)
  const change = worthChange(data, worthFrom < to ? worthFrom : to, to)
  return {
    span, soFar: to < `${year}-12-31`,
    previous: covered(before, first) === 'full' ? { span: before, totals: summary(data, before) } : null,
    totals: summary(data, span), months: list, categories: byCategory(data, span), merchants: byMerchant(data, span),
    purchases: data.transactions.filter((t) => t.type === 'expense' && !t.recurringId && t.amount > 0 && t.date >= from && t.date <= to).sort((x, y) => y.amount - x.amount).slice(0, 5),
    netWorth: { start: netWorth(data, worthFrom < to ? worthFrom : to), end: netWorth(data, to), points: netWorthSeries(data, worthFrom < to ? worthFrom : to, to, 'week'), change },
    debt: { start: owed(a), end: owed(b), tracked: owed(change.accounts.map((c) => c.tracked)) },
    goals: data.goals.reduce((s, g) => s + g.contributions.reduce((n, c) => n + (c.date >= from && c.date <= to ? c.amount : 0), 0), 0),
    bestMonth: full.length > 1 ? full.reduce((m, x) => (x.net > m.net ? x : m)) : undefined,
    costliestMonth: full.length > 1 ? full.reduce((m, x) => (x.expenses > m.expenses ? x : m)) : undefined,
    busiestDay: busiest && { date: busiest.date, amount: busiest.expenses },
    quietDays: days.filter((d) => !spent.has(d.date)).length, daysCounted: days.length,
    transactions: data.transactions.filter((t) => t.date >= from && t.date <= to).length,
    subscriptions: subscriptionCharges(data, span).reduce((s, c) => s + c.amount, 0),
  }
}

/* Weekday pattern */

export interface WeekdayRow { day: number; name: string; amount: Cents; days: number; average: Cents }
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const weekdayPattern = (days: { date: ISODate; expenses: Cents }[], weekStart: 0 | 1): WeekdayRow[] => {
  const rows = WEEKDAYS.map((name, day) => ({ day, name, amount: 0, days: 0, average: 0 }))
  for (const d of days) {
    const r = rows[weekday(d.date)]
    r.amount += d.expenses
    r.days++
  }
  for (const r of rows) r.average = r.days ? Math.round(r.amount / r.days) : 0
  return [...rows.slice(weekStart), ...rows.slice(0, weekStart)]
}

/* Tables */

export type Value = string | number | null
export type ColumnKind = 'text' | 'date' | 'number' | 'percent' | 'money'
export interface Column<R> {
  key: string
  label: string
  /** Default 'text'. Money is cents, percent is a ratio, date is an ISO date. */
  kind?: ColumnKind
  value: (row: R) => Value
}
export interface Sort { key: string; dir: 1 | -1 }

/** Empty values stay last in both directions. */
export const sortRows = <R,>(rows: R[], columns: Column<R>[], sort: Sort | undefined): R[] => {
  const col = columns.find((c) => c.key === sort?.key)
  if (!col || !sort) return rows
  return [...rows].sort((a, b) => {
    const x = col.value(a)
    const y = col.value(b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return sort.dir * (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y))
  })
}

const csvValue = (v: Value, kind: ColumnKind = 'text') => {
  if (v === null) return ''
  if (typeof v === 'string') return kind === 'date' ? v : csvText(v)
  if (kind === 'money') return (v / 100).toFixed(2)
  if (kind === 'percent') return (v * 100).toFixed(1)
  return String(Math.round(v * 1e8) / 1e8)
}
/** Same columns, rows and order as on screen. */
export const tableCsv = <R,>(columns: Column<R>[], rows: R[], total?: Value[]): string => {
  const head = columns.map((c) => csvText(c.kind === 'percent' ? `${c.label} (%)` : c.label)).join(',')
  const body = rows.map((r) => columns.map((c) => csvValue(c.value(r), c.kind)).join(','))
  const foot = total ? [columns.map((c, i) => csvValue(total[i] ?? null, c.kind)).join(',')] : []
  return `\uFEFF${[head, ...body, ...foot].join('\r\n')}\r\n`
}

export const elapsedDays = ({ from, to }: Span, today: ISODate, first?: ISODate) => {
  const a = first && first > from ? first : from
  const b = to > today ? today : to
  return a > b ? 0 : diffDays(a, b) + 1
}
