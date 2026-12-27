import { fmtMonthYear, monthOf } from '@/core/dates'
import { del, put, type Change } from '@/core/store'
import type { Cents, Goal, Scenario } from '@/core/types'
import { goalSaved, type GoalStatus } from '@/engine'

export type Contribution = Goal['contributions'][number]

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export const byOrder = (a: Goal, b: Goal) => a.order - b.order

/** Column spans in a 12 column grid: pairs of alternating widths, and no gap at the end. */
export const cardSpans = (count: number): number[] => {
  const pairs = [[7, 5], [6, 6], [5, 7], [6, 6]]
  const tail = count % 2 === 0 ? [] : count < 5 ? [12] : [4, 4, 4]
  const rows = (count - tail.length) / 2
  return [...Array.from({ length: Math.max(0, rows) }, (_, i) => pairs[i % pairs.length]).flat(), ...tail]
}

/** "3 months ahead, done by Jul ’27" */
export const statusText = (s: GoalStatus): string => {
  const when = s.finish ? fmtMonthYear(monthOf(s.finish)) : ''
  const off = Math.abs(s.monthsAhead ?? 0)
  switch (s.state) {
    case 'done': return `Finished ${when}`
    case 'ahead': return `${plural(off, 'month')} ahead, done by ${when}`
    case 'behind': return `${plural(off, 'month')} behind, done by ${when}`
    case 'on-track': return `On track, done by ${when}`
    case 'no-date': return `Done by ${when}`
    case 'no-plan': return s.goal.monthly > 0 ? 'More than 50 years away at this pace' : 'No monthly amount set'
  }
}

/** Unfinished goals by projected finish, soonest first. */
export const nextToFinish = (list: GoalStatus[]): GoalStatus | undefined =>
  list.filter((s) => s.state !== 'done' && s.finish).sort((a, b) => (a.finish! < b.finish! ? -1 : a.finish! > b.finish! ? 1 : 0))[0]

export interface Overcommitted { accountId: string; saved: Cents; balance: Cents; over: Cents }

/** Accounts whose linked, active goals add up to more than the account holds. */
export const overcommitted = (list: GoalStatus[], balances: Record<string, Cents>): Overcommitted[] => {
  const totals = new Map<string, Cents>()
  for (const { goal, saved } of list)
    if (!goal.archived && goal.accountId && goal.accountId in balances) totals.set(goal.accountId, (totals.get(goal.accountId) ?? 0) + saved)
  return [...totals].flatMap(([accountId, saved]) => {
    const balance = balances[accountId]
    const over = saved - Math.max(0, balance)
    return over > 0 ? [{ accountId, saved, balance, over }] : []
  })
}

/** The lowest amount the goal ever held; negative means more was taken out than had been set aside. */
export const lowestSaved = (g: Goal): Cents =>
  Math.min(g.startingAmount, ...g.contributions.map((c) => goalSaved(g, c.date)))

export const withContribution = (g: Goal, c: Contribution): Goal => ({
  ...g,
  contributions: [...g.contributions.filter((x) => x.id !== c.id), c].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
})

/** Rows to save when an active goal swaps places with its neighbour. */
export const moveGoal = (goals: Goal[], id: string, step: -1 | 1): Goal[] => {
  const active = goals.filter((g) => !g.archived).sort(byOrder)
  const from = active.findIndex((g) => g.id === id)
  const to = from + step
  if (from < 0 || to < 0 || to >= active.length) return []
  ;[active[from], active[to]] = [active[to], active[from]]
  return active.flatMap((g, order) => (g.order === order ? [] : [{ ...g, order }]))
}

/** Saves a goal. Only one goal can be the emergency fund. */
export const saveGoalChanges = (goal: Goal, goals: Goal[]): Change[] => [
  ...(goal.isEmergencyFund ? goals.filter((g) => g.isEmergencyFund && g.id !== goal.id).map((g) => put('goals', { ...g, isEmergencyFund: undefined })) : []),
  put('goals', goal),
]

/** Deletes a goal and removes it from saved scenarios. */
export const deleteGoalChanges = (id: string, scenarios: Scenario[]): Change[] => [
  del('goals', id),
  ...scenarios.flatMap((s) => {
    if (!s.items.some((i) => i.kind === 'save-more' && i.goalId === id)) return []
    const items = s.items.map((i) => {
      if (i.kind !== 'save-more' || i.goalId !== id) return i
      const { goalId: _, ...rest } = i
      return rest
    })
    return [put('scenarios', { ...s, items })]
  }),
]
