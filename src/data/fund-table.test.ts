import { expect, it } from 'vitest'
import { cells, csv } from '../../tools/fund-csv'
import { readTables } from './fund-table'

const TODAY = '2026-06-01'
const funds = (...rows: Record<string, string>[]) => readTables({ 'funds.csv': csv('funds.csv', rows) }, TODAY)

it('reads a company as single values and a fund as fractions, with blank as unknown', () => {
  const read = readTables({
    'stocks.csv': csv('stocks.csv', [cells('MSFT', { company: 'Microsoft', country: 'US', industry: 'software' })]),
    'funds.csv': csv('funds.csv', [cells('VT', {
      'country:US': '0.6', 'country:NO': '1e-3', 'maturity:0-1': '0.2', companies: 'Apple=0.04; Procter & Gamble, Inc=0.01', expenseRatio: '0',
      data_source: 'https://example.com/fund.pdf | Plan fact sheet, June 2026', note: 'Says "about",\nroughly',
    })]),
  }, TODAY)
  expect(read[0].fund).toMatchObject({ weights: { country: { US: 1 }, industry: { software: 1 } }, companies: { Microsoft: 1 } })
  expect(read[0].fund!.weights).not.toHaveProperty('sector')
  // A line break in a note is refused, and named with its row.
  expect(read[1]).toEqual({ file: 'funds.csv: VT', symbol: 'VT', problems: [expect.stringContaining('note')] })
  expect(funds(cells('VT', { 'country:US': '0.6', 'country:NO': '1e-3', companies: 'Apple=0.04; Procter & Gamble, Inc=0.01', expenseRatio: '0', data_source: 'https://example.com/fund.pdf | Plan fact sheet, June 2026', note: 'Says "about"' }))[0].fund)
    .toMatchObject({ weights: { country: { US: 0.6, NO: 0.001 } }, companies: { Apple: 0.04, 'Procter & Gamble, Inc': 0.01 }, expenseRatio: 0, data_source: ['https://example.com/fund.pdf', 'Plan fact sheet, June 2026'], note: 'Says "about"' })
})

it('names the row that is wrong and keeps the others', () => {
  const read = funds(cells('AAA', { 'country:US': '60%' }), cells('BBB'), cells('CCC', { companies: 'Apple=0.1; Apple=0.2' }), cells('DDD', { asOf: '1/31/2026' }), cells('no symbol'), cells('PLAN-1'), cells('PLAN-2', { local: 'yes' }))
  expect(read.map((e) => [e.file, e.problems.length])).toEqual([
    ['funds.csv: AAA', 1], ['funds.csv: BBB', 0], ['funds.csv: CCC', 1], ['funds.csv: DDD', 1], ['funds.csv: line 6', 1], ['funds.csv: PLAN-1', 1], ['funds.csv: PLAN-2', 0],
  ])
  expect(read[5].problems[0]).toContain('column local')
  expect(read[6].local).toBe(true)
})

it('refuses a symbol with two rows, also when they are in different tables', () => {
  const read = readTables({ 'stocks.csv': csv('stocks.csv', [cells('AAA')]), 'funds.csv': csv('funds.csv', [cells('AAA'), cells('BBB')]) }, TODAY)
  expect(read.map((e) => !!e.fund)).toEqual([false, false, true])
})

it('refuses a table that is damaged as a whole, and a row whose cells have shifted', () => {
  const good = csv('stocks.csv', [cells('AAA')])
  for (const text of ['', good.replace('symbol,', 'ticker,'), good.replace('country', 'county'), good.replace('sector', 'country'), `${good}"BBB`, `${good}"BBB"x,`]) {
    expect(readTables({ 'stocks.csv': text }, TODAY), text.slice(0, 20)).toEqual([{ file: 'stocks.csv', problems: [expect.any(String)] }])
  }
  expect(readTables({ 'stocks.csv': good.replace('Fund AAA', 'Fund, AAA') }, TODAY)[0].problems).toEqual([expect.stringContaining('cells instead of')])
  expect(readTables({ 'stocks.csv': `\uFEFF${good.replaceAll('\n', '\r\n')}` }, TODAY)[0].fund).toBeDefined()
})
