import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { useLedger, put, del } from '@/core/store'
import { parseMoney } from '@/core/money'
import { addMonths } from '@/core/dates'
const rule = { id: 'r', match: 'shell', categoryId: 'c' }
test('commit, undo and redo persist across reload', async () => {
  const s = useLedger.getState
  await s().commit('Add rule', [put('rules', rule)])
  await s().commit('Edit and delete', [put('rules', { ...rule, match: 'x' }), del('rules', 'r')])
  expect(s().rules).toEqual([])
  expect(s().undo()).toBe('Edit and delete')
  await s().load(); expect(s().rules).toEqual([rule])
  s().redo(); await s().load(); expect(s().rules).toEqual([])
  expect(s().redo()).toBeNull()
})
test('parseMoney', () => {
  for (const [i, o] of [['1,234.5', 123450], ['(4.00)', -400], ['-$3', -300], ['1.234,56', 123456], ['1,234', 123400], ['12,50', 1250], ['1.005', 101], ['abc', null], ['', null], ['5-', -500]] as const)
    expect(parseMoney(i), i).toBe(o)
})
test('month arithmetic clamps without drift', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
  expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31')
  expect(addMonths('2026-01-15', -1)).toBe('2025-12-15')
})
