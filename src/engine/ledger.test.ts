import { expect, test } from 'vitest'
import { tradeToActivity, type LegacyTrade } from '@/core/legacy'
import type { Holding } from '@/core/types'
import { byCategory, byMerchant, monthToDate, previousRange, summary } from './aggregate'
import { account, ledger, tx } from './fixtures'
import { investmentReturn, investmentSeries, portfolio, positions } from './investments'
import { balances, baseDate, netWorth, netWorthMonths, netWorthSeries, register, trackedFrom } from './ledger'

test('a card payment moves money but is neither income nor expense', () => {
  const d = ledger({ transactions: [
    tx({ date: '2026-01-02', amount: 5000, type: 'income', categoryId: 'pay' }),
    tx({ date: '2026-01-03', amount: 2000, accountId: 'card', categoryId: 'food' }),
    tx({ date: '2026-01-04', amount: 1500, type: 'transfer', toAccountId: 'card' }),
  ] })
  expect(balances(d, '2026-01-04')).toEqual({ chk: 3500, sav: 0, card: -500, loan: 0 })
  expect(netWorth(d, '2026-01-04')).toEqual({ date: '2026-01-04', assets: 3500, liabilities: 500, net: 3000 })
  expect(summary(d)).toEqual({ income: 5000, expenses: 2000, net: 3000, savingsRate: 0.6 })
  expect(register(d, 'chk').map((r) => r.balance)).toEqual([5000, 3500])
})

test('refunds reduce spending and splits count per category', () => {
  const d = ledger({ transactions: [
    tx({ date: '2026-01-02', amount: 3000, payee: 'Big Shop', splits: [{ id: 'a', categoryId: 'food', amount: 2000 }, { id: 'b', categoryId: 'home', amount: 1000 }] }),
    tx({ date: '2026-01-05', amount: -500, payee: ' big  shop', categoryId: 'food' }),
  ] })
  expect(byCategory(d).map((c) => [c.categoryId, c.amount])).toEqual([['food', 1500], ['home', 1000]])
  expect(byMerchant(d)).toMatchObject([{ amount: 2500, count: 2, share: 1 }])
  expect(summary(d, { categoryIds: ['food'] })).toEqual({ income: 0, expenses: 1500, net: -1500, savingsRate: null })
  expect(balances(d, '2026-01-31').chk).toBe(-2500)
})

test('same point last month clamps to a shorter month', () => {
  const d = ledger({ transactions: [tx({ date: '2026-02-28', amount: 100 }), tx({ date: '2026-03-31', amount: 300 })] })
  const m = monthToDate(d, '2026-03-31')
  expect([m.previousTo, m.previous.expenses, m.current.expenses, m.expensesChange]).toEqual(['2026-02-28', 100, 300, 2])
  expect(previousRange('2026-03-01', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
})

const holding = (prices: Holding['prices']): Holding => ({ id: 'h', accountId: 'inv', symbol: 'ABC', name: '', assetClass: 'us-stock', color: '', prices })
/** Written as ledgers stored them before activities, and read as they are now. */
const trade = (id: string, date: string, kind: LegacyTrade['kind'], shares: number, price: number, fee = 0, alreadyOwned?: true) =>
  tradeToActivity({ id, holdingId: 'h', date, kind, shares, price, fee, ...(alreadyOwned ? { alreadyOwned } : {}) }, 'inv')
const investing = () => ledger({
  accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 100000 }), account({ id: 'inv', kind: 'investment' })],
  transactions: [tx({ date: '2026-01-01', amount: 40000, type: 'transfer', toAccountId: 'inv' })],
  holdings: [holding([{ date: '2026-01-01', price: 1000 }, { date: '2026-02-15', price: 3000 }])],
  activities: [trade('1', '2026-01-02', 'buy', 10, 1000), trade('2', '2026-01-10', 'buy', 10, 2000), trade('3', '2026-02-01', 'sell', 5, 3000, 100)],
})

test('average cost: a sell realises a gain and leaves the average unchanged', () => {
  const [p] = positions(investing(), '2026-02-28')
  // 10 @ 10 + 10 @ 20 = average 15. Selling 5 @ 30 less a 1.00 fee gains 149 - 75 = 74.
  expect(p).toMatchObject({ shares: 15, averageCost: 1500, costBasis: 22500, realised: 7400, value: 45000, unrealised: 22500 })
})

