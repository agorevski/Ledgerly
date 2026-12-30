import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'
import { snapshot, useLedger } from '@/core/store'
import { knownBalanceId } from '@/data/opening'
import { balanceAt } from '@/engine'
import { account, ledger, tx } from '@/engine/fixtures'
import { confirm } from '@/ui'
import { deleteTransactions } from './transactions'

vi.mock('@/ui', () => ({ confirm: vi.fn(), toast: vi.fn(), toastUndo: vi.fn() }))

test.each(['single', 'duplicate', 'bulk'] as const)('%s deletion confirms reconciliation and undoes the balance adjustment with the row', async (mode) => {
  const before = tx({ date: '2026-01-10', amount: 500, status: 'reconciled' })
  const date = '2026-01-31'
  await useLedger.getState().replaceAll(ledger({
    accounts: [account({ id: 'chk', kind: 'investment', openingDate: before.date, openingBalance: 10500 })],
    transactions: [before],
    balanceSnapshots: [{ id: knownBalanceId('chk'), accountId: 'chk', date, balance: 10000, source: 'user' }],
  }))
  const original = snapshot()
  vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  expect(await deleteTransactions([before.id], mode)).toBe(false)
  expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ confirmLabel: 'Delete anyway' }))
  expect(snapshot()).toEqual(original)
  expect(useLedger.getState().past).toHaveLength(0)
  expect(await deleteTransactions([before.id], mode)).toBe(true)
  expect(snapshot().transactions).toEqual([])
  expect(balanceAt(snapshot(), 'chk', date)).toBe(10000)
  useLedger.getState().undo()
  expect(snapshot()).toEqual(original)
})

test('duplicate deletion cannot remove a transfer', async () => {
  const transfer = tx({ type: 'transfer', toAccountId: 'sav', date: '2026-01-01', amount: 500 })
  await useLedger.getState().replaceAll(ledger({ transactions: [transfer] }))
  expect(await deleteTransactions([transfer.id], 'duplicate')).toBe(false)
  expect(snapshot().transactions).toEqual([transfer])
})
