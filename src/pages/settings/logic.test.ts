import { expect, test } from 'vitest'
import type { Change } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export'
import { createSampleData } from '@/data/sample'
import { budget, ledger, tx } from '@/engine/fixtures'
import { budgetOutcome, categoryUsage, mergeCategory, ruleMatches } from './logic'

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
  expect(ruleMatches(data).map((m) => [m.tx.id, m.categoryId])).toEqual([['a', 'food']])
})
