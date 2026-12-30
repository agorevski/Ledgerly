import { describe, expect, test } from 'vitest'
import { migrateTrades, type LegacyTrade } from '@/core/legacy'
import type { Activity, Holding, LedgerData } from '@/core/types'
import { createSampleData } from '@/data/sample'
import { account, ledger, tx } from './fixtures'
import { Dec, investmentBook, toCents } from './accounting'
import { summary } from './aggregate'
import { cashDuplicates, gainsReport, investmentReturn, openLots, portfolio, positions } from './investments'
import { balances, register, trackedFrom, valuesAt } from './ledger'
import { contributionYears, planFees, quantityChecks, vesting } from './retirement'

let n = 0
const act = (kind: Activity['kind'], date: string, a: Partial<Activity> = {}): Activity => ({ id: `a${++n}`, accountId: 'inv', holdingId: 'h', kind, date, fee: 0, cash: 0, createdAt: n, ...a })
const buy = (date: string, quantity: string, price: string, cash: number, a: Partial<Activity> = {}) => act('buy', date, { quantity, price, cash, ...a })
const sell = (date: string, quantity: string, price: string, cash: number, a: Partial<Activity> = {}) => act('sell', date, { quantity, price, cash, ...a })
const holding = (id = 'h', prices: Holding['prices'] = []): Holding => ({ id, accountId: 'inv', symbol: id.toUpperCase(), name: id, assetClass: 'us-stock', color: '', prices })
const world = (activities: Activity[], extra: Partial<LedgerData> = {}): LedgerData => ledger({
  accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 1_000_000, openingDate: '2024-01-01' }), account({ id: 'chk', kind: 'checking' })], holdings: [holding(), holding('new')], activities, ...extra,
})
const END = '2026-12-31'
const pos = (d: LedgerData, id = 'h', date = END) => positions(d, date).find((p) => p.holding.id === id)!
const report = (d: LedgerData, from = '2024-01-01', to = END) => gainsReport(d, from, to)
const lots = (d: LedgerData, id = 'h', date = END) => openLots(d, id, date).map((l) => [l.quantity, l.cost, l.acquired ?? null])
const codes = (d: LedgerData) => investmentBook(d).issues.map((i) => i.code)

describe('buy and sell', () => {
  // 10 at $10 with a $5 fee = $105. 10 at $20 = $200. Selling 15 at $30 less a $3 fee = $447.
  const first = buy('2025-01-10', '10', '10', -10500, { fee: 500 })
  const second = buy('2025-12-01', '10', '20', -20000)
  const sale = sell('2026-02-01', '15', '30', 44700, { fee: 300 })

  test('first in, first out splits the gain by how long each lot was held', () => {
    const d = world([first, second, sale])
    // Cost 105 + 5 × 20 = 205, so the gain is 242. Lot 1: 298 − 105 = 193 long. Lot 2: 149 − 100 = 49 short.
    expect(report(d)).toMatchObject({ gains: { long: 19300, short: 4900, unknown: 0, total: 24200 }, complete: true, unknownProceeds: 0, fees: 800, tradingFees: 800 })
    expect(investmentBook(d).disposals[0]).toMatchObject({ method: 'fifo', proceeds: 44700, cost: 20500, gain: 24200 })
    expect(pos(d)).toMatchObject({ shares: 5, quantity: '5', averageCost: 2000, costBasis: 10000, basis: 'known', realised: 24200, value: 15000, unrealised: 5000, unrealisedRatio: 0.5 })
    expect(balances(d, END).inv).toBe(1_000_000 - 10500 - 20000 + 44700 + 15000)
    expect(pos(d, 'h', '2025-06-01')).toMatchObject({ shares: 10, costBasis: 10500, averageCost: 1050 })
  })
  test('chosen lots are used first and anything left over is taken from the oldest', () => {
    const chosen = world([first, second, { ...sale, lots: [{ activityId: second.id, quantity: '10' }, { activityId: first.id, quantity: '5' }] }])
    // Cost 200 + 52.50 = 252.50, gain 194.50.
    expect(report(chosen).gains).toMatchObject({ short: 29800 - 20000, long: 14900 - 5250, total: 19450 })
    expect(investmentBook(chosen).disposals[0].method).toBe('specific')
    expect(lots(chosen)).toEqual([['5', 5250, '2025-01-10']])
    const part = world([first, second, { ...sale, lots: [{ activityId: second.id, quantity: '10' }] }])
    expect(report(part).gains.total).toBe(19450)
    expect(codes(part)).toEqual(['lots-short'])
  })
  test('one year to the day is still short', () => {
    const on = (date: string) => { const g = report(world([buy('2025-01-10', '1', '1', -100), sell(date, '1', '2', 200)])).gains; return [g.short, g.long] }
    expect(on('2026-01-10')).toEqual([100, 0])
    expect(on('2026-01-11')).toEqual([0, 100])
  })
  test('quantities stay exact and rounding never loses a cent', () => {
    const thirds = [1, 2, 3].map((i) => sell(`2025-02-0${i}`, '0.1', '3.33', 33))
    const d = world([buy('2025-01-01', '0.1', '3.34', -33), buy('2025-01-02', '0.2', '3.34', -67), ...thirds])
    expect(pos(d)).toMatchObject({ quantity: '0', shares: 0, costBasis: 0, realised: 99 - 100 })
    // 1.005 × $1.00 is exactly 100.5 cents, which binary fractions would round down.
    expect(pos(world([buy('2025-01-01', '1.005', '1', -100)])).value).toBe(101)
  })
  test('selling more than was recorded leaves that part unknown', () => {
    const d = world([buy('2025-01-01', '4', '10', -4000), sell('2025-02-01', '10', '12', 12000)])
    expect(pos(d)).toMatchObject({ quantity: '0', realised: 4800 - 4000, realisedComplete: false })
    expect(report(d)).toMatchObject({ unknownProceeds: 7200, complete: false })
    expect(codes(d)).toEqual(['oversold'])
    expect(balances(d, END).inv).toBe(1_000_000 - 4000 + 12000)
  })
})

