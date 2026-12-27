import { expect, test } from 'vitest'
import { account, ledger, rec, tx } from '@/engine/fixtures'
import { calendarEvents, checkingBalance, isDate, monthGrid, periodTotals } from './logic'

const today = '2026-12-24'
const data = ledger({
  accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 100000 }), account({ id: 'sav', kind: 'savings' }), account({ id: 'card', kind: 'credit' })],
  recurring: [
    rec({ id: 'water', startDate: '2026-12-21', amount: 4000 }), rec({ id: 'pay', type: 'income', startDate: '2026-12-31', amount: 50000 }),
    rec({ id: 'card-pay', type: 'transfer', toAccountId: 'card', startDate: '2026-12-27', amount: 3000 }), rec({ id: 'save', type: 'transfer', toAccountId: 'sav', startDate: '2026-12-26', amount: 7000 }),
    rec({ id: 'on-card', accountId: 'card', startDate: '2026-12-26', amount: 900 }),
  ],
  transactions: [
    tx({ id: 'rec:x:2026-12-03', recurringId: 'x', date: '2026-12-03', amount: 1000 }), tx({ date: '2026-12-10', amount: 2000 }), tx({ date: '2026-12-29', amount: 500 }),
  ],
  reminders: [{ id: 'm', title: 'Call', date: '2026-12-20', done: false }],
})

test('events carry state and colour, and ordinary past purchases stay out', () => {
  const events = calendarEvents(data, '2026-12-01', '2026-12-31', today)
  expect(events.map((e) => [e.date.slice(8), e.title, e.tone, e.state, e.amount])).toEqual([
    ['03', 'Shop', 'bill', 'done', -1000], ['20', 'Call', 'overdue', 'overdue', undefined], ['21', 'water', 'overdue', 'overdue', -4000],
    ['26', 'on-card', 'bill', 'expected', -900], ['26', 'save', 'saving', 'expected', -7000], ['27', 'card-pay', 'bill', 'expected', -3000],
    ['29', 'Shop', 'bill', 'expected', -500], ['31', 'pay', 'income', 'expected', 50000],
  ])
  expect(periodTotals(data, events)).toEqual({ in: 50000, out: 1000 + 4000 + 900 + 3000 + 500 })
})

test('checking balance is actual up to today and projected afterwards', () => {
  expect(checkingBalance(data, '2026-12-05', today)).toMatchObject({ value: 99000, projected: false })
  expect(checkingBalance(data, today, today)).toMatchObject({ value: 97000, projected: false })
  // Overdue water, savings, card payment and the planned purchase, but not the card's own charge.
  expect(checkingBalance(data, '2026-12-30', today)).toMatchObject({ value: 97000 - 4000 - 7000 - 3000 - 500, projected: true })
  expect(checkingBalance({ ...data, accounts: [] }, today, today)).toBeNull()
})

test('month grid and date parsing', () => {
  expect(monthGrid('2026-12', 0)).toHaveLength(35)
  expect(monthGrid('2026-12', 1)[0]).toBe('2026-11-30')
  expect(monthGrid('2026-02', 0)).toHaveLength(28)
  expect([isDate('2026-02-29'), isDate('2028-02-29'), isDate('2026-13-01'), isDate('x'), isDate(null)]).toEqual([false, true, false, false, false])
})
