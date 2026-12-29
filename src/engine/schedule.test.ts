import { expect, test } from 'vitest'
import { rec, tx } from './fixtures'
import type { Recurring } from '@/core/types'
import { otherDayOf, previewDates, realign, resolveSchedule, scheduleDates } from './recurring'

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
  expect(previewDates({ ...r, ...moved } as Recurring)).toEqual(['2026-01-20', '2026-02-01', '2026-02-20'])
})

test('realigned next dates are scheduled and never already posted', () => {
  const r = rec({ id: 'r', startDate: '2026-01-31' })
  const paid = [tx({ id: 'rec:r:2026-02-28', date: '2026-02-20', amount: 1, recurringId: 'r' })]
  const next = realign({ transactions: paid }, r, '2026-02-05').nextDate
  expect(next).toBe('2026-03-31')
  expect(scheduleDates(r, next, next)).toEqual([next])
})
