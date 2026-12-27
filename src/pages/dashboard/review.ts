import { addMonthsToMonth, fmtDay, fmtMonth, monthEnd, monthOf, monthStart } from '@/core/dates'
import { pct } from '@/core/money'
import type { Cents, ISODate, ISOMonth, LedgerData } from '@/core/types'
import { byCategory, lines, summary, type BudgetStatus, type BudgetTotal, type Insight, type Summary } from '@/engine'
import { moneyText, plural } from '@/engine/text'

/** "November", or "November 2025" when it is not in the current year. */
export const monthName = (m: ISOMonth, today: ISODate) => (m.slice(0, 4) === today.slice(0, 4) ? fmtMonth(m).split(' ')[0] : fmtMonth(m))

export const monthFilter = (m: ISOMonth) => ({ from: monthStart(m), to: monthEnd(m) })

/** Findings about a finished month, in the past tense. The engine's insights only describe the present. */
export const monthReview = (data: LedgerData, month: ISOMonth, today: ISODate, budgets: BudgetStatus[]): Insight[] => {
  const { whole } = moneyText(data)
  const now = summary(data, monthFilter(month))
  const rows = lines(data, monthFilter(month))
  if (!rows.length) return []
  const name = monthName(month, today)
  const prev = addMonthsToMonth(month, -1)
  const first = data.transactions.reduce((m, t) => (t.date < m ? t.date : m), today)
  // The first month on record is usually incomplete, so it is no basis for comparison.
  const comparable = first <= monthStart(prev)
  const out: Insight[] = []
  const add = (id: string, tone: Insight['tone'], title: string, body: string, route: string) =>
    out.push({ id: `review-${id}:${month}`, tone, title, body, route, score: 100 - out.length })

  const monthly = budgets.filter((b) => b.budget.period !== 'yearly')
  const over = monthly.filter((b) => b.state === 'over').sort((a, b) => a.left - b.left)
  if (over.length) {
    const [top] = over
    add('budget', 'warning', over.length === 1 ? `${top.categoryName} went over budget` : `${over.length} budgets went over`,
      over.length === 1 ? `You spent ${whole(top.spent)} of ${whole(top.limit)}, which was ${whole(-top.left)} over.`
        : `${top.categoryName} was furthest over, by ${whole(-top.left)}. Together they passed their limits by ${whole(over.reduce((s, b) => s - b.left, 0))}.`, '#/budgets')
  } else if (monthly.length)
    add('budget', 'positive', 'Every budget held', `${plural(monthly.length, 'budget')} finished ${name} within ${monthly.length === 1 ? 'its limit' : 'their limits'}.`, '#/budgets')

  const before = comparable ? summary(data, monthFilter(prev)) : null
  const then = before && before.income > 0
    ? before.net >= 0 ? ` In ${monthName(prev, today)} you saved ${whole(before.net)}.` : ` In ${monthName(prev, today)} you overspent by ${whole(-before.net)}.` : ''
  if (now.net >= 0 && now.savingsRate !== null)
    add('saved', 'positive', `You saved ${whole(now.net)} in ${name}`, `That was ${pct(now.savingsRate)} of your income.${then}`, '#/reports')
  else if (now.net < 0)
    add('saved', 'warning', `You spent ${whole(-now.net)} more than you earned`, `Expenses were ${whole(now.expenses)} against ${whole(now.income)} of income.${then}`, '#/reports')

  if (comparable) {
    const old = new Map(byCategory(data, monthFilter(prev)).map((c) => [c.categoryId, c.amount]))
    const rise = byCategory(data, monthFilter(month))
      .map((c) => ({ c, was: old.get(c.categoryId) ?? 0 }))
      .filter(({ c, was }) => c.categoryId && was > 0 && c.amount > was * 1.25 && c.amount - was >= 5000)
      .sort((a, b) => b.c.amount - b.was - (a.c.amount - a.was))[0]
    if (rise)
      add(`rise-${rise.c.categoryId}`, 'warning', `${rise.c.name} rose ${pct(rise.c.amount / rise.was - 1)}`,
        `You spent ${whole(rise.c.amount)} in ${name}, up from ${whole(rise.was)} the month before.`, '#/reports')
  }

  const largest = data.transactions
    .filter((t) => t.type === 'expense' && !t.recurringId && t.amount > 0 && monthOf(t.date) === month)
    .sort((a, b) => b.amount - a.amount)[0]
  if (largest)
    add('largest', 'neutral', `Largest purchase: ${largest.payee || 'no merchant'}`, `${whole(largest.amount)} on ${fmtDay(largest.date)}.`, `#/transactions?q=${encodeURIComponent(largest.payee)}`)

  const hidden = new Set(data.settings.dismissed)
  return out.filter((i) => !hidden.has(i.id))
}

export interface SentenceInput {
  /** Null for the current month, else the name of the finished month. */
  past: string | null
  /** Null without any budget. */
  budget: Pick<BudgetTotal, 'left'> | null
  summary: Summary
  /** Null when no bills are set up. */
  bills: { week: number; overdue: number } | null
}

/** The line under the greeting. */
export const greetingSentence = ({ past, budget, summary: s, bills }: SentenceInput, amount: (c: Cents) => string): string => {
  if (past !== null) {
    if (!s.income && !s.expenses) return `Nothing was recorded in ${past}.`
    const saved = s.net >= 0 ? `saved ${amount(s.net)}` : `spent ${amount(-s.net)} more than you earned`
    if (!budget) return `In ${past} you ${saved}.`
    const held = budget.left > 0 ? `stayed ${amount(budget.left)} under budget` : budget.left < 0 ? `went ${amount(-budget.left)} over budget` : 'spent exactly your budget'
    return `In ${past} you ${held} and ${saved}.`
  }
  const due = bills && `${bills.week ? plural(bills.week, 'bill') : 'no bills'} due in the next week`
  const late = bills?.overdue ? ` ${plural(bills.overdue, 'bill')} ${bills.overdue === 1 ? 'is' : 'are'} overdue.` : ''
  if (!budget) return due ? `You have ${due}.${late}` : 'Here is where things stand today.'
  return budget.left >= 0
    ? `You have ${amount(budget.left)} left in this month’s budget${due ? ` and ${due}` : ''}.${late}`
    : `You are ${amount(-budget.left)} over this month’s budget${due ? ` and have ${due}` : ''}.${late}`
}