describe('income', () => {
  test('cash duplicates take nearest first, break ties in transaction order and stop at three days', () => {
    const dividends = Array.from({ length: 5 }, () => act('dividend', '2025-03-01', { cash: 250 }))
    const transactions = ['2025-03-04', '2025-02-26', '2025-03-01', '2025-03-01', '2025-03-05']
      .map((date, i) => tx({ id: String(i), date, amount: 250, type: 'income', accountId: 'inv' }))
    const d = world(dividends, { transactions: [tx({ date: '2025-03-01', amount: 250, accountId: 'inv' }), ...transactions] })
    expect(cashDuplicates(d).map((x) => x.transactionId)).toEqual(['2', '3', '0', '1'])
  })
  test('a transfer can match a buy or a reinvestment on the receiving side, but only once', () => {
    const date = '2025-04-01'
    const d = world([buy(date, '1', '6', -600), act('reinvest', date, { accountId: 'other', holdingId: 'new', quantity: '0.5', price: '12' })], {
      accounts: ['inv', 'other'].map((id) => account({ id, kind: 'investment' })),
      holdings: [holding(), { ...holding('new'), accountId: 'other' }],
      transactions: [tx({ date, amount: 600, type: 'transfer', accountId: 'inv', toAccountId: 'other' })],
    })
    expect(cashDuplicates(d).map((x) => x.entry.kind)).toEqual(['buy'])
    expect(cashDuplicates(d, 'other').map((x) => x.entry.kind)).toEqual(['reinvest'])
  })
  test('a dividend is investment income and cash, but never household income as well', () => {
    const d = world([buy('2025-01-01', '10', '10', -10000), act('dividend', '2025-03-01', { cash: 250 }), act('interest', '2025-03-02', { holdingId: undefined, cash: 40 })])
    expect(report(d)).toMatchObject({ dividends: 250, interest: 40, reinvested: 0 })
    expect(balances(d, END).inv).toBe(1_000_290)
    expect(summary(d).income).toBe(0)
    expect(investmentReturn(d, '2025-01-01', END).gain).toBe(290)
    expect(register(d, 'inv').map((r) => r.effect)).toEqual([-10000, 250, 40])
  })
  test('one recorded as a transaction counts once in both places, and a second record is found', () => {
    const paid = tx({ date: '2025-03-03', amount: 250, type: 'income', accountId: 'inv', categoryId: 'dividends' })
    expect(report(world([], { transactions: [paid] }))).toMatchObject({ dividends: 250, otherIncome: 0 })
    const both = world([act('dividend', '2025-03-01', { cash: 250 }), act('dividend', '2025-06-01', { cash: 250 })], { transactions: [paid] })
    expect(cashDuplicates(both).map((x) => [x.entry.date, x.transactionId])).toEqual([['2025-03-01', paid.id]])
  })
  test('reinvesting adds a lot at its cost and uses no cash', () => {
    const start = buy('2025-01-01', '10', '10', -10000)
    const d = world([start, act('reinvest', '2025-04-01', { quantity: '0.5', price: '12' })])
    expect(lots(d)).toEqual([['10', 10000, '2025-01-01'], ['0.5', 600, '2025-04-01']])
    expect(report(d)).toMatchObject({ dividends: 600, reinvested: 600 })
    expect(balances(d, END).inv).toBe(1_000_000 - 10000 + 12600)
    // Recorded as a payment and a purchase, the same event is still counted once.
    const two = world([start, act('dividend', '2025-04-01', { cash: 600 }), act('reinvest', '2025-04-01', { quantity: '0.5', price: '12', cash: -600 })])
    expect(report(two).dividends).toBe(600)
    expect(balances(two, END).inv).toBe(balances(d, END).inv)
  })
})

