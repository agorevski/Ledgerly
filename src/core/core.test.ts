import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { expect, test, vi } from 'vitest'
import { coldTable, del, hasUnsavedChanges, InvalidRows, put, snapshot, useLedger } from '@/core/store'
import type { Transaction } from '@/core/types'
import { parseMoney } from '@/core/money'
import { addMonths } from '@/core/dates'
const rule = { id: 'r', match: 'shell', categoryId: 'c' }
// Must run first: it creates the database as version 1 left it, before the store opens it.
test('upgrading from version 1 keeps existing data, and moves trades into activities', async () => {
  const tables = ['accounts', 'categories', 'transactions', 'recurring', 'budgets', 'goals', 'holdings', 'trades', 'reminders', 'rules', 'scenarios', 'settings']
  const v1 = new Dexie('ledgerly')
  v1.version(1).stores(Object.fromEntries(tables.map((n) => [n, n === 'transactions' ? 'id, date' : 'id'])))
  await v1.table('rules').put(rule)
  await v1.table('settings').put({ id: 'settings', name: 'Old', currency: 'GBP' })
  await v1.table('holdings').put({ id: 'h', accountId: 'inv', symbol: 'A', name: 'A', assetClass: 'us-stock', color: '', prices: [] })
  const buy = { id: 't1', holdingId: 'h', date: '2026-01-02', kind: 'buy', shares: 3, price: 1250.5, fee: 10 }
  const orphan = { ...buy, id: 't2', holdingId: 'gone' }
  const early = { ...buy, id: 't0', date: '2026-01-01', kind: 'sell' }
  await v1.table('trades').bulkPut([early, buy, { ...buy, id: 't3', kind: 'sell', shares: 1, fee: 0 }, orphan])
  v1.close()
  const s = useLedger.getState
  await s().load()
  expect(s().rules).toEqual([rule])
  expect(s().settings).toMatchObject({ name: 'Old', currency: 'GBP' })
  expect(s().activities).toEqual([
    { id: 't1', accountId: 'inv', holdingId: 'h', date: '2026-01-02', kind: 'buy', quantity: '3', price: '12.505', fee: 10, cash: -3762, createdAt: 0 },
    { id: 't3', accountId: 'inv', holdingId: 'h', date: '2026-01-02', kind: 'sell', quantity: '1', price: '12.505', fee: 0, cash: 1251, method: 'average', createdAt: 0 },
  ])
  // A trade whose holding is missing counted towards nothing, nor did a sale before anything was held. They stay where they were, unread.
  expect(await new Dexie('ledgerly').open().then(async (db) => { const rows = await db.table('trades').toArray(); db.close(); return rows })).toEqual([early, orphan])
  await s().replaceAll({ ...s(), rules: [] })
})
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
  for (const [i, o] of [['1,234.5', 123450], ['(4.00)', -400], ['-$3', -300], ['1.234,56', 123456], ['1,234', 123400], ['12,50', 1250], ['1.005', 101], ['abc', null], ['', null], ['5-', -500], ['0,125', 13], ['1,23,456', 12345600], ['1,2,3', null]] as const)
    expect(parseMoney(i), i).toBe(o)
})
test('ambiguous money follows the decimal separator', () => {
  expect(parseMoney('1.234', ',')).toBe(123400)
  expect(parseMoney('1,234', ',')).toBe(123)
  expect(parseMoney('1299.00', ',')).toBe(129900)
})
test('month arithmetic clamps without drift', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
  expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31')
  expect(addMonths('2026-01-15', -1)).toBe('2025-12-15')
})

const other = { id: 'r2', match: 'later', categoryId: 'c' }
const failOnce = () => vi.spyOn(Dexie.prototype, 'transaction').mockImplementationOnce((() => Promise.reject(new Error('quota'))) as never)

test('a failed save is kept and written with the next one', async () => {
  const s = useLedger.getState
  failOnce()
  await expect(s().commit('Add', [put('rules', rule)])).rejects.toThrow('quota')
  expect(s().saveError).toBe('quota')
  expect(hasUnsavedChanges()).toBe(true)
  await s().commit('Add later', [put('rules', other)])
  expect(s().saveError).toBeNull()
  expect(hasUnsavedChanges()).toBe(false)
  await s().load()
  expect(s().rules.map((r) => r.id).sort()).toEqual(['r', 'r2'])
})
test('a reload keeps edits that failed to save or were made while reading', async () => {
  const s = useLedger.getState
  await s().commit('Clear', [del('rules', 'r'), del('rules', 'r2')])
  const loading = s().load()
  const saving = s().commit('Add', [put('rules', rule)])
  await loading
  expect(s().rules).toEqual([rule])
  await saving
  failOnce()
  await s().commit('Add later', [put('rules', other)]).catch(() => undefined)
  await s().load()
  expect(s().rules.map((r) => r.id).sort()).toEqual(['r', 'r2'])
  await s().commit('Clear', [del('rules', 'r'), del('rules', 'r2')])
})
test('undo restores only the settings its own change touched', async () => {
  const s = useLedger.getState
  await s().commit('Dismiss', [put('settings', { ...s().settings, dismissed: ['x'] })])
  await s().updateSettings({ currency: 'EUR', lastBackupAt: 5 })
  s().undo()
  expect(s().settings).toMatchObject({ dismissed: [], currency: 'EUR', lastBackupAt: 5 })
  s().redo()
  expect(s().settings).toMatchObject({ dismissed: ['x'], currency: 'EUR' })
})
test('undo cannot cross a change outside the history', async () => {
  const s = useLedger.getState
  await s().commit('Add', [put('rules', rule)])
  await s().commit('Automatic', [put('rules', other), put('auditLog', { id: 'a', at: 1, action: 'x' })], { undoable: false })
  expect(s().undo()).toBeNull()
  expect(await coldTable('auditLog').get('a')).toMatchObject({ action: 'x' })
})
test('rows that a backup would not restore are never saved', async () => {
  const s = useLedger.getState
  const tx: Transaction = { id: 'tx', date: '2026-01-02', type: 'expense', amount: 1000, accountId: 'a', payee: 'Shop', tags: [], status: 'cleared', createdAt: 0 }
  const bad = [
    [{ ...tx, type: 'transfer' } as unknown as Transaction, 'is a transfer without a destination account'],
    [{ ...tx, type: 'transfer', toAccountId: 'a' } as Transaction, 'is a transfer from an account to itself'],
    [{ ...tx, splits: [{ id: 's1', categoryId: 'c', amount: 600 }, { id: 's2', categoryId: 'd', amount: 300 }] } as Transaction, 'the splits add up to 9 but the amount is 10'],
    [{ ...tx, amount: 10.5 } as Transaction, '"amount" is 10.5 but should be a whole number of cents'],
  ] as const
  const rules = s().rules
  for (const [row, message] of bad) {
    await expect(s().commit('Add', [put('rules', { ...rule, match: 'changed' }), put('transactions', row)])).rejects.toThrow(message)
    await expect(s().writeFrom(snapshot(), [put('transactions', row)])).rejects.toBeInstanceOf(InvalidRows)
  }
  expect(s().transactions).toEqual([])
  expect(s().rules).toBe(rules)
  expect(hasUnsavedChanges()).toBe(false)
  await s().load()
  expect(s().transactions).toEqual([])
  await s().commit('Add', [put('transactions', { ...tx, splits: [{ id: 's1', categoryId: 'c', amount: 600 }, { id: 's2', categoryId: 'd', amount: 400 }] })])
  expect(s().transactions).toHaveLength(1)
})
