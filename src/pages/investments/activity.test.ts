import { describe, expect, it } from 'vitest'
import { migrateTrades, type LegacyTrade } from '@/core/legacy'
import type { Activity, Holding, LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export/backup'
import { gainsReport, investmentBook, openLots, positions } from '@/engine'
import { account, ledger } from '@/engine/fixtures'
import { emptyForm, formChanges, preview, removalChanges, shortage, toForm, validate, type ActivityForm } from './activity'
import { factOf } from './StatedShares'
import { toDecimal } from '@/app'

const holding = (id: string): Holding => ({ id, accountId: 'inv', symbol: id, name: id, assetClass: 'other', color: '', prices: [] })
const trades: LegacyTrade[] = [
  { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'buy', shares: 10, price: 1000, fee: 0 }, { id: 't2', holdingId: 'h', date: '2025-02-02', kind: 'buy', shares: 10, price: 2000, fee: 50, alreadyOwned: true },
  { id: 't3', holdingId: 'h', date: '2025-03-02', kind: 'sell', shares: 5, price: 3000, fee: 0 },
]
const holdings = [holding('h'), holding('n')]
const base = ledger({ accounts: [account({ id: 'inv', kind: 'investment' })], holdings, activities: migrateTrades(trades, holdings, []).activities })
const moved = (id: string) => base.activities.find((a) => a.id === id)!
const form = (kind: ActivityForm['kind'], patch: Partial<ActivityForm>): ActivityForm => ({ ...emptyForm(kind, 'inv', 'h', '2025-06-01'), ...patch })
const add = (d: LedgerData, f: ActivityForm, original?: Activity) => {
  expect(validate(f)).toEqual({})
  const next = preview(d, formChanges(d, f, original, 1))
  expect(validateLedger(next)).toEqual({ errors: [], warnings: [] })
  return next
}
const at = (d: LedgerData, id = 'h') => positions(d, '2026-01-01').find((p) => p.holding.id === id)!

describe('typed numbers', () => {
  it('keep every digit', () => {
    expect(['1,234.56789012345678901', '0.1', '12', '-3.50', '1,234', 'x'].map(toDecimal)).toEqual(['1234.56789012345678901', '0.1', '12', '-3.5', '1234', null])
  })
})

describe('purchases and sales typed as trades by an earlier version', () => {
  it('stay the same when saved without changes, and a sale keeps average cost', () => {
    for (const t of trades) {
      const next = add(base, toForm(base, moved(t.id)), moved(t.id))
      expect(next.activities).toEqual(base.activities)
    }
    expect(toForm(base, moved('t3')).method).toBe('average')
  })
  it('can name their purchases as lots, keeping cost, cash and order', () => {
    const next = add(base, { ...toForm(base, moved('t3')), method: 'specific', picks: { t2: '5' } }, moved('t3'))
    expect(next.activities.map((a) => [a.id, a.cash, a.costBasis, a.method])).toEqual([['t1', -10000, undefined, undefined], ['t2', 0, 20050, undefined], ['t3', 15000, undefined, undefined]])
    // Five of the ten that cost 200.50.
    expect(gainsReport(next, '2025-01-01', '2026-01-01').gains.total).toBe(15000 - 10025)
    expect(gainsReport(base, '2025-01-01', '2026-01-01').gains.total).toBe(7488)
  })
})

describe('activity', () => {
  it('keeps the amounts a broker stated until the numbers behind them change', () => {
    const stated: Activity = { id: 'b', accountId: 'inv', holdingId: 'n', date: '2025-05-01', kind: 'buy', quantity: '3.000', price: '3.33', cash: -1001, fee: 0, createdAt: 0, batchId: undefined, settlementDate: '2025-05-02' }
    const d = { ...base, activities: [stated] }
    const same = add(d, { ...toForm(d, stated), date: '2025-05-03' }, stated).activities[0]
    expect(same).toMatchObject({ cash: -1001, date: '2025-05-03', settlementDate: '2025-05-02' })
    expect(add(d, { ...toForm(d, stated), shares: '4' }, stated).activities[0].cash).toBe(-1332)
  })
  it('signs cash by kind and reads it back', () => {
    for (const [kind, amount, cash] of [['fee', 500, -500], ['distribution', 700, -700], ['dividend', 300, 300], ['contribution', 900, 900], ['interest', -20, -20]] as const) {
      const d = add(base, form(kind, { amount, holdingId: '' }))
      expect(d.activities.at(-1)!.cash).toBe(cash)
      expect(toForm(d, d.activities.at(-1)!).amount).toBe(amount)
    }
  })
  it('writes both sides of a merger and edits them together', () => {
    const d = add(base, form('merger', { otherId: 'n', shares: '30' }))
    expect([at(d).quantity, at(d, 'n').quantity, at(d, 'n').costBasis]).toEqual(['0', '30', at(base).costBasis])
    for (const row of d.activities.filter((a) => !base.activities.includes(a))) {
      const f = toForm(d, row)
      expect(f).toMatchObject({ holdingId: 'h', otherId: 'n', shares: '30', amount: null, cost: null })
      const next = add(d, { ...f, shares: '15' }, row)
      expect([next.activities.length, at(next, 'n').quantity]).toEqual([base.activities.length + 2, '15'])
      expect(preview(d, removalChanges(d, row)).activities).toEqual(base.activities)
    }
  })
  it('writes both sides of a spin-off, and a reverse split reads as it was typed', () => {
    const d = add(base, form('spin-off', { otherId: 'n', shares: '3', cost: 1500 }))
    expect([at(d).costBasis + at(d, 'n').costBasis, at(d, 'n').costBasis]).toEqual([at(base).costBasis, 1500])
    const s = add(base, form('split', { ratioNew: '1', ratioOld: '3' }))
    expect(at(s).quantity).toBe('5')
    expect(toForm(s, s.activities.at(-1)!)).toMatchObject({ ratioNew: '1', ratioOld: '3' })
  })
  it('asks for lots that add up, and forgets a lot that is deleted', () => {
    const f = form('sell', { shares: '6', price: '40', method: 'specific', picks: { t1: '5' } })
    expect(validate(f).lots).toBeTruthy()
    const d = add(base, { ...f, picks: { t1: '1', t2: '5' } })
    const sale = d.activities.at(-1)!
    const next = preview(d, removalChanges(d, d.activities.find((a) => a.id === 't1')!))
    expect(next.activities.find((a) => a.id === sale.id)!.lots).toEqual([{ activityId: 't2', quantity: '5' }])
    expect(shortage(d, next, 'h')).toMatchObject({ id: sale.id })
    expect(shortage(d, next, 'h')!.held.toString()).toBe('5')
  })
  it('does not block other edits when imported history is already short', () => {
    const early: Activity = { id: 's', accountId: 'inv', holdingId: 'n', date: '2025-01-01', kind: 'sell', quantity: '4', cash: 400, fee: 0, createdAt: 0 }
    const d = { ...base, activities: [early] }
    expect(investmentBook(d).issues).toHaveLength(1)
    expect(shortage(d, add(d, form('buy', { holdingId: 'n', shares: '1', price: '1' })), 'n')).toBeNull()
  })
})

it('reads stated shares only when they are complete', () => {
  expect(factOf({ kind: 'holding', targetId: 'h', applied: { date: '2025-01-01', quantity: '1.5', costBasis: 5 } })).toEqual({ holdingId: 'h', date: '2025-01-01', quantity: '1.5', costBasis: 5 })
  expect(factOf({ kind: 'holding', targetId: 'h', applied: { quantity: '1.5' } })).toBeNull()
  expect(openLots(base, 'missing', '2026-01-01')).toEqual([])
})
