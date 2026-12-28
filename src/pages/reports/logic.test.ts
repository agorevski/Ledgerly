import { expect, test } from 'vitest'
import { createSampleData } from '@/data/sample'
import { investmentReturn, liquidAt, netWorth, summary } from '@/engine'
import { account, ledger, tx } from '@/engine/fixtures'
import { annualReview, buckets, cashFlowReport, comparison, comparisonSpan, investmentMonths, netWorthReport, sortRows, summariseBuckets, tableCsv, yearOverYear } from './logic'

const today = '2026-12-27'
const sample = createSampleData(today)

test('running periods compare with the same days earlier, whole months with whole months', () => {
  expect(comparisonSpan({ from: '2026-12-01', to: today })).toEqual({ from: '2026-11-01', to: '2026-11-27' })
  expect(comparisonSpan({ from: '2026-01-01', to: today })).toEqual({ from: '2025-01-01', to: '2025-12-27' })
  expect(comparisonSpan({ from: '2026-02-01', to: '2026-02-28' })).toEqual({ from: '2026-01-01', to: '2026-01-31' })
  expect(comparisonSpan({ from: '2026-03-10', to: '2026-03-19' })).toEqual({ from: '2026-02-28', to: '2026-03-09' })
})

test('a comparison needs history from near the start of the earlier period', () => {
  const span = { from: '2026-12-01', to: '2026-12-31' }
  expect(comparison(span, '2026-11-03').status).toBe('full')
  expect(comparison(span, '2026-11-12').status).toBe('partial')
  expect(comparison(span, '2026-12-02').status).toBe('none')
  expect(comparison(span, undefined).status).toBe('none')
})

test('buckets cover the range once and add up to the engine summary', () => {
  for (const span of [{ from: '2026-12-01', to: today }, { from: '2026-11-04', to: today }, { from: '2026-01-15', to: today }]) {
    const { list } = buckets(span, 1)
    expect(list[0].from).toBe(span.from)
    expect(list[list.length - 1].to).toBe(span.to)
    const rows = summariseBuckets(sample, span, list)
    const total = summary(sample, span)
    expect(rows.reduce((s, r) => s + r.income, 0)).toBe(total.income)
    expect(rows.reduce((s, r) => s + r.expenses, 0)).toBe(total.expenses)
  }
})

test('cash flow ties to account balances and ignores moves between cash accounts', () => {
  const span = { from: '2026-10-01', to: today }
  const r = cashFlowReport(sample, span, buckets(span, 0).list)
  expect(r.opening).toBe(liquidAt(sample, '2026-09-30'))
  expect(r.closing).toBe(liquidAt(sample, today))
  expect(r.opening + r.moneyIn - r.moneyOut).toBe(r.closing)

  const data = ledger({
    accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 5000, openingDate: '2026-01-02' }), account({ id: 'sav', kind: 'savings' }), account({ id: 'card', kind: 'credit' })],
    transactions: [
      tx({ date: '2026-01-05', amount: 1000, type: 'transfer', toAccountId: 'sav' }),
      tx({ date: '2026-01-06', amount: 700, type: 'transfer', toAccountId: 'card' }),
      tx({ date: '2026-01-07', amount: 300, accountId: 'card' }),
      tx({ date: '2026-01-08', amount: -200 }),
    ],
  })
  const jan = { from: '2026-01-01', to: '2026-01-31' }
  const flows = (id?: string) => cashFlowReport(data, jan, [], id).flows.map((f) => [f.label, f.direction, f.amount])
  // What was in the account when it was added did not come in.
  expect(cashFlowReport(data, jan, buckets(jan, 0).list)).toMatchObject({ opening: 0, tracked: 5000, moneyIn: 200, moneyOut: 700, closing: 4500 })
  expect(flows()).toEqual([['Refunds', 'in', 200], ['Credit card payments', 'out', 700]])
  expect(flows('sav')).toEqual([['From other cash accounts', 'in', 1000]])
})

