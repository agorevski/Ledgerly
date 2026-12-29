import { expect, test } from 'vitest'
import { budgetOverview } from './budgets'
import { account, budget, ledger, tx } from './fixtures'
import { monthReview } from './review'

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

test('reviews whole months in the past tense', () => {
  const found = monthReview(data, '2026-11', '2026-12-24', budgetOverview(data, '2026-11', '2026-12-24').budgets)
  expect(found.map((i) => i.id)).toEqual(['review-budget:2026-11', 'review-saved:2026-11', 'review-rise-food:2026-11', 'review-largest:2026-11'])
  expect(found[0].body).toBe('You spent $250 of $100, which was $150 over.')
  expect(found[1].body).toBe('That was 75% of your income. In October you saved $910.')
  expect(found.map((i) => i.title + i.body).join()).not.toMatch(/so far|left|remain/)
})
