import { addMonths, monthOf, monthsBetween } from '@/core/dates'
import type { Cents, Goal, ISODate } from '@/core/types'

/** Projections longer than this many months are reported as never. */
export const MAX_GOAL_MONTHS = 600

export type GoalState = 'done' | 'ahead' | 'on-track' | 'behind' | 'no-date' | 'no-plan'

export interface GoalStatus {
  goal: Goal
  /** Starting amount plus contributions up to today. A linked account's balance is not used. */
  saved: Cents
  remaining: Cents
  /** 0 to 1 */
  progress: number
  /** Date reached if done, otherwise today plus the months needed at the planned amount; null if never. */
  finish: ISODate | null
  monthsLeft: number | null
  /** Positive = ahead of the target date, negative = behind; null without a target date or finish. */
  monthsAhead: number | null
  /** Monthly amount needed to finish by the target date; null without one. */
  requiredMonthly: Cents | null
  state: GoalState
}

/** Amount saved in a goal at a date. */
export const goalSaved = (g: Goal, date: ISODate): Cents =>
  g.startingAmount + g.contributions.reduce((s, c) => s + (c.date <= date ? c.amount : 0), 0)

/** Progress and projected finish for one goal. */
export const goalStatus = (g: Goal, today: ISODate): GoalStatus => {
  const saved = goalSaved(g, today)
  const remaining = Math.max(0, g.target - saved)
  const needed = !remaining ? 0 : g.monthly > 0 ? Math.ceil(remaining / g.monthly) : null
  const monthsLeft = needed !== null && needed <= MAX_GOAL_MONTHS ? needed : null
  let finish = monthsLeft ? addMonths(today, monthsLeft) : null
  if (!remaining) {
    finish = g.startDate
    let sum = g.startingAmount
    for (const c of g.contributions.filter((x) => x.date <= today).sort((a, b) => (a.date < b.date ? -1 : 1))) {
      if (sum < g.target && sum + c.amount >= g.target) finish = c.date
      sum += c.amount
    }
  }
  const monthsAhead = finish && g.targetDate ? monthsBetween(monthOf(finish), monthOf(g.targetDate)) : null
  const requiredMonthly = g.targetDate ? Math.ceil(remaining / Math.max(1, monthsBetween(monthOf(today), monthOf(g.targetDate)))) : null
  const state: GoalState = !remaining ? 'done' : !finish ? 'no-plan' : monthsAhead === null ? 'no-date'
    : monthsAhead > 0 ? 'ahead' : monthsAhead < 0 ? 'behind' : 'on-track'
  return {
    goal: g, saved, remaining, progress: g.target > 0 ? Math.min(1, Math.max(0, saved / g.target)) : 1,
    finish, monthsLeft, monthsAhead, requiredMonthly, state,
  }
}

/** Monthly points: the saved amount so far, then the projection at the planned amount until finished. */
export const goalSeries = (g: Goal, today: ISODate): { date: ISODate; value: Cents; projected: boolean }[] => {
  const s = goalStatus(g, today)
  const out: { date: ISODate; value: Cents; projected: boolean }[] = []
  for (let i = 0, d = g.startDate; d < today; d = addMonths(g.startDate, ++i)) out.push({ date: d, value: goalSaved(g, d), projected: false })
  out.push({ date: today, value: s.saved, projected: false })
  for (let i = 1; i <= (s.monthsLeft ?? 0); i++)
    out.push({ date: addMonths(today, i), value: Math.min(g.target, s.saved + g.monthly * i), projected: true })
  return out
}
