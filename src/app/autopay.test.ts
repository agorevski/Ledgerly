import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { snapshot, useLedger } from '@/core/store'
import { createSampleData } from '@/data'
import { notifications } from '@/engine'
import { getIcon } from '@/ui/icons'
import { postDueAutopay } from './autopay'
import { NOTIFICATION_ICONS } from './Header'

test('autopay catches up once after time away, even when run twice', async () => {
  await useLedger.getState().replaceAll(createSampleData('2026-11-20'))
  const before = useLedger.getState().transactions.length
  const [a, b] = await Promise.all([postDueAutopay('2026-12-27'), postDueAutopay('2026-12-27')])
  expect(a).toBeGreaterThan(10)
  expect(b).toBe(0)
  await useLedger.getState().load()
  expect(useLedger.getState().transactions.length).toBe(before + a)
  expect(await postDueAutopay('2026-12-27')).toBe(0)
})

test('every notification has a real icon', () => {
  expect(notifications(snapshot(createSampleData('2026-12-27')), '2026-12-27').length).toBeGreaterThan(0)
  for (const icon of Object.values(NOTIFICATION_ICONS)) expect(getIcon(icon), icon).not.toBe(getIcon('no-such-icon'))
})

test('autopay dated before the opening date keeps a stated balance', async () => {
  const data = createSampleData('2026-12-27')
  const base = data.recurring.find((r) => r.autopay && r.type === 'expense')!
  const account = { ...data.accounts.find((a) => a.kind === 'checking')!, openingBalance: 100000, openingDate: '2026-12-20' }
  const item = { ...base, accountId: account.id, amount: 5000, frequency: 'monthly' as const, startDate: '2026-12-10', nextDate: '2026-12-10', endDate: undefined }
  await useLedger.getState().replaceAll({ ...data, accounts: [account], transactions: [], recurring: [item], goals: [], holdings: [], trades: [], activities: [], scenarios: [] })
  expect(await postDueAutopay('2026-12-27')).toBe(1)
  const saved = useLedger.getState().accounts[0]
  expect(saved.openingDate).toBe('2026-12-10')
  // 1,050.00 less the 50.00 payment is still 1,000.00.
  expect(saved.openingBalance).toBe(105000)
})
