import { describe, expect, test } from 'vitest'
import type { Activity, Holding, LedgerData } from '@/core/types'
import { account, ledger, tx } from './fixtures'
import { investmentReturn, investmentSeries, portfolio } from './investments'
import { accountSeries, netWorth, netWorthSeries, worthChange, valuesAt } from './ledger'
import { investmentMonths } from './reports'

/* What is known only from the day tracking began. Every expected figure is worked out by hand in the comments. */

let n = 0
const act = (kind: Activity['kind'], date: string, a: Partial<Activity> = {}): Activity => ({ id: `a${++n}`, accountId: 'inv', holdingId: 'h', kind, date, fee: 0, cash: 0, createdAt: n, ...a })
/** Shares taken from a statement, with no activity that explains them. */
const stated = (date: string, quantity: string, a: Partial<Activity> = {}) => act('transfer-in', date, { id: `position-${++n}`, quantity, ...a })
const holding = (prices: Holding['prices'] = [], id = 'h'): Holding => ({ id, accountId: 'inv', symbol: id.toUpperCase(), name: id, assetClass: 'us-stock', color: '', prices })
const world = (activities: Activity[], holdings: Holding[], extra: Partial<LedgerData> = {}) =>
  ledger({ accounts: [account({ id: 'inv', kind: 'investment', openingDate: '2024-01-01' })], activities, holdings, ...extra })
const TODAY = '2026-12-27'

describe('before the first known price', () => {
  test('a transfer valued from a later quote makes only that month’s gain unknown', () => {
    const data = world([act('transfer-in', '2026-01-10', { quantity: '10' })], [
      holding([{ date: '2026-01-22', price: 5000 }, { date: '2026-02-28', price: 5300 }]),
    ])
    expect(investmentReturn(data, '2026-01-01', '2026-01-31')).toMatchObject({ gain: null, unknown: 'prices' })
    expect(investmentReturn(data, '2026-02-01', '2026-02-28').gain).toBe(3000)
    expect(investmentMonths(data, { from: '2026-01-01', to: '2026-02-28' })).toMatchObject([
      { added: 50_000, gain: null }, { added: 0, gain: 3000 },
    ])
  })

  // 100 shares, worth $50 each today: $5,000.
  const d = world([stated('2024-12-26', '100')], [holding([{ date: TODAY, price: 5000 }])])

  test('the nearest known price is used, and is marked as an estimate', () => {
    expect(valuesAt(d, ['2024-12-25', '2024-12-26', '2026-12-26', TODAY]).map((v) => v[0])).toEqual([0, 500_000, 500_000, 500_000])
    expect(netWorth(d, '2026-12-26')).toEqual({ date: '2026-12-26', assets: 500_000, liabilities: 0, net: 500_000, estimated: true })
    expect(netWorth(d, TODAY)).toEqual({ date: TODAY, assets: 500_000, liabilities: 0, net: 500_000 })
    expect(netWorthSeries(d, '2026-12-25', TODAY).map((p) => !!p.estimated)).toEqual([true, true, false])
    expect(accountSeries(d, 'inv', '2026-12-26', TODAY).map((p) => !!p.estimated)).toEqual([true, false])
    expect(investmentSeries(d, '2026-12-26', TODAY).map((p) => !!p.estimated)).toEqual([true, false])
    // Nothing is held yet, so nothing is estimated.
    expect(netWorth(d, '2024-12-25').estimated).toBeUndefined()
    // The estimate is only calculated. No gain is worked out from it either.
    expect(d.holdings[0].prices).toHaveLength(1)
    const [p] = portfolio({ ...d, activities: [stated('2024-12-26', '100', { costBasis: 1000 })] }, '2025-06-01').positions
    expect(p).toMatchObject({ value: 500_000, estimated: true, unrealised: 0, unrealisedRatio: null })
  })

  test('splits between then and the price are taken into account', () => {
    // 25 shares become 50 and then 100. At $50 now, one share was worth $100 before the second split and $200 before the first.
    const s = world([stated('2024-12-26', '25'), act('split', '2025-06-01', { ratio: '2' }), act('split', '2026-02-01', { ratio: '2' })], [holding([{ date: TODAY, price: 5000 }])])
    expect(valuesAt(s, ['2025-01-01', '2025-05-31', '2025-06-01', '2026-02-01', TODAY]).map((v) => v[0])).toEqual([500_000, 500_000, 500_000, 500_000, 500_000])
    // A price from between the splits, $80 for each of 50 shares, is the nearest one for all that comes before it.
    const q = world(s.activities, [holding([{ date: '2025-08-01', price: 8000 }, { date: TODAY, price: 5000 }])])
    expect(valuesAt(q, ['2025-01-01', '2025-06-01', '2025-08-01', '2026-02-01', TODAY]).map((v) => v[0])).toEqual([400_000, 400_000, 400_000, 400_000, 500_000])
  })

  test('a price the user enters, or one from a purchase, takes over from its day on', () => {
    const mine = world(d.activities, [holding([{ date: '2026-06-30', price: 3000 }, { date: TODAY, price: 5000 }])])
    expect(netWorthSeries(mine, '2026-06-29', '2026-07-01').map((p) => [p.net, !!p.estimated])).toEqual([[300_000, true], [300_000, false], [300_000, false]])
    // Bought 10 more at $40 on 2 March: 100 shares were worth about $4,000 the day before.
    const bought = world([...d.activities, act('buy', '2026-03-02', { quantity: '10', price: '40', cash: -40_000 })], d.holdings)
    expect(netWorthSeries(bought, '2026-03-01', '2026-03-02').map((p) => [p.net, !!p.estimated])).toEqual([[400_000, true], [400_000, false]])
  })

  test('without any price there is no value, and none is made up', () => {
    const none = world([stated('2024-12-26', '100')], [holding()])
    expect(netWorth(none, TODAY)).toEqual({ date: TODAY, assets: 0, liabilities: 0, net: 0 })
    expect(investmentReturn(none, '2026-01-01', TODAY).gain).toBe(0)
  })
})

