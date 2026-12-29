import { expect, test } from 'vitest'
import { defaultCategories } from '@/data/categories'
import { allocateUnits, lastMonthSpending, monthlyAverages, planRows, templatePlan } from './budget-plans'
import { perMonth } from './budgets'
import { budget, ledger, tx } from './fixtures'

test('last month is compared up to the same day only while the month runs', () => {
  const d = ledger({ transactions: [tx({ date: '2026-11-05', amount: 100, categoryId: 'food' }), tx({ date: '2026-11-25', amount: 900, categoryId: 'food' })] })
  expect(lastMonthSpending(d, '2026-12', '2026-12-10').amounts.get('food')).toBe(100)
  expect(lastMonthSpending(d, '2026-12', '2027-01-10').amounts.get('food')).toBe(1000)
})

test('averages skip a partial first month', () => {
  const d = ledger({ transactions: [
    tx({ date: '2026-10-20', amount: 5000, categoryId: 'food' }), tx({ date: '2026-11-05', amount: 12000, categoryId: 'food' }), tx({ date: '2026-12-05', amount: 99999, categoryId: 'food' }),
  ] })
  expect(monthlyAverages(d, '2026-12-10')).toMatchObject({ months: 1, byCategory: new Map([['food', 12000]]) })
  expect(monthlyAverages(ledger(), '2026-12-10').months).toBe(0)
})

test('50/30/20 adds up exactly, with or without history', () => {
  const cats = defaultCategories()
  const income = 543210
  const sum = (p: Map<string, number>) => [...p.values()].reduce((a, b) => a + b, 0)
  const empty = templatePlan('50-30-20', cats, { months: 0, income: 0, byCategory: new Map() }, income)
  const used = templatePlan('50-30-20', cats, { months: 3, income, byCategory: new Map([['housing', 190000], ['groceries', 71234], ['dining', 33333], ['shopping', 41000]]) }, income)
  expect(sum(empty)).toBe(271600 + 162900)
  expect(sum(used)).toBe(271600 + 162900)
  expect(allocateUnits(1000, [['a', 1], ['b', 1], ['c', 1]]).reduce((s, [, v]) => s + v, 0)).toBe(1000)
  const kept = budget({ id: 'k', categoryId: 'pets' })
  expect(planRows(used, [kept]).at(-1)).toEqual({ categoryId: 'pets', current: kept, next: null })
})

test('a budget per month: yearly ÷ 12 and weekly by the days in the month', () => {
  expect(perMonth({ amount: 120000, period: 'yearly' }, '2026-02')).toBe(10000)
  expect(perMonth({ amount: 7000, period: 'weekly' }, '2026-02')).toBe(28000)
  expect(perMonth({ amount: 7000, period: 'weekly' }, '2026-03')).toBe(31000)
  expect(perMonth({ amount: 5000, period: 'monthly' }, '2026-03')).toBe(5000)
})
