import { addMonths, addMonthsToMonth, daysInMonth, fmtDay, fmtMonth, monthEnd, monthOf, monthRange, monthStart } from '@/core/dates'
import type { Budget, Category, Cents, ISODate, ISOMonth, LedgerData } from '@/core/types'
import { byCategory, recurringTotals, summary, type BudgetStatus, type BudgetTotal } from '@/engine'

export const monthName = (m: ISOMonth) => fmtMonth(m).split(' ')[0]
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
type Fmt = (c: Cents) => string

/** The sentence under the gauge. Finished months are described, not advised on. */
export const gaugeText = (t: Pick<BudgetTotal, 'month' | 'limit' | 'left' | 'daysLeft' | 'safeDaily'>, today: ISODate, money: Fmt): { before: string; amount?: string; after: string } => {
  const past = t.month < monthOf(today)
  const name = monthName(t.month)
  if (past) {
    if (t.left < 0) return { before: `You finished ${name} `, amount: money(-t.left), after: ' over budget.' }
    return t.left ? { before: `You finished ${name} with `, amount: money(t.left), after: ' to spare.' } : { before: `You spent exactly what you planned in ${name}.`, after: '' }
  }
  if (t.left < 0) return { before: `You are over budget with ${days(t.daysLeft)} left, counting today.`, after: '' }
  if (t.safeDaily <= 0) return { before: `The budget is used up, with ${days(t.daysLeft)} left counting today.`, after: '' }
  return { before: 'You can spend ', amount: money(t.safeDaily), after: t.daysLeft === 1 ? ' today.' : ` a day for the next ${days(t.daysLeft)}.` }
}

export interface CardWords { badge: string; tone: 'negative' | 'warning' | 'positive'; note: string }
/** Badge and footnote of a category card. A yearly budget is only finished once its whole year is. */
export const cardWords = (b: BudgetStatus, month: ISOMonth, today: ISODate, money: Fmt): CardWords => {
  const tone = b.state === 'over' ? 'negative' : b.state === 'close' ? 'warning' : 'positive'
  if (month < monthOf(today)) {
    if (b.end < today && b.end <= monthEnd(month)) return b.state === 'over'
      ? { badge: 'Went over', tone, note: 'Finished over budget' }
      : { badge: 'Within budget', tone: 'positive', note: 'Finished within budget' }
    return { badge: b.state === 'over' ? 'Over' : b.state === 'close' ? 'Close' : 'On track', tone, note: `As of ${fmtDay(monthEnd(month))}` }
  }
  const badge = b.state === 'over' ? 'Over' : b.state === 'close' ? 'Close' : 'On track'
  if (b.week && b.state !== 'over') return { badge, tone, note: b.week.left < 0 ? `${money(-b.week.left)} over this week` : `${money(b.week.left)} left this week` }
  if (b.state === 'over') return { badge, tone, note: 'Pause spending' }
  if (!b.safeDaily) return { badge, tone, note: 'Nothing left to spend' }
  return { badge, tone, note: b.daysLeft === 1 ? `${money(b.safeDaily)} left for today` : `${money(b.safeDaily)} a day` }
}

/** Spending per category a month earlier, up to the same day while the month is running. */
export const lastMonthSpending = (data: LedgerData, month: ISOMonth, today: ISODate) => {
  const prev = addMonthsToMonth(month, -1)
  const to = month === monthOf(today) && today < monthEnd(month) ? addMonths(today, -1) : monthEnd(prev)
  return { from: monthStart(prev), to, amounts: new Map(byCategory(data, { from: monthStart(prev), to }).map((c) => [c.categoryId, c.amount])) }
}

export interface Averages {
  /** Full months the averages are based on, up to three. Zero when there is too little history. */
  months: number
  income: Cents
  byCategory: Map<string, Cents>
}
/** Monthly averages over up to three full months before the current one. Months before the first transaction do not count. */
export const monthlyAverages = (data: LedgerData, today: ISODate): Averages => {
  const last = addMonthsToMonth(monthOf(today), -1)
  const firstDate = data.transactions.reduce((m, t) => (t.date < m ? t.date : m), today)
  // A first month that started late would understate spending, unless it is all there is.
  const firstFull = firstDate.slice(8) <= '07' ? monthOf(firstDate) : addMonthsToMonth(monthOf(firstDate), 1)
  const window = monthRange(addMonthsToMonth(last, -2), last)
  const full = window.filter((m) => m >= firstFull)
  const used = full.length ? full : window.filter((m) => m >= monthOf(firstDate))
  if (!used.length) return { months: 0, income: 0, byCategory: new Map() }
  const range = { from: monthStart(used[0]), to: monthEnd(last) }
  const n = used.length
  return {
    months: n, income: Math.round(summary(data, range).income / n),
    byCategory: new Map(byCategory(data, range).flatMap((c) => (c.categoryId && c.amount > 0 ? [[c.categoryId, Math.round(c.amount / n)]] : []))),
  }
}

