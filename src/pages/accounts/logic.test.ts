import { describe, expect, it } from 'vitest'
import type { Change } from '@/core/store'
import { tradeToActivity } from '@/core/legacy'
import type { Account, Holding, LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export/backup'
import { balances, clearedBalance } from '@/engine'
import { account, goal, ledger, rec, tx } from '@/engine/fixtures'
import { baseDate, finishReconcile, numberText, parseNumber, planDelete, reconcile, toAccount, type AccountForm } from './logic'

const apply = (data: LedgerData, changes: Change[]): LedgerData => {
  const next = structuredClone(data) as unknown as Record<string, { id: string }[]>
  for (const c of changes) {
    next[c.table] = next[c.table].filter((r) => r.id !== c.id)
    if (c.row) next[c.table].push(c.row as { id: string })
  }
  return next as unknown as LedgerData
}
const holding: Holding = { id: 'h', accountId: 'inv', symbol: 'ABC', name: 'Abc', assetClass: 'other', color: '#000', prices: [{ date: '2026-01-05', price: 1200 }] }
const buy = tradeToActivity({ id: 'b', holdingId: 'h', date: '2026-01-05', kind: 'buy', shares: 10, price: 1000, fee: 0 }, 'inv')
const D = '2026-06-30'

const data = ledger({
  accounts: [
    account({ id: 'chk', kind: 'checking', openingBalance: 100000 }), account({ id: 'sav', kind: 'savings', openingBalance: 5000, openingDate: '2024-01-01' }),
    account({ id: 'loan', kind: 'loan', openingBalance: -50000 }), account({ id: 'inv', kind: 'investment', openingBalance: 20000 }),
    account({ id: 'inv2', kind: 'investment' }),
  ],
  holdings: [holding],
  recurring: [rec({ id: 'r-sav', type: 'transfer', toAccountId: 'sav', startDate: '2026-01-01' }), rec({ id: 'r-shop', startDate: '2026-01-01' })],
  transactions: [
    tx({ id: 'to-sav', date: '2026-02-01', amount: 3000, type: 'transfer', toAccountId: 'sav', recurringId: 'r-sav', status: 'reconciled' }),
    tx({ id: 'from-sav', date: '2026-02-02', amount: 700, type: 'transfer', accountId: 'sav', toAccountId: 'loan' }),
    tx({ id: 'sav-int', date: '2026-02-03', amount: 50, type: 'income', accountId: 'sav' }),
    tx({ id: 'shop', date: '2026-02-04', amount: 900, recurringId: 'r-shop' }),
  ],
  goals: [goal({ id: 'g', accountId: 'sav' })],
  activities: [
    buy,
    { id: 'd', accountId: 'inv', holdingId: 'h', date: '2026-02-05', kind: 'dividend', cash: 400, fee: 0, createdAt: 1 },
    { id: 's', accountId: 'inv', holdingId: 'h', date: '2026-02-06', kind: 'reinvest', quantity: '1', price: '4', cash: 0, fee: 0, createdAt: 2 },
    { id: 'c', accountId: 'inv', date: '2026-02-07', kind: 'contribution', cash: 900, fee: 0, createdAt: 3 },
  ],
  balanceSnapshots: [{ id: 'b1', accountId: 'inv', date: D, balance: 5, source: 'statement' }, { id: 'b2', accountId: 'sav', date: D, balance: 5, source: 'statement' }],
  retirementDetails: [{ id: 'r1', accountId: 'inv', asOf: D, origin: 'imported', vestedBalance: 5 }],
  sourceAccounts: [{ id: 'src', connectionId: 'manual', externalId: 'x', accountId: 'inv', name: 'Broker', lastSeenAt: 0 }],
  importBatches: [{ id: 'batch', createdAt: 0, connectionId: 'manual', kind: 'file', accountIds: ['inv'], counts: { processed: 0, created: 0, updated: 0, duplicates: 0, review: 0, rejected: 0, removed: 0 }, status: 'applied', warnings: [] }],
  scenarios: [{ id: 's', name: 'Plan', createdAt: 0, items: [
    { id: '1', enabled: true, name: 'x', kind: 'extra-debt', accountId: 'loan', monthly: 1, lumpSum: 0, date: D },
    { id: '2', enabled: true, name: 'y', kind: 'cancel-subscriptions', recurringIds: ['r-sav', 'r-shop'], date: D },
  ] }],
})

describe('planDelete', () => {
  for (const a of data.accounts) {
    it(`deleting ${a.id} leaves valid data and other balances unchanged`, () => {
      const next = apply(data, planDelete(data, a.id))
      expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
      const { [a.id]: _, ...others } = balances(data, D)
      expect(balances(next, D)).toEqual(others)
    })
  }
  it('clears or moves what statements and imports recorded', () => {
    const gone = apply(data, planDelete(data, 'inv'))
    expect([gone.activities, gone.retirementDetails, gone.balanceSnapshots.map((s) => s.id), gone.sourceAccounts[0].accountId]).toEqual([[], [], ['b2'], undefined])
    const merged = apply(data, planDelete(data, 'inv', 'inv2'))
    expect([merged.activities.every((a) => a.accountId === 'inv2'), merged.retirementDetails[0].accountId, merged.sourceAccounts[0].accountId]).toEqual([true, 'inv2', 'inv2'])
  })
  it('moving history combines the two balances', () => {
    for (const [from, to] of [['sav', 'chk'], ['chk', 'sav'], ['inv', 'inv2'], ['loan', 'chk']]) {
      const next = apply(data, planDelete(data, from, to))
      expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
      const before = balances(data, D)
      expect(balances(next, D)[to]).toBe(before[from] + before[to])
    }
  })
})

describe('reconcile', () => {
  it('finishes at zero and marks only the ticked items', () => {
    const d = ledger({
      accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 10000 })],
      transactions: [
        tx({ id: 'a', date: '2026-01-02', amount: 1000 }), tx({ id: 'b', date: '2026-01-03', amount: 500, status: 'pending' }),
        tx({ id: 'c', date: '2026-01-04', amount: 200, status: 'pending' }), tx({ id: 'late', date: '2026-02-01', amount: 9 }),
      ],
    })
    const s = { date: '2026-01-31', ending: 8500 }
    expect(reconcile(d, 'chk', s, {}).difference).toBe(-500)
    const done = reconcile(d, 'chk', s, { b: true })
    expect(done.difference).toBe(0)
    const next = apply(d, finishReconcile(d.accounts[0], s.date, done.items))
    expect(Object.fromEntries(next.transactions.map((t) => [t.id, t.status]))).toEqual({ a: 'reconciled', b: 'reconciled', c: 'pending', late: 'cleared' })
    expect(next.accounts[0].reconciledThrough).toBe('2026-01-31')
    expect(clearedBalance(next, 'chk', s.date)).toBe(8500)
    expect(reconcile(next, 'chk', s, {}).items.map((i) => i.tx.id)).toEqual(['c'])
  })
  it('still offers a transfer that the other account reconciled', () => {
    const t = data.transactions[0]
    expect(reconcile(data, 'sav', { date: D, ending: 0 }, {}).items.map((i) => i.tx.id)).toContain(t.id)
    const past = { ...data, accounts: data.accounts.map((a) => ({ ...a, reconciledThrough: '2026-02-28' })) }
    expect(reconcile(past, 'sav', { date: D, ending: 0 }, {}).items.map((i) => i.tx.id)).not.toContain(t.id)
  })
})

