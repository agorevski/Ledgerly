import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { planTransaction } from '@/app/recurring'
import { entriesBySource } from '@/app/sources'
import { autopayDue } from '@/engine'
import type { Account, Category, Transaction, TransactionFields } from '@/core/types'
import { validateLedger } from '@/data/export'
import { emptyData, snapshot, useLedger } from '@/core/store'
import { createMatcher, parseFilters, sortTransactions, type Lookup } from './filters'
import { createClassifier } from '@/integrations/pipeline/classify'
import { knownPayees, manualCopy, mergeTags, remainder, suggestPayees, toForm, toRecurring, toTransaction, usualCategory, validateForm } from './form'

const account = (id: string, name: string): Account =>
  ({ id, name, kind: 'checking', institution: '', color: '#000', openingBalance: 0, openingDate: '2026-01-01', archived: false, order: 0 })
const category = (id: string, name: string, kind: Category['kind'] = 'expense'): Category => ({ id, name, kind, icon: 'tag', color: '#000' })
const accounts = [account('a', 'Everyday'), account('b', 'Savings')]
const categories = [category('food', 'Groceries'), category('fun', 'Fun'), category('pay', 'Salary', 'income')]
const lookup: Lookup = { accounts: new Map(accounts.map((x) => [x.id, x])), categories: new Map(categories.map((x) => [x.id, x])) }

let n = 0
const tx = (p: TransactionFields): Transaction =>
  ({ id: `t${++n}`, date: '2026-03-10', type: 'expense', amount: 1000, accountId: 'a', payee: 'Corner Shop', tags: [], status: 'cleared', createdAt: n, ...p }) as Transaction
const run = (query: string, list: Transaction[]) =>
  list.filter(createMatcher(parseFilters(new URLSearchParams(query), accounts, categories), lookup)).map((t) => t.id)
const options = { id: 'x', now: 5, accountName: (id: string) => lookup.accounts.get(id)?.name }

describe('filters', () => {
  const split = tx({ id: 'split', amount: 3000, splits: [{ id: '1', categoryId: 'food', amount: 1000 }, { id: '2', categoryId: 'fun', amount: 2000 }] })
  const bare = tx({ id: 'bare', payee: 'Mystery', tags: ['trip'] })
  const move = tx({ id: 'move', type: 'transfer', toAccountId: 'b', payee: 'Set aside' })
  const refund = tx({ id: 'refund', amount: -8900, categoryId: 'fun', payee: 'Corner  shop' })
  const all = [split, bare, move, refund]

  it('matches split lines by category and leaves transfers out of uncategorised', () => {
    expect(run('category=fun', all)).toEqual(['split', 'refund'])
    expect(run('category=none', all)).toEqual(['bare'])
  })
  it('finds a transfer from either account', () => expect(run('account=b', all)).toEqual(['move']))
  it('compares amounts by size, so refunds are found', () => expect(run('min=80&max=89', all)).toEqual(['refund']))
  it('needs every search word, across fields', () => {
    expect(run('q=groceries+corner', all)).toEqual(['split'])
    expect(run('q=89.00', all)).toEqual(['refund'])
  })
  it('matches a merchant exactly, ignoring case and spacing', () => expect(run('payee=corner+shop', all)).toEqual(['split', 'refund']))
  it('ignores ids that no longer exist', () => expect(run('category=gone&account=gone&type=odd', all)).toHaveLength(4))
  it('sorts by signed amount, newest first within ties', () => {
    const older = tx({ id: 'older', date: '2026-03-01', payee: 'Mystery' })
    const ids = sortTransactions([older, ...all], { key: 'amount', desc: true }, lookup).map((t) => t.id)
    expect(ids).toEqual(['refund', 'move', 'bare', 'older', 'split'])
  })
})

