import { addDays, addMonthsToMonth, daysInMonth, diffDays, monthEnd, monthOf, monthRange, monthStart, monthsBetween, weekday } from '@/core/dates'
import type { Budget, Cents, ISODate, ISOMonth, LedgerData } from '@/core/types'
import { lines, type Line } from './aggregate'

export type BudgetState = 'on-track' | 'close' | 'over'
/** A budget is "close" from this share of its limit. */
export const CLOSE_AT = 0.85

export const budgetState = (spent: Cents, limit: Cents): BudgetState =>
  spent > Math.max(0, limit) ? 'over' : limit > 0 && spent >= limit * CLOSE_AT ? 'close' : 'on-track'

interface Figures {
  /** Available for the period, including any carried amount. */
  limit: Cents
  /** Net of refunds, up to today. */
  spent: Cents
  /** Negative when over. */
  left: Cents
  /** spent ÷ limit; 0 when nothing is budgeted. */
  used: number
  /** Share of the period that has passed, counting today. */
  elapsed: number
  daysLeft: number
  /** What can be spent per remaining day, counting today. Never negative. */
  safeDaily: Cents
  state: BudgetState
}

export interface BudgetStatus extends Figures {
  budget: Budget
  categoryName: string
  /** Weekly and monthly budgets cover the month. Yearly budgets cover 12 months counted from startMonth. */
  start: ISODate
  end: ISODate
  /** Amount brought in from earlier periods; negative after overspending, 0 without rollover. */
  carried: Cents
  /** This month's part, which is what the total adds up. Yearly budgets contribute a twelfth. */
  monthLimit: Cents
  monthSpent: Cents
  /** Weekly budgets only: the week containing today, when it is in this month. No rollover applied. */
  week?: { start: ISODate; end: ISODate; limit: Cents; spent: Cents; left: Cents }
}

export interface BudgetTotal extends Figures {
  month: ISOMonth
  /** This month's spending in categories without a budget. */
  unbudgeted: Cents
}

const figures = (limit: Cents, spent: Cents, start: ISODate, end: ISODate, asOf: ISODate, today: ISODate): Figures => {
  const days = diffDays(start, end) + 1
  const passed = Math.min(days, Math.max(0, diffDays(start, asOf) + 1))
  const daysLeft = days - passed + (passed > 0 && asOf === today ? 1 : 0)
  const left = limit - spent
  return {
    limit, spent, left, used: limit > 0 ? spent / limit : 0, elapsed: passed / days, daysLeft,
    safeDaily: daysLeft ? Math.floor(Math.max(0, left) / daysLeft) : 0, state: budgetState(spent, limit),
  }
}

/** What a budget comes to in a month: a yearly amount ÷ 12, a weekly one × days in the month ÷ 7. */
export const perMonth = (b: Pick<Budget, 'amount' | 'period'>, month: ISOMonth): Cents =>
  b.period === 'yearly' ? Math.round(b.amount / 12) : b.period === 'weekly' ? Math.round((b.amount * daysInMonth(month)) / 7) : b.amount

