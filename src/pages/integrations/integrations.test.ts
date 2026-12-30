import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { snapshot, useLedger } from '@/core/store'
import type { Connection } from '@/core/types'
import { validateLedger } from '@/data/export'
import { account, ledger, tx } from '@/engine/fixtures'
import { emptyBatch, type SourceBatch } from '@/integrations/core'
import { connectAccounts, heldRows, releaseHeld, storeSync } from '@/integrations/pipeline'
import { startCommand } from '@/integrations/providers/plaid/setup'
import { planDelete } from '@/data/accounts'
import { endConnection, removeImported } from './actions'
import { accountOrigins, entriesBySource } from '@/app/sources'
import { flatten } from '@/app/Provenance'

const connection: Connection = { id: 'c', providerId: 'plaid', name: 'Bank', status: 'connected', createdAt: 1, schedule: 'daily', checkpoint: 'x' }
const batch = (more: Partial<SourceBatch>): SourceBatch => ({
  ...emptyBatch(), accounts: [{ externalId: 'one', name: 'One', kind: 'checking' }, { externalId: 'two', name: 'Two', kind: 'checking' }], ...more,
})
const row = (externalId: string, amount: number, on = 'one') => ({ account: on, externalId, date: '2026-12-01', amount, description: `Shop ${externalId}`, original: { id: externalId } })
const state = () => useLedger.getState()

test('entries of an unlinked account come in when it is linked, and a kept history survives disconnecting', async () => {
  await state().replaceAll(ledger({ accounts: [account({ id: 'a', kind: 'checking', openingBalance: 0, openingDate: '2026-01-01' })] }))
  await connectAccounts(connection, batch({}).accounts, { one: { use: 'a' }, two: { ignore: true } })
  await storeSync({ connection, batch: batch({ transactions: [row('1', -500), row('2', -700, 'two')], balances: [{ account: 'two', date: '2026-12-02', balance: 9300, role: 'current', original: {} }] }) })
  expect(state().transactions).toHaveLength(1)
  expect(await heldRows()).toHaveLength(2)

  await connectAccounts(state().connections[0], batch({}).accounts.slice(1), { two: { create: { kind: 'checking' } } })
  const two = state().sourceAccounts.find((s) => s.externalId === 'two')!
  expect(await releaseHeld([two.id])).toBe(0)
  expect(state().transactions.find((t) => t.accountId === two.accountId)).toMatchObject({ amount: 700 })
  // The balance the bank stated settles where the new account starts.
  expect(state().accounts.find((a) => a.id === two.accountId)!.openingBalance).toBe(10000)
  expect(accountOrigins(state()).get(two.accountId!)).toMatchObject({ origin: 'synced', connection: { id: 'c' } })

  await endConnection(state().connections[0])
  expect(state().connections[0]).toMatchObject({ status: 'disconnected', schedule: 'manual' })
  expect(state().connections[0].checkpoint).toBeUndefined()
  expect(state().accounts.find((a) => a.id === two.accountId)!.primarySource).toBe('manual')
  expect(accountOrigins(state()).get(two.accountId!)).toEqual({ origin: 'imported' })
  expect(state().transactions).toHaveLength(2)
  expect(validateLedger(snapshot()).errors).toEqual([])
})

test('taking entries out keeps what the user changed', async () => {
  await state().replaceAll(ledger({ accounts: [account({ id: 'a', kind: 'checking', openingBalance: 0, openingDate: '2026-01-01' })], transactions: [tx({ id: 'mine', date: '2026-11-01', amount: 100, accountId: 'a' })] }))
  await connectAccounts(connection, batch({}).accounts, { one: { use: 'a' }, two: { ignore: true } })
  await storeSync({ connection, batch: batch({ transactions: [row('1', -500), row('2', -700)] }) })
  await storeSync({ connection, batch: batch({ transactions: [row('3', -900)] }), patch: { checkpoint: 'later' } })
  expect(entriesBySource(state(), 'a')).toEqual({ counts: new Map([['c', 3]]), byHand: 1 })
  const edited = state().transactions.find((t) => t.amount === 700)!
  await state().commit('Edit', [{ table: 'transactions', id: edited.id, row: { ...edited, notes: 'Mine' } }])
  await endConnection(state().connections[0])
  expect(await removeImported('c')).toMatchObject({ kept: 1 })
  expect(state().transactions.map((t) => t.id).sort()).toEqual([edited.id, 'mine'].sort())
  expect(state().connections[0].checkpoint).toBeUndefined()
  expect(validateLedger(snapshot()).errors).toEqual([])
})

test('a rule limited to an account never starts to apply everywhere', async () => {
  const rule = (id: string, accountIds: string[]) => ({ id, match: 'x', categoryId: 'food', when: { accountIds } })
  const data = ledger({ accounts: [account({ id: 'a', kind: 'checking' }), account({ id: 'b', kind: 'checking' })], rules: [rule('only', ['a']), rule('both', ['a', 'b'])] })
  const gone = planDelete(data, 'a')
  expect(gone.effects).toEqual([expect.stringContaining('1 rule will be deleted'), expect.stringContaining('1 rule will keep applying')])
  expect(gone.changes.filter((c) => c.table === 'rules')).toEqual([{ table: 'rules', id: 'only', row: null }, { table: 'rules', id: 'both', row: rule('both', ['b']) }])
  const moved = planDelete(data, 'a', 'b')
  expect(moved.effects).toContain('2 rules will use the new account instead.')
  expect(moved.changes.filter((c) => c.table === 'rules').map((c) => c.row)).toEqual([rule('only', ['b']), rule('both', ['b'])])
})

test('originals are shown as text, whatever they contain', () => {
  expect(flatten({ name: '<b>x</b>', amount: 1.5, empty: null, more: { city: 'Oslo', list: [1] } })).toEqual([['name', '<b>x</b>'], ['amount', '1.5'], ['more, city', 'Oslo'], ['more, list', '[1]']])
  expect(flatten('a,b')).toEqual([['Value', 'a,b']])
})

test('the start command names addresses the service does not allow by default', () => {
  expect(startCommand('http://localhost:4173')).toBe('npm start')
  expect(startCommand('https://money.example')).toBe('npm start -- --origin https://money.example')
})