describe('form', () => {
  it('copies a synced split as a new manual entry without unlinking edits to the original', () => {
    const original = tx({ batchId: 'sync', importId: 'bank-row', recurringId: 'r', checkNumber: '123', status: 'reconciled',
      splits: [{ id: 's1', categoryId: 'food', amount: 300 }, { id: 's2', categoryId: 'fun', amount: 700, note: 'gift' }] })
    const defaults = manualCopy(original, '2026-04-01')
    const form = toForm(defaults, { date: '', accountId: '' })
    const copy = toTransaction({ ...form, accountId: 'b' }, defaults, options)
    expect(copy).toMatchObject({ date: '2026-04-01', status: 'pending', createdAt: options.now, splits: [{ amount: 300 }, { amount: 700, note: 'gift' }] })
    expect(copy.id).not.toBe(original.id)
    expect(new Set([...original.splits!, ...copy.splits!].map((s) => s.id)).size).toBe(4)
    for (const key of ['importId', 'batchId', 'recurringId', 'checkNumber']) expect(copy).not.toHaveProperty(key)
    const edited = toTransaction({ ...toForm(original, original), notes: 'edited' }, original, { ...options, id: original.id })
    expect(edited).toEqual({ ...original, notes: 'edited' })
    const data = { ...emptyData(), transactions: [edited, copy] }
    expect(entriesBySource(data, 'b')).toEqual({ byHand: 1, counts: new Map() })
  })

  it('creates a backdated series, due payments and a single opening adjustment in one undoable edit', async () => {
    const today = '2026-03-10'
    const row = tx({ date: '2026-01-10', amount: 500 })
    const item = toRecurring(row, 'monthly', true, 'series')
    await useLedger.getState().replaceAll({ ...emptyData(), accounts: [{ ...accounts[0], openingDate: '2026-03-01', openingBalance: 10000 }] })
    const original = snapshot()
    const plan = planTransaction(original, today, undefined, row, item)
    expect(plan.nextDate).toBe('2026-04-10')
    expect(plan.plans[0].entries).toBe(2)
    await useLedger.getState().commit('Add transaction', plan.changes({}))
    const saved = snapshot()
    expect(saved.transactions.map((t) => t.date).sort()).toEqual(['2026-01-10', '2026-02-10', today])
    expect(saved.transactions.every((t) => t.recurringId === item.id)).toBe(true)
    expect(saved.accounts[0].openingBalance).toBe(11000)
    expect(saved.balanceSnapshots[0].balance).toBe(10000)
    expect(saved.recurring[0].nextDate).toBe('2026-04-10')
    expect(autopayDue(saved, today).transactions).toEqual([])
    useLedger.getState().undo()
    expect(snapshot()).toEqual(original)
  })

  it('round-trips a split refund with fields the form does not show', () => {
    const original = tx({ amount: -3000, importId: 'k', recurringId: 'r', notes: 'n', splits: [{ id: '1', categoryId: 'food', amount: -1000, note: 'x' }, { id: '2', categoryId: 'fun', amount: -2000 }] })
    const form = toForm(original, { date: '2026-01-01', accountId: 'a' })
    expect(form).toMatchObject({ amount: 3000, negative: true })
    expect(remainder(form)).toBe(0)
    expect(toTransaction(form, original, { ...options, id: original.id })).toEqual(original)
  })
  it('blocks saving until the splits reach the amount', () => {
    const form = { ...toForm(tx({ amount: 1000 }), { date: '', accountId: '' }), splits: [{ id: '1', categoryId: 'food', amount: 400 }, { id: '2', categoryId: 'fun', amount: 599 }] }
    expect(validateForm(form).splits).toBeTruthy()
    form.splits[1].amount = 600
    expect(validateForm(form)).toEqual({})
  })
  it('drops the category and splits when an expense becomes a transfer', () => {
    const original = tx({ categoryId: 'food', amount: -500 })
    const saved = toTransaction({ ...toForm(original, { date: '', accountId: '' }), type: 'transfer', payee: '', toAccountId: 'b' }, original, options)
    expect(saved).toMatchObject({ type: 'transfer', amount: 500, toAccountId: 'b', payee: 'Transfer to Savings' })
    expect(saved).not.toHaveProperty('categoryId')
  })
  it('keeps a half-typed tag and skips repeats', () => expect(mergeTags(['Trip'], 'trip, #work ,')).toEqual(['Trip', 'work']))

  it.each([
    ['monthly', '2026-01-31', '2026-02-28'], ['weekly', '2026-12-28', '2027-01-04'], ['yearly', '2028-02-29', '2029-02-28'],
    ['semimonthly', '2026-03-20', '2026-04-05'], ['semimonthly', '2026-03-01', '2026-03-16'],
  ] as const)('repeats %s after %s on %s, in a form backups accept', (frequency, date, next) => {
    const t = { ...tx({ date, categoryId: 'food' }), recurringId: 'r' }
    const item = toRecurring(t, frequency, false, 'r')
    expect(item).toMatchObject({ startDate: date, nextDate: next })
    expect(validateLedger({ ...emptyData(), accounts, categories, transactions: [t], recurring: [item] }).errors).toEqual([])
  })
})

it('suggests merchants by prefix, then by use, with the latest spelling', () => {
  const known = knownPayees([
    tx({ payee: 'STARBUCKS', date: '2026-01-01' }), tx({ payee: 'Starbucks', date: '2026-02-01' }), tx({ payee: 'Costar' }), tx({ payee: 'Costar' }), tx({ payee: 'Costar' }),
  ])
  expect(suggestPayees(known, 'star').map((k) => k.payee)).toEqual(['Starbucks', 'Costar'])
})

describe('category suggestion', () => {
  const rent = category('rent', 'Rent')
  const all = new Map([...categories, rent].map((c) => [c.id, c]))
  const rules = [
    { id: 'big', order: 0, match: '', categoryId: 'rent', when: { payee: { op: 'contains' as const, value: 'landlord' }, amount: { min: 50000 } } },
    { id: 'small', order: 1, match: 'landlord', categoryId: 'fun' },
  ]
  const suggest = (amount: number | null, accountId = 'a') => usualCategory(
    createClassifier({ categories: [...all.values()], rules, transactions: [] }).classify, all,
    { type: 'expense', amount, negative: false, payee: 'Landlord LLC', accountId },
  )?.id

  it('applies conditioned rules to typed entries, as on import', () => {
    expect(suggest(120000)).toBe('rent')
    expect(suggest(2000)).toBe('fun')
    expect(suggest(null)).toBe('fun')
  })
})
