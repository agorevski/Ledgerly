import { expect, test } from 'vitest'
import { addDays, addMonths } from '@/core/dates'
import { realign, scheduleDates } from '@/engine'
import { ledger, rec, tx } from '@/engine/fixtures'
import { deleteChanges } from './actions'
import { detectRecurring, otherDayOf, previewDates, priceHistory, resolveSchedule, statuses, yearlyCost } from './logic'

const today = '2026-12-27'

test('editing keeps the anchor day while it still produces the chosen date', () => {
  const r = rec({ id: 'r', startDate: '2026-01-31', nextDate: '2026-02-28' })
  expect(resolveSchedule({ frequency: 'monthly', nextDate: '2026-02-28', otherDay: 1 }, r).startDate).toBe('2026-01-31')
  expect(resolveSchedule({ frequency: 'monthly', nextDate: '2026-03-10', otherDay: 1 }, r)).toMatchObject({ startDate: '2026-03-10', nextDate: '2026-03-10' })
  expect(resolveSchedule({ frequency: 'weekly', nextDate: '2026-02-28', otherDay: 1 }, r).startDate).toBe('2026-02-28')
})

test('twice a month follows the edited second day', () => {
  const r = rec({ id: 'r', frequency: 'semimonthly', startDate: '2026-01-01', secondDay: 15, nextDate: '2026-01-15' })
  expect(otherDayOf(r)).toBe(1)
  expect(resolveSchedule({ frequency: 'semimonthly', nextDate: '2026-01-15', otherDay: 1 }, r)).toMatchObject({ startDate: '2026-01-01', secondDay: 15 })
  const moved = resolveSchedule({ frequency: 'semimonthly', nextDate: '2026-01-20', otherDay: 1 }, r)
  expect(previewDates({ ...r, ...moved })).toEqual(['2026-01-20', '2026-02-01', '2026-02-20'])
})

test('realigned next dates are scheduled and never already posted', () => {
  const r = rec({ id: 'r', startDate: '2026-01-31' })
  const paid = [tx({ id: 'rec:r:2026-02-28', date: '2026-02-20', amount: 1, recurringId: 'r' })]
  const next = realign({ transactions: paid }, r, '2026-02-05').nextDate
  expect(next).toBe('2026-03-31')
  expect(scheduleDates(r, next, next)).toEqual([next])
})

test('status, yearly cost and price changes', () => {
  const d = ledger({ recurring: [
    rec({ id: 'late', frequency: 'weekly', startDate: '2026-12-12' }), rec({ id: 'paused', startDate: '2026-12-01', paused: true }),
    rec({ id: 'ended', startDate: '2026-12-30', endDate: '2026-12-29' }), rec({ id: 'soon', startDate: '2026-12-30' }),
  ] })
  const s = statuses(d, today)
  expect(s.get('late')).toEqual({ kind: 'overdue', next: '2026-12-12', overdue: 3 })
  expect(['paused', 'ended', 'soon'].map((id) => s.get(id)!.kind)).toEqual(['paused', 'ended', 'soon'])
  expect(yearlyCost({ amount: 999, frequency: 'quarterly' })).toBe(3996)
  const paid = ['2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01'].map((date, i) => tx({ date, amount: [999, 999, 1199, 1][i], recurringId: 'x' }))
  expect(priceHistory(paid, 'x', today).changes).toEqual([{ date: '2026-12-01', from: 999, to: 1199 }])
})

test('detects regular payments and leaves ordinary shopping alone', () => {
  const monthly = [0, 1, 2, 3].map((i) => tx({ date: addMonths('2026-12-03', -i), amount: 1799, payee: 'Streamly' }))
  const pay = ['2026-10-05', '2026-10-20', '2026-11-05', '2026-11-20', '2026-12-05', '2026-12-21'].map((date) => tx({ date, amount: 200000, type: 'income', payee: 'Payroll' }))
  const fortnight = [0, 1, 2, 3, 4].map((i) => tx({ date: addDays('2026-12-18', -14 * i), amount: 3000, payee: 'Dog walker' }))
  const shop = [1, 4, 5, 13, 21, 23, 40, 44, 61].map((n, i) => tx({ date: addDays(today, -n), amount: 2000 + i * 731, payee: 'Corner shop' }))
  const membership = [0, 1, 2].map((i) => tx({ date: addMonths('2026-12-09', -i), amount: 1500, payee: 'Corner shop' }))
  const stopped = [0, 1, 2, 3].map((i) => tx({ date: addMonths('2026-08-03', -i), amount: 900, payee: 'Old gym' }))
  const d = ledger({ transactions: [...monthly, ...pay, ...fortnight, ...shop, ...membership, ...stopped] })
  const found = detectRecurring(d, today)
  expect(found.map((s) => [s.recurring.name, s.recurring.frequency, s.recurring.nextDate]).sort()).toEqual([
    ['Corner shop', 'monthly', '2027-01-09'], ['Dog walker', 'biweekly', '2027-01-01'], ['Payroll', 'semimonthly', '2027-01-05'], ['Streamly', 'monthly', '2027-01-03'],
  ])
  expect(found.find((s) => s.recurring.name === 'Corner shop')!.transactionIds).toEqual(membership.map((t) => t.id).reverse())
  for (const { recurring: r } of found) expect(scheduleDates({ ...r, id: '' }, r.nextDate, r.nextDate)).toEqual([r.nextDate])
  // Already set up, even under another name.
  expect(detectRecurring({ ...d, recurring: [rec({ id: 's', name: 'streamly', startDate: '2026-12-03' })] }, today).some((s) => s.recurring.name === 'Streamly')).toBe(false)
})

test('a payment at every month end is anchored on the 31st', () => {
  const transactions = ['2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30'].map((date) => tx({ date, amount: 500, type: 'income', payee: 'Interest' }))
  expect(detectRecurring(ledger({ transactions }), today)[0].recurring).toMatchObject({ startDate: '2026-10-31', nextDate: '2026-12-31' })
})

test('deleting unlinks transactions and scenarios', () => {
  const r = rec({ id: 'r', name: 'Gym', startDate: '2026-01-01' })
  const d = ledger({
    recurring: [r], transactions: [tx({ id: 't', date: '2026-01-01', amount: 1, recurringId: 'r' }), tx({ date: '2026-01-01', amount: 1, recurringId: 'other' })],
    scenarios: [{ id: 's', name: '', createdAt: 0, items: [{ id: 'i', enabled: true, name: '', kind: 'cancel-subscriptions', recurringIds: ['r', 'q'], date: '2026-01-01' }] }],
  })
  const changes = deleteChanges(d, r)
  expect(changes.filter((c) => c.table === 'transactions').map((c) => [c.id, c.row && 'recurringId' in c.row])).toEqual([['t', false]])
  expect(changes.find((c) => c.table === 'scenarios')!.row).toMatchObject({ items: [{ recurringIds: ['q'] }] })
})