describe('splits', () => {
  const start = buy('2025-01-01', '15', '40', -60000)
  test('two for one doubles the shares, keeps the cost, and does not make the value jump', () => {
    const d = world([start, act('split', '2025-06-01', { ratio: '2' })], { holdings: [holding('h', [{ date: '2025-03-01', price: 5000 }, { date: '2025-08-01', price: 2600 }])] })
    expect(pos(d)).toMatchObject({ quantity: '30', costBasis: 60000, averageCost: 2000 })
    expect(valuesAt(d, ['2025-05-31', '2025-06-01', '2025-08-01']).map((v) => v[0] - 940000)).toEqual([75000, 75000, 78000])
    expect(lots(d)).toEqual([['30', 60000, '2025-01-01']])
  })
  test('one for ten pays cash for the half share that is left', () => {
    // 15 becomes 1.5. The half share cost 200 and paid 210.
    const d = world([start, act('split', '2025-06-01', { ratio: '0.1', cash: 21000 })])
    expect(pos(d)).toMatchObject({ quantity: '1', costBasis: 40000, realised: 1000, value: 40000 })
    expect(investmentBook(d).disposals[0]).toMatchObject({ kind: 'split', proceeds: 21000, cost: 20000 })
  })
  test('shares added give the ratio, a repeating ratio stays whole, and no facts means no change', () => {
    expect(pos(world([start, act('split', '2025-06-01', { quantity: '7.5' })])).quantity).toBe('22.5')
    expect(pos(world([buy('2025-01-01', '70', '1', -7000), act('split', '2025-06-01', { ratio: '0.42857142857142857142857142857143' })])).quantity).toBe('30')
    const d = world([start, act('split', '2025-06-01')])
    expect([pos(d).quantity, codes(d)]).toEqual(['15', ['missing-ratio']])
  })
})

