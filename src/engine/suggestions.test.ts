import { expect, test } from 'vitest'
import { addDays, addMonths } from '@/core/dates'
import { ledger, rec, tx } from './fixtures'
import { scheduleDates } from './recurring'
import { detectRecurring, isDismissed } from './suggestions'

const today = '2026-12-27'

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

test('one merchant under several spellings is one suggestion, and what an older version ignored stays ignored', () => {
  const transactions = [0, 1, 2, 3].map((i) => tx({ date: addMonths('2026-12-03', -i), amount: 1799, payee: i % 2 ? 'NETFLIX.COM 4417' : 'Netflix.com' }))
  const [found, ...rest] = detectRecurring(ledger({ transactions }), today)
  expect(rest).toEqual([])
  expect(found.count).toBe(4)
  expect(isDismissed(found, new Set(['recurring-suggestion:expense:netflix.com 4417']))).toBe(true)
  expect(isDismissed(found, new Set())).toBe(false)
})
