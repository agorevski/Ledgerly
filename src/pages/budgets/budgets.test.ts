import { expect, test } from 'vitest'
import { money } from '@/core/money'
import { budgetOverview } from '@/engine'
import { budget, ledger, tx } from '@/engine/fixtures'
import { cardWords, gaugeText } from './logic'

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
