import { describe, expect, test } from 'vitest'
import type { Change } from '@/core/store'
import type { LedgerData, Transaction } from '@/core/types'
import { balanceAt } from '@/engine'
import { account, ledger, tx } from '@/engine/fixtures'
import { prepareImport, toTransactions } from './import'
import { validateLedger } from './export'
import { openingChanges, planOpenings, type OpeningChoice, type TransactionChange } from './opening'

const D = '2026-12-27'
const apply = (data: LedgerData, changes: Change[]): LedgerData => {
  const next = { ...data } as unknown as Record<string, { id: string }[]>
  for (const c of changes) next[c.table] = [...next[c.table].filter((r) => r.id !== c.id), ...(c.row ? [c.row as { id: string }] : [])]
  return next as unknown as LedgerData
}
/** Saves as the dialogs do: rows and accounts in one batch. */
const save = (data: LedgerData, changes: TransactionChange[], choices: Record<string, OpeningChoice> = {}) => {
  const next = apply(data, [
    ...changes.map(({ before, after }) => ({ table: 'transactions', id: (after ?? before)!.id, row: after ?? null }) as Change),
    ...openingChanges(data, changes, planOpenings(data, changes, D), choices),
  ])
  expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
  return next
}
const add = (data: LedgerData, rows: Transaction[], choices?: Record<string, OpeningChoice>) => save(data, rows.map((after) => ({ after })), choices)
const start = (balance = 100000, kind: 'checking' | 'credit' | 'loan' = 'checking') =>
  ledger({ accounts: [account({ id: 'chk', kind, openingBalance: balance, openingDate: D }), account({ id: 'sav', kind: 'savings', openingBalance: 50000, openingDate: '2026-12-10' })] })
const today = (d: LedgerData, id = 'chk') => balanceAt(d, id, D)
const pay = tx({ id: 'pay', date: '2026-11-15', amount: 200000, type: 'income' })
const rent = tx({ id: 'rent', date: '2026-12-01', amount: 50000 })

describe('entries dated before a known balance', () => {
  test('importing history keeps the balance and moves the opening balance back', () => {
    const data = start()
    const rows = prepareImport([{ line: 1, date: '2026-11-15', amount: 200000, payee: 'Pay' }, { line: 2, date: '2026-12-01', amount: -50000, payee: 'Rent' }], 'chk', data)
    const next = add(data, toTransactions(rows, { accountId: 'chk', categories: data.categories, now: 0 }))
    expect(today(next)).toBe(100000)
    expect(next.accounts.find((a) => a.id === 'chk')).toMatchObject({ openingBalance: -50000, openingDate: '2026-11-15' })
    expect(balanceAt(next, 'chk', '2026-11-30')).toBe(150000)
  })

  test('files may arrive in any order', () => {
    expect(today(add(add(start(), [pay]), [rent]))).toBe(100000)
    expect(today(add(add(start(), [rent]), [pay]))).toBe(100000)
  })

  test('entries on or after the day count on top', () => {
    const next = add(add(start(), [pay]), [tx({ date: D, amount: 500 })])
    expect(today(next)).toBe(99500)
    expect(planOpenings(start(), [{ after: tx({ date: D, amount: 500 }) }], D)).toEqual([])
  })

  test('a transfer is judged separately for each account', () => {
    const move = (date: string) => tx({ date, type: 'transfer', amount: 30000, toAccountId: 'sav' })
    const between = add(start(), [move('2026-12-20')])
    expect([today(between), today(between, 'sav')]).toEqual([100000, 80000])
    const before = add(start(), [move('2026-12-01')])
    expect([today(before), today(before, 'sav')]).toEqual([100000, 50000])
  })

  test('splits, refunds, cards and loans', () => {
    const split = tx({ date: '2026-12-01', amount: 300, splits: [{ id: '1', categoryId: 'food', amount: 100 }, { id: '2', categoryId: 'home', amount: 200 }] })
    const refund = tx({ date: '2026-12-02', amount: -1000 })
    for (const kind of ['credit', 'loan'] as const) {
      const next = add(start(-80000, kind), [split, refund, tx({ date: '2026-12-03', type: 'transfer', amount: 5000, accountId: 'sav', toAccountId: 'chk' })])
      expect(today(next)).toBe(-80000)
      expect(next.accounts.find((a) => a.id === 'chk')!.openingBalance).toBe(-80000 + 300 - 1000 - 5000)
    }
  })

  test('edits and deletions across the date', () => {
    const data = add(start(), [pay, rent])
    const later = save(data, [{ before: rent, after: { ...rent, date: D } }])
    expect(today(later)).toBe(50000)
    expect(today(save(later, [{ before: { ...rent, date: D }, after: rent }]))).toBe(100000)
    expect(today(save(data, [{ before: rent, after: { ...rent, amount: 70000 } }]))).toBe(100000)
    expect(today(save(data, [{ before: rent }]))).toBe(100000)
    expect(save(data, [{ before: pay, after: { ...pay, date: '2026-11-01' } }]).accounts.find((a) => a.id === 'chk')!.openingDate).toBe('2026-11-01')
    expect(planOpenings(data, [{ before: rent, after: { ...rent, categoryId: 'food' } }], D)).toEqual([])
    const moved = save(data, [{ before: rent, after: { ...rent, accountId: 'sav' } }])
    expect([today(moved), today(moved, 'sav')]).toEqual([100000, 50000])
  })

  test('asks when the opening balance may be blank or historical', () => {
    const [blank] = planOpenings(start(0), [{ after: pay }], D)
    expect(blank).toMatchObject({ automatic: null, doubt: 'zero', outcomes: { included: { today: 0 }, added: { today: 200000 } } })
    expect(() => openingChanges(start(0), [{ after: pay }], [blank])).toThrow('Choose')
    const used = { ...start(), transactions: [tx({ date: D, amount: 100 })] }
    expect(planOpenings(used, [{ after: pay }], D)[0]).toMatchObject({ automatic: null, doubt: 'in-use' })
    const added = add(used, [pay], { chk: 'added' })
    expect(today(added)).toBe(299900)
    expect(planOpenings(added, [{ after: rent }], D)).toEqual([])
    expect(today(add(used, [pay], { chk: 'included' }))).toBe(99900)
  })

  test('heals an account where earlier entries were already added on top', () => {
    const broken = { ...start(), transactions: [pay] }
    expect(today(broken)).toBe(300000)
    expect(today(add(broken, [rent], { chk: 'included' }))).toBe(100000)
  })

  test('deciding that a kept balance was wrong changes it for good', () => {
    const next = add(add(start(), [pay]), [rent], { chk: 'added' })
    expect(today(next)).toBe(50000)
    expect(today(add(next, [tx({ date: '2026-12-05', amount: 700 })]))).toBe(50000)
  })

  test('an opening balance corrected later is respected', () => {
    const data = add(start(), [pay])
    const corrected = { ...data, accounts: data.accounts.map((a) => (a.id === 'chk' ? { ...a, openingBalance: a.openingBalance + 1000 } : a)) }
    expect(today(add(corrected, [rent]))).toBe(101000)
  })
})