describe('contributions, distributions and transfers', () => {
  test('contributions are money put in, not a gain, and are grouped by year and source', () => {
    const d = world([
      act('contribution', '2025-02-01', { holdingId: undefined, cash: 50000, contribution: 'employee-traditional' }), act('contribution', '2025-03-01', { quantity: '10', price: '20', contribution: 'employer-match' }),
      act('contribution', '2025-03-01', { holdingId: undefined, cash: 10000, contribution: 'employee-roth' }), act('contribution', '2026-01-05', { holdingId: undefined, cash: 700, contribution: 'after-tax' }),
      act('distribution', '2026-02-01', { holdingId: undefined, cash: -5000 }), act('fee', '2026-03-01', { holdingId: undefined, cash: -1200 }), act('fee', '2026-04-01', { quantity: '0.5', price: '20' }),
    ], {
      transactions: [tx({ date: '2026-01-10', amount: 3000, type: 'transfer', toAccountId: 'inv', classification: 'contribution' }), tx({ date: '2026-01-11', amount: 99, type: 'transfer', toAccountId: 'inv' })],
      retirementDetails: [{ id: 'r', accountId: 'inv', asOf: '2025-01-01', origin: 'user-estimate', contributionLimit: { year: 2025, amount: 70000 } }],
    })
    expect(contributionYears(d, 'inv')).toEqual([
      { year: 2026, bySource: { 'after-tax': 700, unspecified: 3000 }, total: 3700, employer: 0, counted: 3000 },
      { year: 2025, bySource: { 'employee-traditional': 50000, 'employer-match': 20000, 'employee-roth': 10000 }, total: 80000, employer: 20000, counted: 60000, limit: 70000 },
    ])
    expect(planFees(d, 'inv')).toEqual([{ year: 2026, amount: 2200 }])
    // Everything but the two charges came from outside or went there.
    expect(investmentReturn(d, '2024-01-01', END).gain).toBe(-2200)
    expect(pos(d).quantity).toBe('9.5')
  })
  test('a transfer without a cost stays unknown and is never counted as free', () => {
    const d = world([act('transfer-in', '2025-01-01', { quantity: '10', price: '50' }), buy('2025-02-01', '10', '60', -60000)])
    expect(pos(d)).toMatchObject({ basis: 'partial', costBasis: 60000, averageCost: 6000, value: 120000, unrealised: 0 })
    expect(lots(d)).toEqual([['10', null, null], ['10', 60000, '2025-02-01']])
    expect(portfolio(d, END)).toMatchObject({ basis: 'partial', unrealised: 0 })
    const sold = world([...d.activities, sell('2025-06-01', '15', '70', 105000)])
    // The first 10 have no cost, so only 5 of the 15 have a known gain: 350 − 300.
    expect(report(sold)).toMatchObject({ gains: { short: 5000, total: 5000 }, unknownProceeds: 70000, complete: false })
    const only = pos(world([act('transfer-in', '2025-01-01', { quantity: '10', price: '50' })]))
    expect(only).toMatchObject({ basis: 'unknown', averageCost: 0, unrealised: 0, unrealisedRatio: null, value: 50000 })
    expect(investmentReturn(world([act('transfer-in', '2025-01-01', { quantity: '10', price: '50' })]), '2024-06-01', END).gain).toBe(0)
  })
  test('shares transferred in with a cost have an unknown purchase date until a year has passed', () => {
    const d = world([act('transfer-in', '2025-01-01', { quantity: '10', costBasis: 10000 }), sell('2025-06-01', '4', '20', 8000), sell('2026-06-01', '4', '20', 8000)])
    expect(report(d).gains).toEqual({ short: 0, unknown: 4000, long: 4000, total: 8000 })
  })
  test('shares transferred out leave with their cost and without a gain', () => {
    const d = world([buy('2025-01-01', '10', '10', -10000), act('transfer-out', '2025-02-01', { quantity: '4' })])
    expect(pos(d)).toMatchObject({ quantity: '6', costBasis: 6000, realised: 0 })
    expect(investmentReturn(d, '2024-01-01', END).gain).toBe(0)
  })
  test('history starts when shares arrive, even before the account was opened', () => {
    expect(trackedFrom(world([act('transfer-in', '2020-05-01', { quantity: '1' })]), (a) => a.id === 'inv')).toBe('2020-05-01')
  })
})

