import { expect, test } from 'vitest'
import { account, ledger, rec } from './fixtures'
import { classifyFlow, kindLookup, liquidFlow } from './flows'
import { recurringBalance } from './recurring'

const accounts = [
  account({ id: 'chk', kind: 'checking' }), account({ id: 'cash', kind: 'cash' }), account({ id: 'sav', kind: 'savings' }),
  account({ id: 'card', kind: 'credit' }), account({ id: 'loan', kind: 'loan' }), account({ id: 'inv', kind: 'investment' }),
]
const kindOf = kindLookup(accounts)
const move = (accountId: string, toAccountId: string) => ({ type: 'transfer' as const, amount: 100, accountId, toAccountId })

test('transfers are classified from the point of view of everyday money', () => {
  const cases: [string, string][] = [['chk', 'card'], ['sav', 'loan'], ['chk', 'sav'], ['chk', 'inv'], ['sav', 'chk'], ['inv', 'sav'], ['card', 'chk'], ['chk', 'cash'], ['inv', 'inv']]
  expect(cases.map(([a, b]) => classifyFlow(kindOf, move(a, b))))
    .toEqual(['debtPayment', 'debtPayment', 'saving', 'saving', 'withdrawal', 'withdrawal', 'withdrawal', 'transfer', 'transfer'])
  expect(classifyFlow(kindOf, { type: 'expense', accountId: 'card' })).toBe('expense')
  expect(classifyFlow(kindOf, { type: 'income', accountId: 'inv' })).toBe('income')
})

test('liquid flows split savings from spendable cash and mark card payments', () => {
  expect(liquidFlow(kindOf, move('sav', 'card'))).toEqual({ kind: 'debt', amount: -100, savings: -100, cardPayment: true })
  expect(liquidFlow(kindOf, move('chk', 'loan'))).toEqual({ kind: 'debt', amount: -100, savings: 0, cardPayment: false })
  expect(liquidFlow(kindOf, move('chk', 'sav'))).toEqual({ kind: 'internal', amount: 0, savings: 100, cardPayment: false })
  expect(liquidFlow(kindOf, move('inv', 'chk'))).toMatchObject({ kind: 'transfer', amount: 100 })
  expect(liquidFlow(kindOf, move('card', 'card'))).toBeNull()
  expect(liquidFlow(kindOf, { type: 'income', amount: 100, accountId: 'inv' })).toBeNull()
})

test('card and loan payments count in left over only beyond the recurring charges on them', () => {
  const data = ledger({
    recurring: [
      rec({ id: 'pay', type: 'income', amount: 500000, startDate: '2026-01-01' }),
      rec({ id: 'rent', amount: 200000, startDate: '2026-01-01' }),
      rec({ id: 'stream', accountId: 'card', amount: 1500, startDate: '2026-01-01' }),
      rec({ id: 'card-pay', type: 'transfer', toAccountId: 'card', amount: 1500, startDate: '2026-01-01' }),
      rec({ id: 'interest', accountId: 'loan', amount: 30000, startDate: '2026-01-01' }),
      rec({ id: 'loan-pay', type: 'transfer', toAccountId: 'loan', amount: 100000, startDate: '2026-01-01' }),
      rec({ id: 'save', type: 'transfer', toAccountId: 'sav', amount: 50000, startDate: '2026-01-01' }),
    ],
  })
  // The streaming charge and the loan interest are expenses already, so their share of the payments is not subtracted twice.
  expect(recurringBalance(data)).toEqual({ debtPayments: 101500, leftOver: 500000 - 200000 - 1500 - 30000 - 50000 - (100000 - 30000) })
  const bigger = { ...data, recurring: data.recurring.map((r) => (r.id === 'card-pay' ? { ...r, amount: 40000 } : r)) }
  expect(recurringBalance(bigger).leftOver).toBe(recurringBalance(data).leftOver - (40000 - 1500))
})
