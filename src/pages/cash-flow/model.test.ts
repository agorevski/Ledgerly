import { describe, expect, it } from 'vitest'
import { emptyData } from '@/core/store'
import type { Account, AccountKind, LedgerData, Recurring, TxType } from '@/core/types'
import { createSampleData } from '@/data/sample'
import { forecast, liquidAt, whatIf } from '@/engine'
import { cashEvents, lowCash, monthRows, pastBalances, valueOf } from './model'

const today = '2026-12-27'
const account = (id: string, kind: AccountKind, openingBalance: number): Account =>
  ({ id, name: id, kind, institution: '', color: '', openingBalance, openingDate: '2026-12-01', archived: false, order: 0 })
const every = (id: string, type: TxType, amount: number, accountId: string, toAccountId?: string): Recurring =>
  ({ id, name: id, type, amount, accountId, toAccountId, frequency: 'monthly', startDate: '2026-12-20', nextDate: '2026-12-20', autopay: false, isSubscription: false, paused: false }) as Recurring
const ledger = (recurring: Recurring[]): LedgerData => ({
  ...emptyData(), recurring,
  accounts: [account('chk', 'checking', 50000), account('sav', 'savings', 900000), account('card', 'credit', 0), account('inv', 'investment', 500000), account('loan', 'loan', -9000000)],
})

describe('cash flow model', () => {
  it('lists events that add up to the forecast for both balances', () => {
    const data = ledger([
      every('pay', 'income', 300000, 'chk'), every('rent', 'expense', 120000, 'chk'), every('phone', 'expense', 5000, 'card'), every('interest', 'income', 700, 'sav'),
      every('save', 'transfer', 20000, 'chk', 'sav'), every('invest', 'transfer', 10000, 'sav', 'inv'), every('sell', 'transfer', 4000, 'inv', 'chk'),
      every('car', 'transfer', 30000, 'chk', 'loan'), every('boat', 'transfer', 9000, 'sav', 'loan'), every('advance', 'transfer', 2500, 'card', 'chk'),
    ])
    const f = forecast(data, today, { months: 6 })
    for (const m of ['all', 'spendable'] as const) {
      const events = cashEvents(data, today, f.end, m)
      let sum = valueOf(f.points[0], m)
      for (const p of f.points) {
        for (const e of events) if (e.date === p.date) sum += e.amount
        expect([m, p.date, sum]).toEqual([m, p.date, valueOf(p, m)])
      }
    }
    expect(cashEvents(data, today, f.end, 'all').some((e) => e.id.startsWith('save'))).toBe(false)
    expect(cashEvents(data, today, f.end, 'all')[0]).toMatchObject({ date: '2026-12-28', late: '2026-12-20' })
  })

  it('warns only when checking and cash fall below the low mark', () => {
    expect(lowCash(forecast(ledger([]), today))).toBeNull()
    expect(lowCash(forecast(ledger([every('rent', 'expense', 20250, 'chk')]), today))).toMatchObject({ state: 'out', from: '2027-02-20' })
    expect(lowCash(forecast(ledger([{ ...every('rent', 'expense', 45000, 'chk'), endDate: '2026-12-31' }]), today))).toMatchObject({ state: 'low', from: '2026-12-28' })
  })

  it('matches the ledger, the monthly totals and the simulator baseline', () => {
    const data = createSampleData(today)
    const f = forecast(data, today, { months: 12 })
    const past = pastBalances(data, today, 90)
    expect(past[past.length - 1]).toEqual(f.points[0])
    expect(past[0].balance).toBe(liquidAt(data, past[0].date))
    for (const r of monthRows(f)) expect(r.moneyIn - r.moneyOut).toBe(r.net)
    expect(whatIf(data, data.scenarios[0].items, today, { months: 12 }).baseline).toEqual(f)
  })
})
