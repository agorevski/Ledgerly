import { expect, test } from 'vitest'
import { money } from '@/core/money'
import { budgetOverview } from '@/engine'
import { budget, ledger, tx } from '@/engine/fixtures'
import { defaultCategories } from '@/data/categories'
import { allocate, cardWords, gaugeText, lastMonthSpending, monthlyAverages, planRows, templatePlan } from './logic'

const say = (t: ReturnType<typeof gaugeText>) => t.before + (t.amount ?? '') + t.after

test('wording depends on whether the month has finished', () => {
  const t = { month: '2026-11', limit: 10000, left: 2500, daysLeft: 0, safeDaily: 0 }
  expect(say(gaugeText(t, '2026-12-05', money))).toBe('You finished November with $25.00 to spare.')
  expect(say(gaugeText({ ...t, left: -500 }, '2026-12-05', money))).toBe('You finished November $5.00 over budget.')
  expect(say(gaugeText({ ...t, daysLeft: 8, safeDaily: 312 }, '2026-11-23', money))).toBe('You can spend $3.12 a day for the next 8 days.')
  expect(say(gaugeText({ ...t, daysLeft: 1, safeDaily: 2500 }, '2026-11-30', money))).toBe('You can spend $25.00 today.')
  expect(say(gaugeText(t, '2027-01-05', money))).toBe('You finished November 2026 with $25.00 to spare.')
})

test('cards: finished months, running yearly budgets and weekly budgets', () => {
  const d = ledger({
    budgets: [budget({ id: 'm' }), budget({ id: 'y', categoryId: 'home', period: 'yearly', amount: 120000 })],
    transactions: [tx({ date: '2026-11-03', amount: 9000, categoryId: 'food' })],
  })
  const [m, y] = budgetOverview(d, '2026-11', '2026-12-05').budgets
  expect(cardWords(m, '2026-11', '2026-12-05', money)).toMatchObject({ badge: 'Within budget', tone: 'positive', note: 'Finished within budget' })
  expect(cardWords(y, '2026-11', '2026-12-05', money)).toMatchObject({ badge: 'On track', note: 'As of Nov 30' })
  const [now] = budgetOverview(d, '2026-11', '2026-11-29').budgets
  expect(cardWords(now, '2026-11', '2026-11-29', money)).toMatchObject({ badge: 'Close', note: '$5.00 a day' })
})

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
  expect(allocate(1000, [['a', 1], ['b', 1], ['c', 1]]).reduce((s, [, v]) => s + v, 0)).toBe(1000)
  const kept = budget({ id: 'k', categoryId: 'pets' })
  expect(planRows(used, [kept]).at(-1)).toEqual({ categoryId: 'pets', current: kept, next: null })
})