const status = (data: LedgerData, b: Budget, rows: Line[], month: ISOMonth, today: ISODate): BudgetStatus => {
  const spentIn = new Map<ISOMonth, Cents>()
  for (const l of rows) spentIn.set(monthOf(l.date), (spentIn.get(monthOf(l.date)) ?? 0) + l.amount)
  const spentOver = (a: ISOMonth, z: ISOMonth) => monthRange(a, z).reduce((s, m) => s + (spentIn.get(m) ?? 0), 0)
  const yearly = b.period === 'yearly'
  const first = yearly ? addMonthsToMonth(b.startMonth, Math.floor(monthsBetween(b.startMonth, month) / 12) * 12) : month
  const start = monthStart(first)
  const end = monthEnd(yearly ? addMonthsToMonth(first, 11) : month)
  const base = (m: ISOMonth) => (b.period === 'weekly' ? perMonth(b, m) : b.amount)
  let carried = 0
  if (b.rollover && b.startMonth < first) {
    const before = monthRange(b.startMonth, addMonthsToMonth(first, -1))
    const planned = yearly ? (before.length / 12) * b.amount : before.reduce((s, m) => s + base(m), 0)
    carried = planned - spentOver(before[0], before[before.length - 1])
  }
  const limit = base(month) + carried
  const spent = spentOver(first, month)
  const monthSpent = spentIn.get(month) ?? 0
  const asOf = today < monthEnd(month) ? today : monthEnd(month)
  const out: BudgetStatus = {
    ...figures(limit, spent, start, end, asOf, today),
    budget: b, categoryName: data.categories.find((c) => c.id === b.categoryId)?.name ?? 'Deleted category',
    start, end, carried, monthLimit: yearly ? Math.round(limit / 12) : limit, monthSpent,
  }
  if (b.period === 'weekly' && monthOf(today) === month) {
    const ws = addDays(today, -((weekday(today) - data.settings.weekStart + 7) % 7))
    const we = addDays(ws, 6)
    const used = rows.reduce((s, l) => s + (l.date >= ws && l.date <= we ? l.amount : 0), 0)
    out.week = { start: ws, end: we, limit: b.amount, spent: used, left: b.amount - used }
  }
  return out
}

/**
 * Every active budget for a month, plus the total. Only spending dated up to today counts.
 * A weekly amount becomes amount × days in month ÷ 7.
 */
export const budgetOverview = (data: LedgerData, month: ISOMonth, today: ISODate): { budgets: BudgetStatus[]; total: BudgetTotal } => {
  const byCat = new Map<string | null, Line[]>()
  const last = today < monthEnd(month) ? today : monthEnd(month)
  let all = 0
  for (const l of lines(data, { to: last })) {
    if (l.type !== 'expense') continue
    if (monthOf(l.date) === month) all += l.amount
    const list = byCat.get(l.categoryId)
    if (list) list.push(l)
    else byCat.set(l.categoryId, [l])
  }
  const budgets = data.budgets.filter((b) => b.startMonth <= month).map((b) => status(data, b, byCat.get(b.categoryId) ?? [], month, today))
  const spentByCategory = new Map(budgets.map((b) => [b.budget.categoryId, b.monthSpent]))
  const spent = [...spentByCategory.values()].reduce((s, v) => s + v, 0)
  const limit = budgets.reduce((s, b) => s + b.monthLimit, 0)
  return { budgets, total: { ...figures(limit, spent, monthStart(month), monthEnd(month), last, today), month, unbudgeted: all - spent } }
}

export interface PacePoint {
  date: ISODate
  day: number
  /** Cumulative spending; null after today. */
  actual: Cents | null
  /** The limit spread evenly over the month. */
  ideal: Cents
  /** Last month's cumulative spending on the same day, in the same categories. */
  lastMonth: Cents
}

/** Cumulative spending per day of a month for all budgets, or for one. The last actual equals the overview's spent. */
export const budgetPace = (data: LedgerData, month: ISOMonth, today: ISODate, budgetId?: string): PacePoint[] => {
  const { budgets } = budgetOverview(data, month, today)
  const use = budgets.filter((b) => !budgetId || b.budget.id === budgetId)
  const cats = new Set<string | null>(use.map((b) => b.budget.categoryId))
  const limit = use.reduce((s, b) => s + b.monthLimit, 0)
  const prev = addMonthsToMonth(month, -1)
  const days = daysInMonth(month)
  const now = Array(32).fill(0) as number[]
  const before = Array(32).fill(0) as number[]
  for (const l of lines(data, { from: monthStart(prev), to: monthEnd(month) }))
    if (l.type === 'expense' && cats.has(l.categoryId)) (monthOf(l.date) === month ? now : before)[Number(l.date.slice(8))] += l.amount
  let a = 0
  let b = 0
  return Array.from({ length: days }, (_, i) => {
    const day = i + 1
    const date = addDays(monthStart(month), i)
    a += now[day]
    b += before[day]
    if (day === days) for (let d = day + 1; d < 32; d++) b += before[d]
    return { date, day, actual: date <= today ? a : null, ideal: Math.round((limit * day) / days), lastMonth: b }
  })
}
