import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeTable, type Cells } from '../src/data/fund-table.ts'

/** For tests only. */
export type { Cells }
const SOURCE = 'https://example.com/fund.pdf'
export const cells = (symbol: string, change: Cells = {}): Cells => ({
  symbol, name: `Fund ${symbol}`, asOf: '2026-01-31', sourceUrl: SOURCE, fetchedOn: '2026-02-01', updated_date: '2026-02-01T12:00:00Z', data_source: SOURCE, ...change,
})
export const csv = writeTable
export const writeTables = (dir: string, stocks: Cells[], funds: Cells[]) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'stocks.csv'), csv('stocks.csv', stocks))
  writeFileSync(join(dir, 'funds.csv'), csv('funds.csv', funds))
}
