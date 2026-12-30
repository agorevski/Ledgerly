import { describe, expect, it } from 'vitest'
import type { Change } from '@/core/ledger'
import { tradeToActivity } from '@/core/legacy'
import type { Holding, LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export/backup'
import { balances, clearedBalance, reconcile } from '@/engine'
import { account, goal, ledger, rec, tx } from '@/engine/fixtures'
import { finishReconcile, planDelete } from './accounts'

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
      const next = apply(data, planDelete(data, a.id).changes)
      expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
      const { [a.id]: _, ...others } = balances(data, D)
      expect(balances(next, D)).toEqual(others)
    })
  }
  it('clears or moves what statements and imports recorded', () => {
    const gone = apply(data, planDelete(data, 'inv').changes)
    expect([gone.activities, gone.retirementDetails, gone.balanceSnapshots.map((s) => s.id), gone.sourceAccounts[0].accountId]).toEqual([[], [], ['b2'], undefined])
    const merged = apply(data, planDelete(data, 'inv', 'inv2').changes)
    expect([merged.activities.every((a) => a.accountId === 'inv2'), merged.retirementDetails[0].accountId, merged.sourceAccounts[0].accountId]).toEqual([true, 'inv2', 'inv2'])
  })
  it('moving history combines the two balances', () => {
    for (const [from, to] of [['sav', 'chk'], ['chk', 'sav'], ['inv', 'inv2'], ['loan', 'chk']]) {
      const next = apply(data, planDelete(data, from, to).changes)
      expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
      const before = balances(data, D)
      expect(balances(next, D)[to]).toBe(before[from] + before[to])
    }
  })
  it('previews only the cancellations removed from saved scenarios for the chosen destination', () => {
    for (const target of [undefined, 'chk', 'loan']) {
      const plan = planDelete(data, 'sav', target)
      const next = apply(data, plan.changes)
      const kept = target === 'loan'
      expect(plan.effects.filter((line) => line.includes('subscription cancellation'))).toEqual(
        kept ? [] : ['1 subscription cancellation will be removed from saved scenarios.'],
      )
      expect(next.scenarios[0].items[1]).toMatchObject({ recurringIds: kept ? ['r-sav', 'r-shop'] : ['r-shop'] })
      if (target === 'chk') {
        expect(plan.effects).toContain('2 transactions will move.')
        expect(plan.effects).toContain('1 transfer between these accounts will be removed because the two sides cancel out.')
        expect(next.transactions.map((t) => t.id)).not.toContain('to-sav')
      }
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
