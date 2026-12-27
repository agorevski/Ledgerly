import { describe as suite, expect, test } from 'vitest'
import { emptyBatch } from '@/integrations/core'
import type { ImportPlan, PlanItem } from '@/integrations/pipeline'
import { dateOrderOf, describe, isUnnamed, nameAccounts, needsDirection, needsMapping, originalFields, outcomeOf, possibleTransfers, settleStatement } from './logic'

const row = (account: string | undefined, description: string) => ({ ...(account ? { account } : {}), date: '2026-01-02', amount: -100, description, original: { description } })
const item = (key: string, more: Partial<PlanItem> = {}): PlanItem => ({ key, kind: 'transaction', index: 0, accountKey: 'a', action: 'create', fingerprint: '', ...more })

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

test('confirming a statement row makes it certain and keeps the original; the others stay doubtful', () => {
  const batch = { ...emptyBatch(), transactions: [{ ...row('a', 'Misread'), confidence: 0.4, merchant: 'Msrd' }, { ...row('a', 'Open'), confidence: 0.4 }] }
  const [fixed, open] = settleStatement(batch, { 'transaction:0': 'ok' }, { 'transaction:0': { amount: -900, merchant: undefined } }).transactions
  expect(fixed).toEqual({ account: 'a', date: '2026-01-02', amount: -900, description: 'Misread', original: { description: 'Misread' } })
  expect(open.confidence).toBe(0.4)
})

test('what the source leaves out is called unknown', () => {
  const holding = describe('holding', { date: '2026-01-02', security: { name: 'Stable fund' }, original: null }, () => '')
  expect([holding.amount, holding.unknown, holding.detail]).toEqual([undefined, 'Value unknown', ['Shares unknown', 'Cost unknown']])
  const buy = { date: '2026-01-02', kind: 'buy' as const, quantity: '2', description: 'x', original: null }
  expect(describe('activity', buy, () => 'Buy').unknown).toBe('Amount unknown')
  expect(describe('activity', { ...buy, kind: 'transfer-in', cash: 0 }, () => 'In')).not.toHaveProperty('amount')
})

test('undecided review rows wait, and rows that cannot be imported stay out whatever was chosen', () => {
  expect(outcomeOf(item('a', { action: 'review' }), undefined)).toBe('later')
  expect(outcomeOf(item('a', { action: 'review' }), { do: 'match', targetId: 't' })).toBe('match')
  expect(outcomeOf(item('a', { action: 'reject' }), { do: 'import' })).toBe('problem')
  expect(outcomeOf(item('a', { action: 'review', reason: 'ignored-account' }), { do: 'import' })).toBe('later')
})

test('a possible transfer inside one file is asked about once', () => {
  const side = (key: string, other: string) => item(key, { transfer: { state: 'possible', key: other, accountId: 'x', others: 0 } })
  const plan = { items: [side('t:0', 't:1'), side('t:1', 't:0'), item('t:2', { transfer: { state: 'certain', accountId: 'x', others: 0 } })] } as unknown as ImportPlan
  expect(possibleTransfers(plan).map((i) => i.key)).toEqual(['t:0'])
})

test('the column step appears only when something is open', () => {
  const mapping = { version: 1 as const, category: 'transactions' as const, headerRow: 0, columns: {}, dateOrder: 'mdy' as const, decimal: '.' as const, sign: 'signed' as const }
  const base = { format: { value: 'csv' as const, confidence: 1, reason: '' }, contains: [], issues: [], ready: true, mapping }
  expect(needsMapping(base)).toBe(false)
  expect(needsMapping({ ...base, mapping: { ...mapping, unsure: ['sign'] } })).toBe(true)
  expect(needsMapping({ ...base, ready: false })).toBe(true)
  expect(needsMapping({ ...base, mapping: undefined })).toBe(false)
})

test('original values of any shape become plain text', () => {
  expect(originalFields({ Amount: '-1.00', Empty: '', Nested: { a: 1 } })).toEqual([['Amount', '-1.00'], ['Nested', '{"a":1}']])
  expect(originalFields('12/01 CAFE 3.00')).toEqual([['Text', '12/01 CAFE 3.00']])
  expect(originalFields(null)).toEqual([])
})

test('the day order follows the locale', () => {
  expect([dateOrderOf('en-US'), dateOrderOf('en-GB'), dateOrderOf('de-DE')]).toEqual(['mdy', 'dmy', 'dmy'])
})

test('the way shares went is asked for where the kind can mean both', () => {
  const at = (kind: string, reason: PlanItem['reason'], more = {}) => needsDirection(item('activity:0', { kind: 'activity', reason, draft: { table: 'activities', row: { kind, ...more } as never } }))
  expect([at('merger', 'direction'), at('merger', 'missing-cash'), at('merger', 'missing-cash', { direction: 'in' }), at('buy', 'direction'), at('dividend', 'missing-cash')]).toEqual(['choose', 'choose', 'no', 'fixed', 'no'])
})