describe('return of capital, mergers and spin-offs', () => {
  const start = [buy('2024-01-05', '10', '10', -10000), buy('2025-06-01', '10', '30', -30000)]
  test('a return of capital lowers the cost, and only what exceeds it is a gain', () => {
    const d = world([...start, act('return-of-capital', '2025-07-01', { cash: 30000 })])
    // Each lot receives 150: the first had cost 100, so 50 is a gain; the second falls from 300 to 150.
    expect(report(d).gains).toMatchObject({ long: 5000, total: 5000 })
    expect(pos(d)).toMatchObject({ costBasis: 15000, quantity: '20' })
  })
  test('a share-for-share merger keeps dates and cost', () => {
    const d = world([...start, act('merger', '2025-08-01'), act('merger', '2025-08-01', { holdingId: 'new', quantity: '10', ratio: '0.5' })])
    expect(lots(d, 'new')).toEqual([['5', 10000, '2024-01-05'], ['5', 30000, '2025-06-01']])
    expect([pos(d).quantity, pos(d).realised]).toEqual(['0', 0])
  })
  describe('a merger into a holding that is already there', () => {
    const both = (target: Partial<Activity>, acquirer: Partial<Activity>) => world([
      buy('2024-01-05', '50', '10', -50000), buy('2024-02-01', '100', '20', -200000, { holdingId: 'new' }),
      act('merger', '2025-08-01', { quantity: '50', ...target }), act('merger', '2025-08-01', { holdingId: 'new', quantity: '25', ...acquirer }),
    ])
    const held = (d: LedgerData) => [pos(d).quantity, pos(d, 'new').quantity]
    test('adds the shares that came in, whichever row is first', () => {
      const d = both({ direction: 'out' }, { direction: 'in' })
      expect(held(d)).toEqual(['0', '125'])
      expect(held({ ...d, activities: [...d.activities].reverse().map((a, i) => ({ ...a, createdAt: i })) })).toEqual(['0', '125'])
      expect(lots(d, 'new')).toEqual([['25', 50000, '2024-01-05'], ['100', 200000, '2024-02-01']])
      expect(codes(d)).toEqual([])
    })
    test('rows stored without a direction are read only when one reading is possible', () => {
      // All of the first holding, and a part of the second: only the first can have been given up.
      expect([held(both({}, {})), codes(both({}, {}))]).toEqual([['0', '125'], []])
      // Either could be the one that left, so nothing is removed.
      expect([held(both({}, { quantity: '100' })), codes(both({}, { quantity: '100' }))]).toEqual([['50', '100'], ['merger-direction', 'merger-direction']])
      expect(held(both({ quantity: '40' }, {}))).toEqual(['50', '100'])
    })
    test('an imported row without shares does not empty the holding', () => {
      const d = world([buy('2024-01-05', '50', '10', -50000), act('merger', '2025-08-01', { cash: 700, batchId: 'b' })])
      expect([pos(d).quantity, codes(d)]).toEqual(['50', ['merger-direction']])
    })
  })
  test('shares that left in a spin-off or a reverse split are not added', () => {
    const d = (kind: Activity['kind']) => world([buy('2024-01-05', '50', '10', -50000), act(kind, '2025-08-01', { quantity: '45', direction: 'out' })])
    expect([pos(d('split')).quantity, pos(d('split')).costBasis]).toEqual(['5', 50000])
    expect(pos(d('spin-off')).quantity).toBe('5')
  })
  test('a merger for cash is a sale, and one for cash and shares needs the new cost', () => {
    expect(report(world([...start, act('merger', '2025-08-01', { cash: 50000 })])).gains).toMatchObject({ long: 15000, short: -5000, total: 10000 })
    const mixed = (costBasis?: number) => world([...start, act('merger', '2025-08-01', { cash: 20000 }), act('merger', '2025-08-01', { holdingId: 'new', quantity: '10', ratio: '0.5', costBasis })])
    expect(report(mixed(45000)).gains.total).toBe(65000 - 40000)
    expect(pos(mixed(45000), 'new')).toMatchObject({ costBasis: 45000, basis: 'known' })
    expect(report(mixed())).toMatchObject({ gains: { total: 0 }, complete: false })
    expect(pos(mixed(), 'new').basis).toBe('unknown')
    expect(codes(mixed())).toEqual(['merger-basis'])
  })
  test('a spin-off moves the stated part of the cost, and without it both sides are unknown', () => {
    const spin = (costBasis?: number) => world([...start, act('spin-off', '2025-08-01'), act('spin-off', '2025-08-01', { holdingId: 'new', quantity: '4', costBasis })])
    expect(lots(spin(8000), 'new')).toEqual([['2', 2000, '2024-01-05'], ['2', 6000, '2025-06-01']])
    expect(lots(spin(8000))).toEqual([['10', 8000, '2024-01-05'], ['10', 24000, '2025-06-01']])
    expect([pos(spin()).basis, pos(spin(), 'new').basis, codes(spin())]).toEqual(['unknown', 'unknown', ['spin-off-basis']])
  })
})

test('statements are compared with the ledger, and vesting facts stay apart from estimates', () => {
  const d = world([buy('2025-01-01', '10', '10', -10000)], {
    retirementDetails: [
      { id: 'i', accountId: 'inv', asOf: '2025-03-01', origin: 'imported', vestedBalance: 4000 },
      { id: 'u', accountId: 'inv', asOf: '2025-04-01', origin: 'user-estimate', vestedRatio: '0.4', serviceStart: '2023-06-15', vestingSchedule: [{ years: 2, ratio: '0.2' }, { years: 3, ratio: '0.4' }] },
    ],
  })
  expect(quantityChecks(d, [{ holdingId: 'h', date: '2025-02-01', quantity: '10.5' }, { holdingId: 'h', date: '2025-02-01', quantity: '10.000' }]).map((c) => [c.difference, c.matches])).toEqual([['0.5', false], ['0', true]])
  expect(vesting(d, 'inv', '2025-06-14')).toEqual({ imported: { asOf: '2025-03-01', balance: 4000 }, estimate: { asOf: '2025-04-01', ratio: 0.4 }, scheduled: { ratio: 0, years: 1, next: { date: '2025-06-15', ratio: 0.2 } } })
  expect(vesting(d, 'inv', '2026-06-15').scheduled).toEqual({ ratio: 0.4, years: 3 })
})

/* Ledgers from before activities, which kept purchases and sales as trades. Each is moved into activities once (core/legacy.ts). */

const migrate = (data: LedgerData, trades: LegacyTrade[]): LedgerData =>
  ({ ...data, activities: [...data.activities, ...migrateTrades(trades, data.holdings, data.activities).activities] })
/**
 * What a trade-only holding showed before: average cost, with each trade's cash rounded to the cent. Worked out here from
 * the trades themselves. A sale took at most the shares held, counted in floating point, and one while none were held
 * did nothing.
 */