it('starts comparisons the day before the range, but not before any history', () => {
  expect(baseDate(data, '2026-02-01', D)).toBe('2026-01-31')
  expect(baseDate(data, '2020-01-01', D)).toBe('2024-01-01')
  expect(baseDate(data, '2020-01-01', D, (a) => a.id === 'chk')).toBe('2025-01-01')
})

it('parses decimals typed by people', () => {
  const both = { '5.9%': 5.9, '1,234.5678': 1234.5678, '1.234,5': 1234.5, '0,5': 0.5, '12,5': 12.5, '-0,125': -0.125, '0,125': 0.125, '0.125': 0.125, '1,234,567': 1234567, '1.234.567': 1234567, '12,34,567.5': 1234567.5, '1234,567': 1234.567, '1 234,5': 1234.5, '0,125,000': null, '1.2.3': null, abc: null, '': null }
  for (const locale of ['en-US', 'de-DE']) for (const [text, n] of Object.entries(both)) expect(parseNumber(text, locale), `${text} in ${locale}`).toBe(n)
})

it('reads one separator before three digits the way the ledger locale writes it', () => {
  expect(['1,234', '1.234', '-12,345'].map((s) => parseNumber(s, 'en-US'))).toEqual([1234, 1.234, -12345])
  expect(['1,234', '1.234', '-12,345'].map((s) => parseNumber(s, 'de-DE'))).toEqual([1.234, 1234, -12.345])
  for (const locale of ['en-US', 'de-DE']) for (const n of [5.125, 1234.567, 0.001, 1e-7, 1000]) expect(parseNumber(numberText(n, locale), locale)).toBe(n)
})

describe('toAccount', () => {
  const card: Account = {
    id: 'c', name: 'Card', kind: 'credit', institution: 'Bank', color: '#d67b2a', openingBalance: -5000, openingDate: '2026-01-01',
    apr: 19.9, minPayment: 2500, creditLimit: 500000, dueDay: 15, reconciledThrough: '2026-05-31', notes: 'Travel', archived: true, order: 3,
    institutionId: 'inst', currency: 'EUR', primarySource: 'conn', valuations: [{ date: '2026-01-01', value: 1 }],
  }
  const form: AccountForm = {
    kind: 'credit', name: 'Card', institution: 'Bank', color: '#d67b2a', opening: 5000, date: '2026-01-01',
    apr: 19.9, minimum: 2500, limit: 500000, dueDay: 15, tax: '', notes: 'Travel',
  }
  const fresh = { id: 'new', order: 9 }

  it('keeps every field, including ones the dialog does not know about', () => {
    const future = { ...card, futureField: 'kept' } as Account
    expect(toAccount(form, future, fresh)).toEqual(future)
  })

  it('drops fields that do not apply to the new kind', () => {
    const row = toAccount({ ...form, kind: 'loan', notes: ' ' }, card, fresh)
    expect(row).not.toHaveProperty('creditLimit')
    expect(row).not.toHaveProperty('notes')
    expect(row).toMatchObject({ kind: 'loan', apr: 19.9, minPayment: 2500, dueDay: 15, institutionId: 'inst' })
  })
})
