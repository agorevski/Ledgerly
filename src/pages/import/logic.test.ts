import { describe as suite, expect, test } from 'vitest'
import { emptyBatch } from '@/integrations/core'
import type { ImportPlan, PlanItem } from '@/integrations/pipeline'
import { dateOrderOf, describe, needsDirection, needsMapping, originalFields, outcomeOf, possibleTransfers, settleStatement } from './logic'

const row = (account: string | undefined, description: string) => ({ ...(account ? { account } : {}), date: '2026-01-02', amount: -100, description, original: { description } })
const item = (key: string, more: Partial<PlanItem> = {}): PlanItem => ({ key, kind: 'transaction', index: 0, accountKey: 'a', action: 'create', fingerprint: '', ...more })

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
