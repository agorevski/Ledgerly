import { describe, expect, it } from 'vitest'
import type { Goal, Scenario } from '@/core/types'
import { goalStatus } from '@/engine'
import { cardSpans, deleteGoalChanges, lowestSaved, moveGoal, overcommitted, saveGoalChanges, withContribution } from './logic'

const today = '2026-12-27'
const goal = (id: string, over: Partial<Goal> = {}): Goal => ({
  id, name: id, target: 100000, startingAmount: 10000, startDate: '2026-01-01', monthly: 5000, scene: 'car', accountId: 'savings',
  contributions: [], archived: false, order: 0, ...over,
})

describe('goal pages', () => {
  it('fills every row of the grid', () => {
    for (let n = 1; n < 12; n++) {
      const spans = cardSpans(n)
      expect(spans).toHaveLength(n)
      let col = 0
      for (const s of spans) { col += s; expect(col).toBeLessThanOrEqual(12); if (col === 12) col = 0 }
      expect(col).toBe(0)
    }
  })

  it('flags accounts that hold less than their active goals', () => {
    const list = [goal('a'), goal('b', { startingAmount: 20000 }), goal('c', { archived: true }), goal('d', { accountId: undefined })].map((g) => goalStatus(g, today))
    expect(overcommitted(list, { savings: 30000 })).toEqual([])
    expect(overcommitted(list, { savings: 25000 })).toEqual([{ accountId: 'savings', saved: 30000, balance: 25000, over: 5000 }])
    expect(overcommitted(list, { savings: -100 })[0].over).toBe(30000)
  })

  it('catches a backdated withdrawal that later contributions would hide', () => {
    const g = goal('a', { contributions: [{ id: '1', date: '2026-06-01', amount: 50000 }] })
    expect(lowestSaved(withContribution(g, { id: '2', date: '2026-03-01', amount: -20000 }))).toBe(-10000)
    expect(lowestSaved(withContribution(g, { id: '2', date: '2026-06-01', amount: -20000 }))).toBe(10000)
  })

  it('moves past neighbours and skips archived goals', () => {
    const goals = [goal('a'), goal('x', { order: 1, archived: true }), goal('b', { order: 2 }), goal('c', { order: 3 })]
    expect(moveGoal(goals, 'c', -1).map((g) => [g.id, g.order])).toEqual([['c', 1]])
    expect(moveGoal(goals, 'b', -1).map((g) => [g.id, g.order])).toEqual([['b', 0], ['a', 1], ['c', 2]])
    expect(moveGoal(goals, 'a', -1)).toEqual([])
  })

  it('keeps a single emergency fund and clears references on delete', () => {
    const goals = [goal('a', { isEmergencyFund: true }), goal('b')]
    expect(saveGoalChanges({ ...goals[1], isEmergencyFund: true }, goals).map((c) => c.id)).toEqual(['a', 'b'])
    const s: Scenario = { id: 's', name: '', createdAt: 0, items: [{ id: 'i', enabled: true, name: '', kind: 'save-more', monthly: 1, goalId: 'a', date: today }] }
    const changes = deleteGoalChanges('a', [s, { ...s, id: 't', items: [] }])
    expect(changes.map((c) => c.id)).toEqual(['a', 's'])
    expect((changes[1].row as Scenario).items[0]).not.toHaveProperty('goalId')
  })
})
