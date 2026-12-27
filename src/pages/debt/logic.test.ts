import { describe, expect, it } from 'vitest'
import type { Debt } from '@/engine'
import { account, ledger, tx } from '@/engine/fixtures'
import { chartMonths, compare, duration, peaks, shortfalls } from './logic'

const D = '2026-06-15'
const debt = (d: Partial<Debt>): Debt => ({ id: 'a', name: 'A', balance: 100000, apr: 24, minPayment: 5000, ...d })

describe('compare', () => {
  it('measures savings against paying only the minimums', () => {
    const c = compare([debt({}), debt({ id: 'b', balance: 50000, apr: 6, minPayment: 2000 })], 10000, 0, D)
    expect(c.saved('avalanche')!.interest).toBe(c.plans.minimum.totalInterest! - c.plans.avalanche.totalInterest!)
    expect(c.saved('avalanche')!.interest).toBeGreaterThanOrEqual(c.saved('snowball')!.interest)
    expect(c.saved('minimum')).toEqual({ interest: 0, months: 0 })
  })
  it('claims no savings when minimums never clear the debt', () => {
    const c = compare([debt({ minPayment: 1500 })], 10000, 0, D)
    expect(c.plans.avalanche.paidOff).toBe(true)
    expect(c.saved('avalanche')).toBeNull()
    expect(chartMonths(c.plans.avalanche, c.plans.minimum)).toBeLessThanOrEqual(Math.max(12, Math.ceil(c.plans.avalanche.months! * 1.25)))
  })
})

it('warns when a payment only matches the interest', () => {
  expect(shortfalls([debt({ minPayment: 2000 }), debt({ id: 'b', minPayment: 2001 }), debt({ id: 'c', apr: 0, minPayment: 0 })]).map((s) => [s.debt.id, s.interest])).toEqual([['a', 2000]])
})

it('measures progress from the highest balance', () => {
  const data = ledger({
    accounts: [account({ id: 'card', kind: 'credit', openingBalance: -1000, openingDate: '2026-01-01' }), account({ id: 'loan', kind: 'loan', openingBalance: -9000, openingDate: '2026-01-01' })],
    transactions: [tx({ date: '2026-02-10', amount: 4000, accountId: 'card' }), tx({ date: '2026-03-10', amount: 3000, type: 'income', accountId: 'card' })],
  })
  expect(peaks(data, [debt({ id: 'card' }), debt({ id: 'loan' })], D)).toEqual({ card: 5000, loan: 9000 })
})

it('writes durations in years and months', () => {
  expect([0, 7, 12, 31].map(duration)).toEqual(['0 mo', '7 mo', '1 yr', '2 yr 7 mo'])
})
