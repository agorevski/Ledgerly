import { expect, test } from 'vitest'
import { realign, scheduleDates } from '@/engine'
import { ledger, rec, tx } from '@/engine/fixtures'
import { deleteChanges } from './actions'
import { otherDayOf, previewDates, priceHistory, resolveSchedule, statuses, yearlyCost } from './logic'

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
