import type { Cents } from '@/core/types'
import { plural } from '@/core/text'
import type { BudgetTotal, Summary } from '@/engine'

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