describe('starting to track something is not growth', () => {
  test('accounts, loans and holdings that enter with a current balance are kept apart from what changed', () => {
    const d = ledger({
      accounts: [
        account({ id: 'chk', kind: 'checking', openingBalance: 1_000_000, openingDate: '2026-01-01' }),
        account({ id: 'sav', kind: 'savings', openingBalance: 300_000, openingDate: '2026-12-20' }),
        account({ id: 'loan', kind: 'loan', openingBalance: -700_000, openingDate: '2026-12-21' }),
        account({ id: 'inv', kind: 'investment', openingBalance: 50_000, openingDate: '2026-12-22' }),
        account({ id: 'home', kind: 'asset', openingDate: '2026-12-23', valuations: [{ date: '2026-12-23', value: 9_000_000 }, { date: '2026-12-26', value: 9_100_000 }] }),
      ],
      transactions: [tx({ date: '2026-12-24', amount: 2000 }), tx({ date: '2026-12-25', amount: 5000, type: 'income', accountId: 'sav' })],
      activities: [stated('2026-12-22', '100')], holdings: [holding([{ date: '2026-12-22', price: 5000 }, { date: TODAY, price: 5100 }])],
    })
    const r = worthChange(d, '2026-12-01', TODAY)
    // In: 3,000 − 7,000 + 500 + 90,000 + 100 × 50 = 91,500. Changed: −20 + 50 + 1,000 (home) + 100 (shares) = 1,130.
    expect(r).toMatchObject({ start: 1_000_000, tracked: 9_150_000, change: 113_000, estimated: false })
    expect(r.end).toBe(1_000_000 + 9_150_000 + 113_000)
    expect(r.accounts.map((a) => [a.tracked, a.change])).toEqual([[0, -2000], [300_000, 5000], [-700_000, 0], [550_000, 10_000], [9_000_000, 100_000]])
    expect([r.assets, r.liabilities]).toEqual([113_000, 0])
    // From a day on which everything is there, nothing is new.
    expect(worthChange(d, '2026-12-23', TODAY)).toMatchObject({ tracked: 0, change: 113_000 })
  })

  test('shares moved between two tracked accounts cancel out', () => {
    const d = ledger({
      accounts: ['inv', 'two'].map((id) => account({ id, kind: 'investment' })),
      holdings: [holding([{ date: '2026-01-01', price: 1000 }]), { ...holding([{ date: '2026-01-01', price: 1000 }], 'k'), accountId: 'two' }],
      activities: [act('buy', '2026-01-01', { quantity: '10', price: '10' }), act('transfer-out', '2026-06-01', { quantity: '4' }), act('transfer-in', '2026-06-01', { quantity: '4', holdingId: 'k', accountId: 'two' })],
    })
    expect(worthChange(d, '2026-02-01', TODAY)).toMatchObject({ tracked: 0, change: 0 })
  })
})