test('year over year caps the range and totals only months with history on both sides', () => {
  const data = ledger({ transactions: [tx({ date: '2025-10-02', amount: 100 }), tx({ date: '2025-12-30', amount: 50 }), tx({ date: '2026-02-01', amount: 999 }), tx({ date: '2026-12-05', amount: 300 })] })
  const r = yearOverYear(data, { from: '2024-01-01', to: today }, undefined, '2025-10-02')
  expect(r.capped).toBe(true)
  expect(r.span.from).toBe('2026-01-01')
  expect(r.rows.map((x) => x.previous !== null)).toEqual([...Array(9).fill(false), true, true, true])
  expect(r.matched).toMatchObject({ months: 3, now: { expenses: 300 }, before: { expenses: 100 } })
})

test('net worth report starts from opening balances and its months add up to the change', () => {
  const r = netWorthReport(sample, { from: '2020-01-01', to: today })
  expect(r.start.date).toBe(sample.accounts[0].openingDate)
  expect(r.end.net).toBe(netWorth(sample, today).net)
  expect(r.months.reduce((s, m) => s + m.change + m.tracked, 0)).toBe(r.end.net - r.start.net)
  expect(r.accounts.reduce((s, a) => s + a.change + a.tracked, 0)).toBe(r.end.net - r.start.net)
})

test('investments measure the first month from the day before the range, wherever it starts', () => {
  const data = ledger({
    accounts: [account({ id: 'chk', kind: 'checking' }), account({ id: 'inv', kind: 'investment', openingBalance: 100000 })],
    transactions: [
      tx({ date: '2026-02-10', amount: 50000, type: 'transfer', toAccountId: 'inv' }), tx({ date: '2026-02-20', amount: 700, type: 'income', accountId: 'inv' }),
      tx({ date: '2026-03-20', amount: 3000, type: 'transfer', toAccountId: 'inv' }), tx({ date: '2026-03-25', amount: 40, type: 'income', accountId: 'inv' }),
    ],
  })
  expect(investmentMonths(data, { from: '2026-03-15', to: '2026-04-10' }).map((m) => [m.from, m.added, m.gain, m.value])).toEqual([
    ['2026-03-15', 3000, 40, 153740], ['2026-04-01', 0, 0, 153740],
  ])
  for (const span of [{ from: '2026-10-15', to: today }, { from: '2026-12-10', to: '2026-12-20' }, { from: '2026-10-01', to: '2026-11-30' }, { from: '2020-01-05', to: today }]) {
    expect(investmentMonths(sample, span).reduce((s, m) => s + m.gain!, 0)).toBe(investmentReturn(sample, span.from, span.to).gain)
  }
})

test('annual review compares the running year with the same days last year', () => {
  const r = annualReview(sample, 2026, today)
  expect(r.soFar).toBe(true)
  expect(r.previous?.span).toEqual({ from: '2025-01-01', to: '2025-12-27' })
  expect(r.totals).toEqual(summary(sample, { from: '2026-01-01', to: today }))
  expect(annualReview(sample, 2025, today).previous).toBeNull()
})

test('CSV keeps the shown order, writes plain numbers and defuses formulas', () => {
  const columns = [
    { key: 'n', label: 'Name', value: (r: { n: string; v: number | null }) => r.n },
    { key: 'v', label: 'Amount', kind: 'money' as const, value: (r: { n: string; v: number | null }) => r.v },
  ]
  const rows = sortRows([{ n: '=SUM(A1)', v: -1205 }, { n: 'B', v: null }, { n: 'C', v: 300 }], columns, { key: 'v', dir: -1 })
  expect(tableCsv(columns, rows, ['Total', -905])).toBe('\uFEFF"Name","Amount"\r\n"C",3.00\r\n"\'=SUM(A1)",-12.05\r\n"B",\r\n"Total",-9.05\r\n')
})
