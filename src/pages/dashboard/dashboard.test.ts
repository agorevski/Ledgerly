import { describe, expect, it } from 'vitest'
import type { WidgetId } from '@/core/types'
import { account, budget, ledger, rec, tx } from '@/engine/fixtures'
import { budgetOverview, postOccurrence } from '@/engine'
import { billsDue, billsOfMonth } from './bills'
import { layoutSpans, moveItem, normaliseWidgets } from './layout'
import { greetingSentence, monthReview } from './review'

const IDS: WidgetId[] = ['net-worth', 'month-summary', 'spending', 'budget', 'upcoming-bills', 'recent-transactions', 'insights', 'goals', 'accounts', 'cash-flow', 'investments']

describe('layout', () => {
  it('fills every row for any combination, wherever net worth is placed', () => {
    for (const columns of [2, 3] as const)
      for (let mask = 1; mask < 1 << IDS.length; mask++) {
        const ids = IDS.filter((_, i) => mask & (1 << i))
        for (const list of [ids, [...ids].reverse(), moveItem(ids, 0, ids.length >> 1)]) {
          let used = 0
          for (const span of layoutSpans(list, columns)) {
            used += span
            if (used > 12) throw new Error(`${columns}: ${list}`)
            if (used === 12) used = 0
          }
          if (used) throw new Error(`${columns}: ${list}`)
        }
      }
  })
  it('matches the reference and pairs a lone last widget', () => {
    expect(layoutSpans(IDS.slice(0, 8), 3)).toEqual([8, 4, 4, 4, 4, 5, 4, 3])
    expect(layoutSpans(['spending', 'budget', 'accounts', 'goals'], 3)).toEqual([6, 6, 6, 6])
  })
  it('repairs a saved list', () => {
    const defaults = IDS.slice(0, 3).map((id) => ({ id, visible: true }))
    const saved = [{ id: 'spending', visible: false }, { id: 'gone' as WidgetId, visible: true }, { id: 'spending', visible: true }] as typeof defaults
    expect(normaliseWidgets(saved, defaults)).toEqual([{ id: 'spending', visible: false }, defaults[0], defaults[1]])
  })
})

describe('bills', () => {
  const data = ledger({
    recurring: [
      rec({ id: 'rent', startDate: '2026-11-01', nextDate: '2026-11-01' }),
      rec({ id: 'card', type: 'transfer', toAccountId: 'card', startDate: '2026-12-10' }),
      rec({ id: 'save', type: 'transfer', toAccountId: 'sav', startDate: '2026-12-10' }),
      rec({ id: 'pay', type: 'income', startDate: '2026-12-10' }),
    ],
  })
  it('counts expenses and debt payments only, overdue first', () => {
    expect(billsDue(data, '2026-12-05', 14).map((b) => b.key)).toEqual(['rent|2026-11-01', 'rent|2026-12-01', 'card|2026-12-10'])
  })
  it('keeps a late payment in the month it was due', () => {
    const p = postOccurrence(data, data.recurring[0], '2026-11-01', { date: '2026-12-05' })!
    const after = { ...data, transactions: [p.transaction], recurring: [p.recurring, ...data.recurring.slice(1)] }
    expect(billsOfMonth(after, '2026-11')).toMatchObject([{ date: '2026-11-01', transaction: { date: '2026-12-05' } }])
    expect(billsOfMonth(after, '2026-12').map((b) => b.key)).toEqual(['rent|2026-12-01', 'card|2026-12-10'])
  })
})

describe('past months', () => {
  const data = ledger({
    accounts: [account({ id: 'chk', kind: 'checking' })],
    budgets: [budget({ amount: 10000 })],
    transactions: [
      tx({ date: '2026-09-15', amount: 100, categoryId: 'food' }),
      tx({ date: '2026-10-05', amount: 100000, type: 'income', categoryId: 'pay' }),
      tx({ date: '2026-10-31', amount: 9000, categoryId: 'food' }),
      tx({ date: '2026-11-05', amount: 100000, type: 'income', categoryId: 'pay' }),
      tx({ date: '2026-11-30', amount: 25000, categoryId: 'food', payee: 'Feast' }),
    ],
  })
  it('reviews whole months in the past tense', () => {
    const found = monthReview(data, '2026-11', '2026-12-24', budgetOverview(data, '2026-11', '2026-12-24').budgets)
    expect(found.map((i) => i.id)).toEqual(['review-budget:2026-11', 'review-saved:2026-11', 'review-rise-food:2026-11', 'review-largest:2026-11'])
    expect(found[0].body).toBe('You spent $250 of $100, which was $150 over.')
    expect(found[1].body).toBe('That was 75% of your income. In October you saved $910.')
    expect(found.map((i) => i.title + i.body).join()).not.toMatch(/so far|left|remain/)
  })
  it('words the greeting for current, past and overspent months', () => {
    const s = { income: 0, expenses: 500, net: -500, savingsRate: null }
    const f = (c: number) => `#${c}`
    expect(greetingSentence({ past: null, budget: { left: 5 }, summary: s, bills: { week: 1, overdue: 1 } }, f)).toBe('You have #5 left in this month’s budget and 1 bill due in the next week. 1 bill is overdue.')
    expect(greetingSentence({ past: null, budget: { left: -5 }, summary: s, bills: { week: 0, overdue: 0 } }, f)).toBe('You are #5 over this month’s budget and have no bills due in the next week.')
    expect(greetingSentence({ past: 'November', budget: { left: -5 }, summary: s, bills: null }, f)).toBe('In November you went #5 over budget and spent #500 more than you earned.')
  })
})