describe('return', () => {
  const cash = { accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 8_000_000, openingDate: '2025-01-01' })] }

  test('shares that enter during the period are neither a gain nor a known return', () => {
    // $80,000 in cash all year, and $2,000,000 of shares first stated today.
    const d = world([stated(TODAY, '10000')], [holding([{ date: TODAY, price: 20_000 }])], cash)
    expect(investmentReturn(d, '2025-12-28', TODAY)).toMatchObject({ gain: 0, ratio: null, annualised: null, tracked: 200_000_000, unknown: 'tracked' })
    // One day later they are worth $2,010,000: a gain of $10,000 since they are tracked, still without a return for the year.
    const later = { ...d, holdings: [holding([{ date: TODAY, price: 20_000 }, { date: '2026-12-28', price: 20_100 }])] }
    expect(investmentReturn(later, '2025-12-29', '2026-12-28')).toMatchObject({ gain: 1_000_000, ratio: null })
    // Measured from the day they were known, the return is 10,000 ÷ 2,080,000.
    expect(investmentReturn(later, '2026-12-28', '2026-12-28')).toMatchObject({ gain: 1_000_000, ratio: 1_000_000 / 208_000_000, tracked: 0 })
  })

  test('when prices at the start are not known, gain and return are not known either', () => {
    const d = world([stated('2024-12-26', '10000')], [holding([{ date: TODAY, price: 20_000 }])], cash)
    expect(investmentReturn(d, '2025-12-28', TODAY)).toMatchObject({ gain: null, ratio: null, annualised: null, unknown: 'prices', knownFrom: TODAY })
    // Sold before the period began, so its missing prices do not matter.
    const sold = world([stated('2024-12-26', '10'), act('sell', '2025-06-01', { quantity: '10', cash: 5000 })], [holding()], cash)
    expect(investmentReturn(sold, '2025-12-28', TODAY)).toMatchObject({ gain: 0, ratio: 0 })
  })

  test('an account that opens later is money put in, as it always was', () => {
    // $1,000 all year, another $1,000 from 2 July (183 of 365 days), and $100 of income: 10,000 ÷ (100,000 + 100,000 × 183 ÷ 365).
    const d = ledger({
      accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 100_000, openingDate: '2025-01-01' }), account({ id: 'two', kind: 'investment', openingBalance: 100_000, openingDate: '2026-07-02' })],
      transactions: [tx({ date: '2026-12-01', amount: 10_000, type: 'income', accountId: 'inv' })],
    })
    const r = investmentReturn(d, '2026-01-01', '2026-12-31')
    expect(r).toMatchObject({ gain: 10_000, tracked: 100_000 })
    expect(r.ratio).toBeCloseTo(10_000 / (100_000 + (100_000 * 183) / 365), 12)
    expect(r.unknown).toBeUndefined()
  })

  test('shares moved in without a price count as money put in once a price is known', () => {
    // 10 shares arrive on 1 June. The first price, $30, is from 1 July; $33 follows on 1 August.
    const d = world([act('transfer-in', '2026-06-01', { quantity: '10' })], [holding([{ date: '2026-07-01', price: 3000 }, { date: '2026-08-01', price: 3300 }])], cash)
    expect(investmentSeries(d, '2026-05-31', '2026-08-01', 'month').map((p) => [p.value - 8_000_000, p.contributed - 8_000_000])).toEqual([[0, 0], [30_000, 30_000], [30_000, 30_000], [33_000, 30_000]])
    expect(investmentReturn(d, '2026-05-01', '2026-08-01').gain).toBeNull()
    expect(investmentReturn(d, '2026-07-02', '2026-08-01')).toMatchObject({ gain: 3000, ratio: 3000 / 8_030_000 })
  })
})
