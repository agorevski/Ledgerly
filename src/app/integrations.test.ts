import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { snapshot, useLedger } from '@/core/store'
import { createSampleData } from '@/data'
import { getIcon } from '@/ui/icons'
import { getNotifications, postDueAutopay } from './integrations'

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
  const list = getNotifications(snapshot(createSampleData('2026-12-27')), '2026-12-27')
  expect(list.length).toBeGreaterThan(0)
  for (const n of list) expect(getIcon(n.icon), n.icon).not.toBe(getIcon('no-such-icon'))
})
