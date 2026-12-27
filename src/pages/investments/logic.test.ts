import { describe, expect, it } from 'vitest'
import type { Account, Holding, Trade } from '@/core/types'
import { portfolio } from '@/engine'
import { account, ledger } from '@/engine/fixtures'
import { addHolding, oversold, sharesOn, staleFor, withPrice } from './logic'

const t = (kind: Trade['kind'], date: string, shares: number): Trade => ({ id: `${kind}${date}`, holdingId: 'h', kind, date, shares, price: 100, fee: 0 })
const h: Holding = { id: 'h', accountId: 'inv', symbol: 'A', name: 'A', assetClass: 'other', color: '#000', prices: [{ date: '2026-01-10', price: 5 }] }

describe('oversold', () => {
  it('checks what was held on the date of each sale', () => {
    expect(oversold([t('buy', '2026-01-02', 5), t('sell', '2026-01-02', 5)])).toBeNull()
    expect(oversold([t('sell', '2026-01-01', 1), t('buy', '2026-01-02', 5)])).toMatchObject({ held: 0 })
    expect(oversold([t('buy', '2026-01-01', 0.1), t('buy', '2026-01-02', 0.2), t('sell', '2026-01-03', 0.3)])).toBeNull()
  })
  it('catches an earlier sale that leaves a later one short', () => {
    const trades = [t('buy', '2026-01-01', 10), t('sell', '2026-03-01', 8), t('sell', '2026-02-01', 3)]
    expect(oversold(trades)).toMatchObject({ trade: { date: '2026-03-01' }, held: 7 })
    expect(sharesOn(trades, '2026-02-15')).toBe(7)
  })
})

it('adds shares already owned without touching the cash in the account', () => {
  const base = ledger({ accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 5000, openingDate: '2026-01-05' })] })
  const add = (owned: boolean) => {
    const changes = addHolding(base.accounts[0], h, { shares: 10, price: 200, date: '2025-06-01', fee: 100 }, owned)
    const row = (table: string) => changes.filter((c) => c.table === table).map((c) => c.row)
    const data = { ...base, holdings: row('holdings') as Holding[], trades: row('trades') as Trade[], accounts: (row('accounts')[0] ? row('accounts') : base.accounts) as Account[] }
    return portfolio(data, '2026-01-10')
  }
  expect(add(true)).toMatchObject({ cash: 5000, holdingsValue: 50, costBasis: 2100 })
  expect(add(false)).toMatchObject({ cash: 2900 })
})

it('keeps one price per date in order and flags old ones', () => {
  expect(withPrice(withPrice(h, '2026-01-01', 4), '2026-01-10', 6).prices).toEqual([{ date: '2026-01-01', price: 4 }, { date: '2026-01-10', price: 6 }])
  expect(staleFor({ shares: 1, priceDate: '2026-01-10' }, '2026-01-17')).toBeNull()
  expect(staleFor({ shares: 1, priceDate: '2026-01-10' }, '2026-01-18')).toBe(8)
  expect(staleFor({ shares: 0 }, '2026-01-18')).toBeNull()
})