const fromTrades = (data: LedgerData, trades: LegacyTrade[], date: string) => data.holdings.filter((h) => trades.some((t) => t.holdingId === h.id)).map((h) => {
  let [shares, cost, realised] = [new Dec(0), new Dec(0), new Dec(0)]
  let [price, cash, float] = [0, 0, 0]
  const key = (t: LegacyTrade) => `${t.date}${t.kind === 'buy' ? 0 : 1}${t.id}`
  for (const t of trades.filter((x) => x.holdingId === h.id && x.date <= date).sort((a, b) => (key(a) < key(b) ? -1 : 1))) {
    if (t.kind === 'buy') {
      const gross = Math.round(t.shares * t.price)
      cost = cost.plus(gross + t.fee)
      if (!t.alreadyOwned) cash -= gross + t.fee
      shares = shares.plus(t.shares)
      float += t.shares
    } else {
      const n = Math.min(t.shares, float)
      if (n <= 0) continue
      const sold = n < t.shares || float - n < 1e-9 ? shares : new Dec(n)
      const gross = Math.round(n * t.price)
      const basis = cost.times(sold).div(shares)
      realised = realised.plus(gross - t.fee).minus(basis)
      cost = cost.minus(basis)
      cash += gross - t.fee
      shares = shares.minus(sold)
      float = Math.abs(float - n) < 1e-9 ? 0 : float - n
    }
    price = t.price
  }
  const quote = h.prices.filter((p) => p.date <= date).at(-1)
  if (quote) price = quote.price
  const value = toCents(shares.times(price))
  return {
    id: h.id, quantity: shares.toString(), averageCost: shares.isZero() ? 0 : Number(cost.div(shares).toFixed(6)), costBasis: toCents(cost), price, value,
    unrealised: value - toCents(cost), realised: toCents(realised), cash,
  }
})
/** Every figure of every holding with trades, and the value of every account that only has trades, is the same after the move. */
const same = (data: LedgerData, trades: LegacyTrade[], dates: string[]) => {
  const after = migrate(data, trades)
  const values = valuesAt(after, dates)
  const cash = (date: string) => balances({ ...data, holdings: [] }, date)
  const traded = new Set(trades.map((t) => t.holdingId))
  dates.forEach((date, i) => {
    const old = fromTrades(data, trades, date)
    expect(positions(after, date).filter((p) => traded.has(p.holding.id)).map((p, k) => ({
      id: p.holding.id, quantity: p.quantity, averageCost: Number(p.averageCost.toFixed(6)), costBasis: p.costBasis, price: p.price, value: p.value, unrealised: p.unrealised,
      realised: p.realised, cash: old[k].cash,
    })), date).toEqual(old)
    data.accounts.forEach((a, k) => {
      const mine = data.holdings.filter((h) => h.accountId === a.id)
      if (a.kind !== 'investment' || !mine.length || mine.some((h) => !traded.has(h.id)) || data.activities.some((x) => x.accountId === a.id)) return
      const held = old.filter((p) => mine.some((h) => h.id === p.id))
      expect(values[i][k], `${a.id} ${date}`).toBe(cash(date)[a.id] + held.reduce((s, p) => s + p.value + p.cash, 0))
    })
  })
}
/** The sample's purchases and sales, written as trades. */
const sampleTrades = () => {
  const d = createSampleData('2026-12-27')
  const trades = d.activities.filter((a) => a.id.startsWith('trade-')).map((a): LegacyTrade => ({
    id: a.id, holdingId: a.holdingId!, date: a.date, kind: a.kind as LegacyTrade['kind'], shares: Number(a.quantity), price: new Dec(a.price!).times(100).toNumber(), fee: a.fee,
  }))
  return { data: { ...d, activities: d.activities.filter((a) => !a.id.startsWith('trade-')) }, trades }
}

