import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'
import type { Change } from '@/core/store'
import type { Connection, LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export'
import { createSampleData } from '@/data/sample'
import { budget, ledger, tx } from '@/engine/fixtures'
import { orderRules } from '@/integrations/pipeline'
import { createKeyStore } from '@/integrations/providers/plaid/keys'
import { mergeCategory } from '@/data/categories'
import { ruleMatches } from '@/integrations/pipeline'
import { bankState, budgetOutcome, forgetPairing, privacyText, buildRule, categoryUsage, moveRule, ruleErrors, ruleForm } from './logic'

const apply = (data: LedgerData, changes: Change[]): LedgerData => {
  const next = { ...data } as Record<string, unknown>
  for (const c of changes) {
    const rows = (next[c.table] as { id: string }[]).filter((r) => r.id !== c.id)
    next[c.table] = c.row ? [...rows, c.row] : rows
  }
  return next as unknown as LedgerData
}

test('merging away any sample category leaves a valid ledger with no references', () => {
  const data = createSampleData('2026-12-27')
  for (const c of data.categories) {
    const target = data.categories.find((x) => x.kind === c.kind && x.id !== c.id)!
    const next = apply(data, mergeCategory(data, c.id, target.id))
    expect(categoryUsage(next).has(c.id)).toBe(false)
    expect(next.categories.some((x) => x.id === c.id)).toBe(false)
    expect(validateLedger(next).errors).toEqual([])
  }
})

test('merging handles splits, budgets and duplicate rules', () => {
  const data = ledger({
    transactions: [tx({ id: 't', date: '2026-01-01', amount: 300, splits: [{ id: 'a', categoryId: 'food', amount: 100 }, { id: 'b', categoryId: 'home', amount: 200 }] })],
    budgets: [budget({ id: 'b1', categoryId: 'food', amount: 100 }), budget({ id: 'b2', categoryId: 'home', amount: 250 })],
    rules: [{ id: 'r1', match: 'Shop', categoryId: 'food' }, { id: 'r2', match: 'shop ', categoryId: 'home' }, { id: 'r3', match: 'deli', categoryId: 'food' }],
  })
  expect(budgetOutcome(data, 'food', 'home')).toBe('added')
  const next = apply(data, mergeCategory(data, 'food', 'home'))
  expect(next.transactions[0].splits!.map((s) => s.categoryId)).toEqual(['home', 'home'])
  expect(next.budgets).toMatchObject([{ id: 'b2', amount: 350 }])
  expect(next.rules.map((r) => r.id).sort()).toEqual(['r2', 'r3'])
  const yearly = { ...data, budgets: [data.budgets[0], { ...data.budgets[1], period: 'yearly' as const }] }
  expect(budgetOutcome(yearly, 'food', 'home')).toBe('removed')
  expect(apply(yearly, mergeCategory(yearly, 'food', 'home')).budgets).toMatchObject([{ id: 'b2', amount: 250 }])
})

test('rules fill only uncategorised transactions of the right type, longest text first', () => {
  const data = ledger({
    rules: [{ id: '1', match: 'corner', categoryId: 'home' }, { id: '2', match: 'Corner Deli', categoryId: 'food' }],
    transactions: [
      tx({ id: 'a', date: '2026-01-01', amount: 1, payee: 'CORNER DELI 12' }), tx({ id: 'b', date: '2026-01-01', amount: 1, payee: 'Corner deli', categoryId: 'home' }),
      tx({ id: 'c', date: '2026-01-01', amount: 1, payee: 'Corner deli', type: 'income' }),
    ],
  })
  expect(ruleMatches(data).map((m) => [m.tx.id, m.rule.categoryId])).toEqual([['a', 'food']])
})

test('rules with conditions survive editing, and each condition is applied', () => {
  const rule = { id: 'r', match: 'Shop', categoryId: 'food', when: { payee: { op: 'starts' as const, value: 'Shop' }, amount: { min: 1000, max: 2000 }, accountIds: ['a', 'b'], direction: 'out' as const }, classification: 'expense' as const }
  expect(buildRule(ruleForm(rule), 'r')).toEqual(rule)
  const only = { id: 's', match: '', categoryId: 'home', when: { amount: { min: 5000 } } }
  expect(buildRule(ruleForm(only), 's')).toEqual(only)
  const row = (id: string, amount: number, more = {}) => tx({ id, date: '2026-01-01', amount, payee: 'Shop 1', accountId: 'a', ...more })
  const data = ledger({
    rules: [rule, only],
    transactions: [row('in-range', 1500), row('too-small', 999), row('other-account', 1500, { accountId: 'c' }), row('middle', 1500, { payee: 'The Shop' }), row('large', 5000)],
  })
  expect(ruleMatches(data).map((m) => [m.tx.id, m.rule.id])).toEqual([['in-range', 'r'], ['large', 's']])
})

test('rules that differ only in conditions are not duplicates, also when categories are merged', () => {
  const small = { id: 'r1', match: 'Shop', categoryId: 'food', when: { amount: { max: 1000 } } }
  const large = { id: 'r2', match: 'Shop', categoryId: 'home', when: { amount: { min: 1001 } } }
  expect(ruleErrors([small], ruleForm(large))).toEqual({})
  expect(ruleErrors([small], ruleForm(small)).text).toBeTruthy()
  expect(ruleErrors([], { ...ruleForm(), categoryId: 'food' }).text).toBeTruthy()
  expect(ruleErrors([], { ...ruleForm(large), max: 5 }).amount).toBeTruthy()
  const data = ledger({ rules: [small, large] })
  expect(apply(data, mergeCategory(data, 'food', 'home')).rules.map((r) => r.id).sort()).toEqual(['r1', 'r2'])
})

test('moving a rule numbers all rules of the user and leaves learned ones last', () => {
  const rules = [{ id: 'long', match: 'corner deli', categoryId: 'food' }, { id: 'short', match: 'deli', categoryId: 'home' }, { id: 'learned', match: 'zzzzzzzzzzzzzzzzzz', categoryId: 'home', learned: true }]
  const moved = moveRule(rules, 'short', -1)
  const next = rules.map((r) => moved.find((m) => m.id === r.id) ?? r)
  expect(orderRules(next).map((r) => r.id)).toEqual(['short', 'long', 'learned'])
  expect(moveRule(next, 'short', -1)).toEqual([])
})

test('the privacy text follows every state of a connection', () => {
  const connection = (status: Connection['status']) => ({ id: status, providerId: 'plaid', name: 'Bank', status, createdAt: 1, schedule: 'manual' as const })
  expect(bankState([])).toBe('never')
  for (const status of ['connected', 'needs-login', 'error'] as const) expect(bankState([connection('disconnected'), connection(status)])).toBe('connected')
  expect(bankState([connection('disconnected')])).toBe('past')
})

test('the privacy text takes names and facts from the providers', () => {
  const setup = { summary: '', details: [{ title: 'Shared', points: ['Hub gets your balances.'] }], enabled: () => true, inspect: () => Promise.reject(new Error()) }
  expect(privacyText('connected', [{ name: 'Hub', setup }])).toMatchObject({ title: 'You have connected a bank through Hub.', text: 'Hub gets your balances.' })
  expect(privacyText('connected', [{ name: 'Hub' }, { name: 'Other' }]).title).toContain('Hub and Other')
  expect(privacyText('past', [{ name: 'Hub' }]).text).toContain('through Hub')
  for (const state of ['connected', 'past', 'never'] as const) expect(JSON.stringify(privacyText(state, []))).not.toMatch(/undefined|Plaid/)
})

test('erasing forgets the key of the local service as well as the note about it', async () => {
  const removed: string[] = []
  vi.stubGlobal('localStorage', { removeItem: (k: string) => removed.push(k) })
  const keys = createKeyStore()
  await keys.set({ id: 'a', url: 'http://127.0.0.1:47321', key: {} as CryptoKey })
  await forgetPairing()
  expect([await keys.get(), removed]).toEqual([undefined, ['ledgerly.plaid-service']])
  vi.unstubAllGlobals()
})