test('investment value is cash plus shares at the latest price, and matches net worth', () => {
  const d = investing()
  const f = portfolio(d, '2026-02-28')
  expect([f.cash, f.total]).toEqual([24900, 69900])
  expect(netWorth(d, '2026-02-28').net).toBe(60000 + 69900)
  expect(portfolio(d, '2026-02-14').total).toBe(24900 + 15 * 1000)
  const r = investmentReturn(d, '2025-12-01', '2026-02-28')
  expect([r.from, r.gain, r.ratio]).toEqual(['2026-01-01', 29900, 29900 / 40000])
})

test('shares already owned have a cost and count as put in, but never touch cash', () => {
  const d = { ...investing(), activities: [trade('1', '2024-06-01', 'buy', 10, 1000, 50, true), trade('2', '2026-02-20', 'sell', 4, 3000)] }
  expect(positions(d, '2026-02-01')[0]).toMatchObject({ costBasis: 10050, shares: 10 })
  expect(portfolio(d, '2026-02-01')).toMatchObject({ cash: 40000, total: 50000 })
  expect(portfolio(d, '2026-02-28')).toMatchObject({ cash: 52000, realised: 12000 - 4020 })
  expect(register(d, 'inv').map((r) => [r.effect, r.balance])).toEqual([[0, 0], [40000, 40000], [12000, 52000]])
  expect(investmentSeries(d, '2026-01-01', '2026-02-28').at(-1)).toMatchObject({ value: 70000, contributed: 50050 })
  expect(investmentReturn(d, '2024-01-01', '2026-02-28')).toMatchObject({ from: '2024-06-01', gain: 19950 })
  expect(trackedFrom(d)).toBe('2024-06-01')
})

test('a sale of more shares than were held keeps its cash, and the gain on the missing shares is unknown', () => {
  const d = { ...investing(), activities: [trade('1', '2026-01-02', 'buy', 1, 1000), trade('2', '2026-01-03', 'sell', 5, 1000)] }
  expect(positions(d, '2026-02-28')[0]).toMatchObject({ shares: 0, costBasis: 0, realised: 0, realisedComplete: false })
  expect(portfolio(d, '2026-02-28').total).toBe(40000 - 1000 + 5000)
})

test('assets use the latest valuation, and the series matches single dates', () => {
  const d = investing()
  d.accounts.push(account({ id: 'home', kind: 'asset', openingBalance: 500, valuations: [{ date: '2026-02-01', value: 900 }] }))
  const s = netWorthSeries(d, '2026-01-01', '2026-02-20', 'month')
  expect(s.map((p) => p.date)).toEqual(['2026-01-01', '2026-01-31', '2026-02-20'])
  for (const p of netWorthSeries(d, '2026-01-01', '2026-02-20')) expect(p).toEqual(netWorth(d, p.date))
  expect(balances(d, '2026-01-31').home).toBe(500)
  expect(balances(d, '2026-02-01').home).toBe(900)
})

test('comparisons start the day before the range, but not before any history', () => {
  const d = ledger({
    accounts: [account({ id: 'chk', kind: 'checking', openingDate: '2025-01-01' }), account({ id: 'sav', kind: 'savings', openingDate: '2024-01-01' })],
    transactions: [tx({ date: '2023-06-01', amount: 100, accountId: 'sav' })],
  })
  expect(baseDate(d, '2026-02-01', '2026-06-30')).toBe('2026-01-31')
  // A transaction dated before the account was added still counts as history.
  expect(baseDate(d, '2020-01-01', '2026-06-30')).toBe('2023-06-01')
  expect(baseDate(d, '2020-01-01', '2026-06-30', (a) => a.id === 'chk')).toBe('2025-01-01')
})

test('net worth months start where history starts, and add up to the change', () => {
  const d = ledger({
    accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 50000, openingDate: '2026-02-10' }), account({ id: 'sav', kind: 'savings', openingBalance: 9000, openingDate: '2026-03-15' })],
    transactions: [tx({ date: '2026-02-20', amount: 1000 }), tx({ date: '2026-03-05', amount: 4000, type: 'income' })],
  })
  const { start, months } = netWorthMonths(d, '2026-01-01', '2026-04-10')
  expect(start).toMatchObject({ date: '2026-02-10', net: 50000 })
  expect(months.map((m) => [m.month, m.date, m.change, m.tracked])).toEqual([
    ['2026-02', '2026-02-28', -1000, 0], ['2026-03', '2026-03-31', 4000, 9000], ['2026-04', '2026-04-10', 0, 0],
  ])
  expect(months.reduce((s, m) => s + m.change + m.tracked, 0)).toBe(netWorth(d, '2026-04-10').net - start.net)
  // A range that starts later measures its first month from the day before it.
  expect(netWorthMonths(d, '2026-03-01', '2026-03-31').start.date).toBe('2026-02-28')
})
