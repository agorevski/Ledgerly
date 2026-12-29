import { describe, expect, it } from 'vitest'
import { put, type Change } from '@/core/store'
import { tradeToActivity, type LegacyTrade } from '@/core/legacy'
import type { Activity, Holding, LedgerData } from '@/core/types'
import { portfolio } from '@/engine'
import { account, ledger } from '@/engine/fixtures'
import { preview, shortage } from './activity'
import { addHolding, quotePlan, removeEntry, removeHolding, staleFor, withPrice } from './logic'

const t = (kind: LegacyTrade['kind'], date: string, shares: number): Activity => tradeToActivity({ id: `${kind}${date}`, holdingId: 'h', kind, date, shares, price: 100, fee: 0 }, 'inv')
const h: Holding = { id: 'h', accountId: 'inv', symbol: 'A', name: 'A', assetClass: 'other', color: '#000', prices: [{ date: '2026-01-10', price: 5 }] }

const apply = (data: LedgerData, changes: Change[]): LedgerData => {
  const next = { ...data } as unknown as Record<string, { id: string }[]>
  for (const c of changes) next[c.table] = [...next[c.table].filter((r) => r.id !== c.id), ...(c.row ? [c.row as { id: string }] : [])]
  return next as unknown as LedgerData
}

describe('selling more than is held', () => {
  const none = ledger({ accounts: [account({ id: 'inv', kind: 'investment' })], holdings: [h] })
  const check = (rows: Activity[]) => {
    const s = shortage(none, preview(none, rows.map((x) => put('activities', x))), 'h')
    return s && { date: s.date, held: s.held.toNumber() }
  }
  it('checks what was held on the date of each sale', () => {
    expect(check([t('buy', '2026-01-02', 5), t('sell', '2026-01-02', 5)])).toBeNull()
    expect(check([t('sell', '2026-01-01', 1), t('buy', '2026-01-02', 5)])).toMatchObject({ held: 0 })
    expect(check([t('buy', '2026-01-01', 0.1), t('buy', '2026-01-02', 0.2), t('sell', '2026-01-03', 0.3)])).toBeNull()
  })
  it('catches an earlier sale that leaves a later one short', () => {
    expect(check([t('buy', '2026-01-01', 10), t('sell', '2026-03-01', 8), t('sell', '2026-02-01', 3)])).toMatchObject({ date: '2026-03-01', held: 7 })
  })
})

describe('shares already owned', () => {
  const base = ledger({ accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 5000, openingDate: '2026-01-05' })] })
  const add = (owned: boolean) => apply(base, addHolding({ ...h, prices: [] }, { quantity: '100', price: '50', date: '2025-06-01', fee: 100 }, owned))
  const cash = (data: LedgerData) => portfolio(data, '2026-01-10').cash

  it('leave the cash as it was when added, corrected and deleted', () => {
    const data = add(true)
    expect(portfolio(data, '2026-01-10')).toMatchObject({ cash: 5000, holdingsValue: 500000, costBasis: 500100 })
    expect(cash(apply(data, [put('activities', { ...data.activities[0], quantity: '10', price: '5', costBasis: 5000 })]))).toBe(5000)
    for (const changes of [removeEntry(data, data.activities[0]), removeHolding(data, 'h')]) {
      const next = apply(data, changes)
      expect(portfolio(next, '2026-01-10').total).toBe(5000)
      expect(next.accounts).toEqual(base.accounts)
    }
  })
  it('have an unknown cost when the price is not known', () => {
    const data = apply(base, addHolding({ ...h, prices: [{ date: '2026-01-01', price: 600 }] }, { quantity: '100', price: null, date: '2025-06-01', fee: 0 }, true))
    expect(portfolio(data, '2026-01-10')).toMatchObject({ cash: 5000, holdingsValue: 60000, costBasis: 0, basis: 'unknown', unrealised: 0 })
  })
  it('differ from a purchase, which uses cash', () => expect(cash(add(false))).toBe(5000 - 500100))
})

describe('the price saved with a purchase', () => {
  const trade: Activity = { ...t('buy', '2026-01-10', 1), price: '0.05' }
  const own = { date: trade.date, price: 5 }
  const other = { date: '2026-01-12', price: 9 }
  const plan = (date: string, price: number, holding = h, others: { date: string; price: number }[] = []) => quotePlan(holding, others, own, { date, price })

  it('follows a corrected price or date', () => {
    expect(plan('2026-01-10', 5)).toMatchObject({ kind: 'none', decline: h })
    expect(plan('2026-01-10', 50)).toMatchObject({ kind: 'update', suggested: true, accept: { prices: [{ date: '2026-01-10', price: 50 }] }, decline: h })
    expect(plan('2026-01-11', 6)).toMatchObject({ kind: 'move', suggested: true, accept: { prices: [{ date: '2026-01-11', price: 6 }] } })
  })
  it('asks before replacing a price from elsewhere, and still drops its own', () => {
    const edited = { ...h, prices: [{ date: '2026-01-10', price: 7 }] }
    expect(plan('2026-01-10', 50, edited)).toMatchObject({ kind: 'replace', suggested: false, saved: 7, accept: { prices: [{ price: 50 }] }, decline: edited })
    expect(plan('2026-01-12', 5, { ...h, prices: [...h.prices, other] })).toMatchObject({
      kind: 'replace', suggested: false, saved: 9, dropped: '2026-01-10', accept: { prices: [{ date: '2026-01-12', price: 5 }] }, decline: { prices: [other] },
    })
    expect(plan('2026-01-11', 5, h, [own])).toMatchObject({ kind: 'add', suggested: false, decline: h })
  })
  it('is offered for a new purchase and removed with a deleted one', () => {
    expect(quotePlan(h, [], undefined, { date: '2026-01-11', price: 8 })).toMatchObject({ kind: 'add', suggested: true })
    expect(quotePlan(h, [], undefined, { date: '2026-01-10', price: 8 })).toMatchObject({ kind: 'replace', suggested: false })
    const after = (holding: Holding) => apply(ledger({ holdings: [holding], activities: [trade] }), removeEntry(ledger({ holdings: [holding], activities: [trade] }), trade)).holdings[0].prices
    expect(after(h)).toEqual([])
    expect(after({ ...h, prices: [{ date: '2026-01-10', price: 7 }] })).toHaveLength(1)
  })
})

it('keeps one price per date in order and flags old ones', () => {
  expect(withPrice(withPrice(h, '2026-01-01', 4), '2026-01-10', 6).prices).toEqual([{ date: '2026-01-01', price: 4 }, { date: '2026-01-10', price: 6 }])
  expect(staleFor({ shares: 1, priceDate: '2026-01-10' }, '2026-01-17')).toBeNull()
  expect(staleFor({ shares: 1, priceDate: '2026-01-10' }, '2026-01-18')).toBe(8)
  expect(staleFor({ shares: 0 }, '2026-01-18')).toBeNull()
})