/** Average income, or what recurring income adds up to when there is no history. */
export const incomeEstimate = (data: LedgerData, averages: Averages): Cents => averages.income || recurringTotals(data).income

/** A monthly figure as the amount to enter for a period, rounded up to a tidy number. */
export const toPeriod = (monthly: Cents, period: Budget['period']): Cents => {
  const v = period === 'yearly' ? monthly * 12 : period === 'weekly' ? (monthly * 84) / 365.25 : monthly
  const step = v >= 10000 ? 500 : 100
  return Math.ceil(Math.round(v) / step) * step
}

const NEEDS = new Set(['housing', 'groceries', 'utilities', 'transport', 'health', 'insurance', 'pets', 'education', 'interest-fees', 'taxes'])
/** Starting proportions when there is no spending to go by. */
const WEIGHTS: Record<string, number> = {
  housing: 50, groceries: 18, utilities: 10, transport: 10, health: 5, insurance: 7,
  dining: 25, shopping: 25, entertainment: 15, subscriptions: 10, travel: 15, personal: 10,
}
export const isNeed = (categoryId: string) => NEEDS.has(categoryId)

export type TemplateId = '50-30-20' | 'average' | 'trim'
export type Plan = Map<string, Cents>

/** Splits a total by weight into whole currency units that add up to it exactly. */
export const allocate = (total: Cents, weights: [string, number][]): [string, Cents][] => {
  const sum = weights.reduce((s, [, w]) => s + w, 0)
  if (sum <= 0 || total <= 0) return []
  const units = Math.floor(total / 100)
  const rows = weights.map(([id, w]) => ({ id, floor: Math.floor((units * w) / sum), rest: ((units * w) / sum) % 1 }))
  let spare = units - rows.reduce((s, r) => s + r.floor, 0)
  for (const r of [...rows].sort((a, b) => b.rest - a.rest)) if (spare-- > 0) r.floor++
  return rows.filter((r) => r.floor > 0).map((r) => [r.id, r.floor * 100])
}

/** Monthly amount per category that a template proposes. */
export const templatePlan = (id: TemplateId, categories: Category[], averages: Averages, income: Cents): Plan => {
  const usable = categories.filter((c) => c.kind === 'expense' && !c.archived)
  if (id !== '50-30-20')
    return new Map(usable.flatMap((c) => {
      const avg = averages.byCategory.get(c.id) ?? 0
      return avg >= 100 ? [[c.id, toPeriod(id === 'trim' && !isNeed(c.id) ? avg * 0.9 : avg, 'monthly')]] : []
    }))
  const part = (share: number, group: Category[]) => {
    const spent = group.flatMap((c): [string, number][] => { const v = averages.byCategory.get(c.id) ?? 0; return v ? [[c.id, v]] : [] })
    return allocate(Math.round(income * share), spent.length ? spent : group.flatMap((c): [string, number][] => (WEIGHTS[c.id] ? [[c.id, WEIGHTS[c.id]]] : [])))
  }
  return new Map([...part(0.5, usable.filter((c) => isNeed(c.id))), ...part(0.3, usable.filter((c) => !isNeed(c.id)))])
}

export interface PlanRow { categoryId: string; current?: Budget; /** Null removes the current budget. */ next: Cents | null }
/** Every category a plan touches: proposed ones first, then budgets it leaves out. */
export const planRows = (plan: Plan, budgets: Budget[]): PlanRow[] => {
  const by = new Map(budgets.map((b) => [b.categoryId, b]))
  return [
    ...[...plan].map(([categoryId, next]) => ({ categoryId, current: by.get(categoryId), next })),
    ...budgets.filter((b) => !plan.has(b.categoryId)).map((b) => ({ categoryId: b.categoryId, current: b, next: null })),
  ]
}

/** What a budget comes to in a month, matching the engine. */
export const perMonth = (b: Pick<Budget, 'amount' | 'period'>, month: ISOMonth): Cents =>
  b.period === 'yearly' ? Math.round(b.amount / 12) : b.period === 'weekly' ? Math.round((b.amount * daysInMonth(month)) / 7) : b.amount
