import { expect, test } from 'vitest'
import { ledger, rec, tx } from '@/engine/fixtures'
import { deleteChanges } from '@/app/recurring'
import { priceHistories, statuses, yearlyCost } from './logic'

const today = '2026-12-27'

test('status and yearly cost', () => {
  const d = ledger({ recurring: [
    rec({ id: 'late', frequency: 'weekly', startDate: '2026-12-12' }), rec({ id: 'paused', startDate: '2026-12-01', paused: true }),
    rec({ id: 'ended', startDate: '2026-12-30', endDate: '2026-12-29' }), rec({ id: 'soon', startDate: '2026-12-30' }),
  ] })
  const s = statuses(d, today)
  expect(s.get('late')).toEqual({ kind: 'overdue', next: '2026-12-12', overdue: 3 })
  expect(['paused', 'ended', 'soon'].map((id) => s.get(id)!.kind)).toEqual(['paused', 'ended', 'soon'])
  expect(yearlyCost({ amount: 999, frequency: 'quarterly' })).toBe(3996)
})

test('histories isolate series, sort posted payments and count future links only for deletion', () => {
  const series = ['x', 'y', 'empty'].map((id) => rec({ id, startDate: '2026-01-01' }))
  const histories = priceHistories(series, [
    tx({ date: today, amount: 1199, recurringId: 'x', createdAt: 2 }),
    tx({ date: today, amount: 50, recurringId: 'y' }),
    tx({ date: today, amount: 999, recurringId: 'x', createdAt: 1 }),
    tx({ date: '2026-11-01', amount: 999, recurringId: 'x' }),
    tx({ date: '2027-01-01', amount: 1, recurringId: 'x' }),
  ], today)
  const history = histories.get('x')!
  expect(history.payments.map((t) => t.amount)).toEqual([999, 999, 1199])
  expect(history).toMatchObject({ linked: 4, total: 3197, changes: [{ date: today, from: 999, to: 1199 }] })
  expect(histories.get('y')).toMatchObject({ total: 50, changes: [] })
  expect(histories.get('empty')).toEqual({ linked: 0, total: 0, payments: [], changes: [] })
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