describe('ledgers that held trades', () => {
  test('give the same figures after the move for the sample data', () => {
    const { data, trades } = sampleTrades()
    expect(trades.some((t) => t.kind === 'sell')).toBe(true)
    same(data, trades, Array.from({ length: 24 }, (_, i) => `202${5 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-27`))
  })
  /** Trades on four holdings. Sales take no more than is held, and some take all of it, unless `oversell` lets them take more, or come first. */
  const randomTrades = (oversell: boolean) => {
    let seed = oversell ? 11 : 7
    const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max
    const held = new Map<string, Dec>()
    return Array.from({ length: 600 }, (_, i) => ({ i, date: `2025-${String(1 + random(12)).padStart(2, '0')}-${String(1 + random(28)).padStart(2, '0')}` }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i))
      .map(({ i, date }): LegacyTrade => {
        const holdingId = `h${random(4)}`
        const have = held.get(holdingId) ?? new Dec(0)
        let shares = (1 + random(20000)) / [1, 10, 1000, 3][random(4)]
        const all = !random(8) && have.gt(0) && new Dec(have.toNumber()).eq(have)
        if (all) shares = have.toNumber()
        const kind = all || (random(3) === 0 && (oversell || have.gte(shares))) ? 'sell' : 'buy'
        held.set(holdingId, kind === 'buy' ? have.plus(shares) : Dec.max(0, have.minus(shares)))
        return {
          id: `t${String(i).padStart(3, '0')}`, holdingId, date, kind, shares, price: (1 + random(50000)) / [1, 2, 7][random(3)], fee: random(500),
          ...(kind === 'buy' && !random(4) ? { alreadyOwned: true } : {}),
        }
      })
  }
  const holdings = [0, 1, 2, 3].map((i) => holding(`h${i}`, i ? [{ date: '2025-04-01', price: 1005 }, { date: '2025-09-01', price: 33.333 }] : []))
  const dates = Array.from({ length: 120 }, (_, i) => `2025-${String(1 + Math.floor(i / 10)).padStart(2, '0')}-${String(1 + (i % 10) * 3).padStart(2, '0')}`)
  test('give the same figures after the move for awkward shares, prices, fees, partial sales and many lots', () => {
    const trades = randomTrades(false)
    expect(trades.filter((t) => t.kind === 'sell').length).toBeGreaterThan(50)
    same(world([], { holdings }), trades, dates)
  })
  test('give the same figures after the move when sales took more than was held, or came before any purchase', () => {
    const trades = randomTrades(true)
    const m = migrateTrades(trades, holdings, [])
    const capped = m.activities.filter((a) => a.kind === 'sell' && a.quantity !== String(trades.find((t) => t.id === a.id)!.shares))
    expect(capped.length).toBeGreaterThan(10)
    expect(m.skipped.length).toBeGreaterThan(10)
    expect(m.skipped.every((t) => t.kind === 'sell')).toBe(true)
    same(world([], { holdings }), trades, dates)
  })
  test('keep ids and every field, and moving them again changes nothing', () => {
    const trades: LegacyTrade[] = [
      { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'buy', shares: 0.1, price: 33.5, fee: 7, alreadyOwned: true },
      { id: 't2', holdingId: 'h', date: '2025-01-03', kind: 'sell', shares: 0.05, price: 4000, fee: 1 },
      { id: 'a-dup', holdingId: 'h', date: '2025-01-04', kind: 'buy', shares: 1, price: 100, fee: 0 },
      { id: 't3', holdingId: 'gone', date: '2025-01-05', kind: 'buy', shares: 1, price: 100, fee: 0 },
    ]
    const existing = act('buy', '2025-01-04', { id: 'a-dup', quantity: '2', price: '1', cash: -200 })
    const m = migrateTrades(trades, [holding()], [existing])
    expect(m.activities).toEqual([
      { id: 't1', accountId: 'inv', holdingId: 'h', date: '2025-01-02', kind: 'buy', quantity: '0.1', price: '0.335', fee: 7, cash: 0, costBasis: 10, createdAt: 0 },
      { id: 't2', accountId: 'inv', holdingId: 'h', date: '2025-01-03', kind: 'sell', quantity: '0.05', price: '40', fee: 1, cash: 199, method: 'average', createdAt: 0 },
    ])
    // An activity with the id of a trade was always the same event, and it won.
    expect(m.done).toEqual(['t1', 't2', 'a-dup'])
    expect(m.orphans).toEqual([trades[3]])
    expect(migrateTrades(trades, [holding()], [existing, ...m.activities]).activities).toEqual([])
  })
  test('keep average cost for their sales when other activity changed the shares', () => {
    const trades: LegacyTrade[] = [
      { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'buy', shares: 10, price: 1000, fee: 0 }, { id: 't2', holdingId: 'h', date: '2025-01-10', kind: 'buy', shares: 10, price: 2000, fee: 0 },
      { id: 't3', holdingId: 'h', date: '2025-02-01', kind: 'sell', shares: 5, price: 3000, fee: 100 }, { id: 't4', holdingId: 'h', date: '2025-04-01', kind: 'sell', shares: 10, price: 1500, fee: 100 },
    ]
    const d = migrate(world([sell('2025-03-01', '5', '30', 15000), act('split', '2025-03-15', { ratio: '2' })]), trades)
    // Average cost 15: 149 − 75 = 74. The 15 left each cost 15, so the next sale of 5 gains 150 − 75 by first in, first out.
    expect(pos(d, 'h', '2025-02-01').realised).toBe(7400)
    expect(pos(d, 'h', '2025-03-01')).toMatchObject({ realised: 14900, costBasis: 15000 })
    // After the split, 20 shares cost 7.50 each: selling 10 at 15 less a 1.00 fee gains 149 − 75.
    expect(pos(d, 'h', '2025-04-01')).toMatchObject({ quantity: '10', realised: 14900 + 7400, costBasis: 7500 })
    expect(investmentBook(d).disposals.map((x) => x.method)).toEqual(['average', 'fifo', 'average'])
    expect(balances(d, END).inv).toBe(1_000_000 - 10000 - 20000 + 14900 + 15000 + 14900 + 10 * 1500)
  })
  test('sell no more than was held then, as trades always did', () => {
    const trades: LegacyTrade[] = [
      { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'buy', shares: 10, price: 1000, fee: 0 },
      { id: 't2', holdingId: 'h', date: '2025-02-01', kind: 'sell', shares: 15, price: 2000, fee: 100 },
      { id: 't3', holdingId: 'h', date: '2025-03-01', kind: 'buy', shares: 4, price: 1000, fee: 0 },
    ]
    const m = migrateTrades(trades, [holding()], [])
    expect(m.activities.find((a) => a.id === 't2')).toMatchObject({ quantity: '10', cash: 10 * 2000 - 100 })
    const d = migrate(world([]), trades)
    // The 5 shares that were never held earned nothing: 199 − 100.
    expect(pos(d, 'h', '2025-02-01')).toMatchObject({ quantity: '0', realised: 9900 })
    expect(pos(d)).toMatchObject({ quantity: '4', realised: 9900, costBasis: 4000 })
    expect(codes(d)).toEqual([])
    expect(balances(d, END).inv).toBe(1_000_000 - 10000 + 19900 - 4000 + 4 * 1000)
  })
  test('leave out a sale made while nothing was held, which counted for nothing', () => {
    const trades: LegacyTrade[] = [
      { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'sell', shares: 5, price: 2000, fee: 100 },
      { id: 't2', holdingId: 'h', date: '2025-01-03', kind: 'buy', shares: 10, price: 1000, fee: 0 },
    ]
    const m = migrateTrades(trades, [holding()], [])
    expect(m.activities.map((a) => a.id)).toEqual(['t2'])
    expect(m.done).toEqual(['t2'])
    expect(m.skipped).toEqual([trades[0]])
    const d = migrate(world([]), trades)
    expect(pos(d)).toMatchObject({ quantity: '10', realised: 0, costBasis: 10000 })
    expect(balances(d, END).inv).toBe(1_000_000 - 10000 + 10 * 1000)
    // Moving again finds the same: the sale still counts for nothing, and stays where it is.
    expect(migrateTrades(m.skipped, [holding()], d.activities)).toMatchObject({ activities: [], done: [], skipped: [trades[0]] })
  })
  test('count the shares exactly once other activity changed them', () => {
    const trades: LegacyTrade[] = [
      { id: 't1', holdingId: 'h', date: '2025-01-02', kind: 'buy', shares: 10, price: 1000, fee: 0 },
      { id: 't2', holdingId: 'h', date: '2025-03-01', kind: 'sell', shares: 30, price: 600, fee: 0 },
      { id: 't3', holdingId: 'h', date: '2025-04-01', kind: 'sell', shares: 1, price: 600, fee: 0 },
    ]
    const d = migrate(world([act('split', '2025-02-01', { ratio: '2' }), sell('2025-02-15', '5', '6', 3000)]), trades)
    // 20 shares after the split, 5 sold, so the trade sells 15 and the last one finds none.
    expect(d.activities.find((a) => a.id === 't2')).toMatchObject({ quantity: '15', cash: 9000 })
    expect(d.activities.some((a) => a.id === 't3')).toBe(false)
    expect(pos(d)).toMatchObject({ quantity: '0', realised: 3000 - 2500 + 9000 - 7500 })
    expect(balances(d, END).inv).toBe(1_000_000 - 10000 + 3000 + 9000)
  })
  test('gains in the report add up to the realised gain', () => {
    const { data, trades } = sampleTrades()
    const d = migrate(data, trades)
    expect(report(d).gains.total).toBe(portfolio(d, '2026-12-27').realised)
  })
})
