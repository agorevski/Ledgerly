import { describe as suite, expect, test } from 'vitest'
import { emptyBatch } from '@/integrations/core'
import { isUnnamed, nameAccounts } from './unnamed'

const row = (account: string | undefined, description: string) => ({ ...(account ? { account } : {}), date: '2026-01-02', amount: -100, description, original: { description } })

suite('files that do not name their account', () => {
  const batch = { ...emptyBatch(), accounts: [{ externalId: 'file:date|amount', name: 'export.csv' }, { externalId: 'bank:12', name: 'Named', mask: '12' }], transactions: [row('file:date|amount', 'A'), row('bank:12', 'B')] }

  test('are filed under the chosen account, so two accounts with one layout never share a source', () => {
    const file = (id: string) => nameAccounts(batch, { 'file:date|amount': { use: id }, 'bank:12': { use: 'x' } }, new Set(['file:date|amount']), () => 'Checking')
    const { batch: out, choices } = file('one')
    expect(out.accounts.map((a) => [a.externalId, a.name])).toEqual([['account:one', 'Checking'], ['bank:12', 'Named']])
    expect(out.transactions.map((t) => t.account)).toEqual(['account:one', 'bank:12'])
    expect(choices).toEqual({ 'account:one': { use: 'one' }, 'bank:12': { use: 'x' } })
    expect(file('two').batch.accounts[0].externalId).toBe('account:two')
    expect(batch.transactions[0].account).toBe('file:date|amount')
  })
  test('rows without any account follow the only account of the file, and rows set aside keep their source', () => {
    const single = { ...batch, accounts: batch.accounts.slice(0, 1), transactions: [row(undefined, 'A')] }
    expect(nameAccounts(single, { 'file:date|amount': { create: { id: 'n', kind: 'checking' } } }, new Set(['file:date|amount']), () => 'New').batch.transactions[0].account).toBe('account:n')
    expect(nameAccounts(single, { 'file:date|amount': { ignore: true } }, new Set(['file:date|amount']), () => undefined).batch).toBe(single)
  })
  test('are recognised by what the readers write', () => {
    expect(isUnnamed({ externalId: 'qif:untitled' })).toBe(true)
    expect(isUnnamed({ externalId: 'pdf:bank:checking:unnumbered:2' })).toBe(true)
    expect(isUnnamed({ externalId: 'fidelity:x', mask: '1234' }, { issues: [{ code: 'account', message: '', blocking: false }] })).toBe(false)
    expect(isUnnamed({ externalId: 'qif:My savings' })).toBe(false)
  })
})
