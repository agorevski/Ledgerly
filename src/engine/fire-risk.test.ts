import { expect, test } from 'vitest'
import { compareSales, diversify, rebalance, reserveLadder, riskDefaults, riskSnapshot, stressPortfolio } from './fire-risk'
import { account, ledger } from './fixtures'

const today = '2026-04-01'
const plan = { ...riskDefaults, essential: 2000, flex: 1000, legacy: 9000 }

test('ladder discounts retirement gaps from today using distinct nominal and real yields', () => {
  const settings = { ...plan, age: 59, retire: 60, end: 61, year: 2026, inflation: 10, riskNominalYield: 5, riskRealYield: -1 }
  const flows = [{ income: 0, cost: 0 }, { income: 4000, cost: 50 }, { income: 500, cost: 500 }]
  const ladder = reserveLadder(settings, flows)!
  expect(ladder.rows).toEqual([
    { year: 2027, gap: 0, nominal: 0, treasury: 0, tips: 0 },
    { year: 2028, gap: 2000, nominal: 2420, treasury: 2195, tips: 2041 },
  ])
  expect(reserveLadder(settings, flows.slice(0, 2))).toBeNull()
  expect(reserveLadder({ ...settings, age: 60, end: 60 }, flows)).toMatchObject({ treasury: 2000, tips: 2000 })
})

test('slower sales retain more immediate downside and defer rather than erase tax', () => {
  const { held, total } = riskSnapshot(world(), today)
  const comparisons = compareSales(held[0], 'taxable', total, plan)
  expect(comparisons.map(s => [s.years, s.downside, s.first.tax, s.tax])).toEqual([
    [1, 480, 880, 880], [3, 2827, 293, 880], [5, 3296, 176, 880],
  ])
  expect(compareSales(held[0], undefined, total, plan)[0].tax).toBeNull()
})

const world = () => ledger({
  accounts: [
    account({ id: 'broker', kind: 'investment', openingBalance: 5000, taxTreatment: 'taxable' }),
    account({ id: 'ira', kind: 'investment', openingBalance: 2000, taxTreatment: 'tax-deferred' }),
    account({ id: 'bank', kind: 'checking', openingBalance: 100000 }),
  ],
  holdings: [{
    id: 'h', accountId: 'broker', symbol: 'ABC', name: 'Example', assetClass: 'us-stock', color: '',
    prices: [{ date: today, price: 1000 }], exposure: { source: 'user', weights: {}, companies: [{ key: 'Example', weight: 0.5 }] },
  }],
  activities: [{ id: 'a', kind: 'buy', accountId: 'broker', holdingId: 'h', date: '2025-01-02', quantity: '10', price: '5', fee: 0, cash: -5000, createdAt: 0 }],
})

test('uses gross investments only, preserves unknown company weights and funds bond purchases in the IRA first', () => {
  const snap = riskSnapshot(world(), today)
  expect(snap.total).toBe(12000)
  expect(snap.unlisted).toBe(5000)
  expect(rebalance(snap, plan)?.trades).toEqual([
    { account: 'ira', from: 'Cash', to: 'Bonds', value: 1400 },
    { account: 'broker', from: 'Stocks', to: 'Bonds', value: 2800 },
  ])
  expect(rebalance(snap, { ...plan, riskStocks: 70 })).toBeNull()
})

test('two deficits never spend the same cash twice and odd-cent targets balance', () => {
  const data = world()
  data.accounts[0].openingBalance += 10001
  const mix = rebalance(riskSnapshot(data, today), { ...plan, riskStocks: 55, riskBonds: 45 })!
  expect(mix.rows.reduce((sum, row) => sum + row.target, 0)).toBe(22001)
  expect(mix.trades.filter(t => t.account === 'ira').reduce((sum, t) => sum + t.value, 0)).toBe(2000)
  expect(mix.trades.reduce((sum, t) => sum + t.value, 0)).toBe(12001)
})

test('shocks the actual mix and limits preservation to available assets', () => {
  const snap = riskSnapshot(world(), today)
  const stress = stressPortfolio(snap, plan)
  expect(stress.complete).toBe(true)
  expect(stress.strategies.map(s => [s.loss, s.reserve, s.shortfall])).toEqual([
    [4000, 2000, 0], [2400, 6000, 0], [0, 12000, 1000],
  ])
})

test('staged sales reconcile gains, taxes and the final cap without assuming missing basis or tax treatment', () => {
  const { held, total } = riskSnapshot(world(), today)
  const sales = diversify(held[0], 'taxable', total, { ...plan, riskYears: 3 })
  expect(sales.at(-1)?.remaining).toBe(1200)
  expect(sales.reduce((sum, s) => sum + s.gain!, 0)).toBe(4400)
  expect(sales.reduce((sum, s) => sum + s.tax!, 0)).toBe(880)
  expect(diversify(held[0], undefined, total, plan)[0].tax).toBeNull()
  const data = world()
  data.activities[0] = { ...data.activities[0], kind: 'transfer-in', cash: 0 }
  const transferred = riskSnapshot(data, today).held[0]
  expect(diversify(transferred, 'taxable', total, plan)[0]).toMatchObject({ gain: null, tax: null })
  expect(diversify(transferred, 'tax-free', total, plan)[0].tax).toBe(0)
})

test('missing prices block trades and a complete shock estimate', () => {
  const data = world()
  data.holdings[0].prices = []
  data.activities[0] = { ...data.activities[0], kind: 'transfer-in', cash: 0, price: undefined }
  const snap = riskSnapshot(data, today)
  expect(rebalance(snap, plan)).toBeNull()
  expect(stressPortfolio(snap, plan).complete).toBe(false)
})
