import { expect, test } from 'vitest'
import { ledger, rec, tx } from '@/engine/fixtures'
import { deleteChanges } from '@/app/recurring'
import { priceHistory, statuses, yearlyCost } from './logic'

const today = '2026-12-27'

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
