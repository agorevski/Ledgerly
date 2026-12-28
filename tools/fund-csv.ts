import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COLUMNS, type TableName } from '../src/data/fund-table.ts'

/** For tests only. */
export type Cells = Record<string, string>
const SOURCE = 'https://example.com/fund.pdf'
export const cells = (symbol: string, change: Cells = {}): Cells => ({
  symbol, name: `Fund ${symbol}`, asOf: '2026-01-31', sourceUrl: SOURCE, fetchedOn: '2026-02-01', updated_date: '2026-02-01T12:00:00Z', data_source: SOURCE, ...change,
})
const quoted = (cell: string) => (/[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)
export const csv = (table: TableName, rows: Cells[]) => [COLUMNS[table], ...rows.map((r) => COLUMNS[table].map((c) => quoted(r[c] ?? '')))].map((r) => `${r.join(',')}\n`).join('')
export const writeTables = (dir: string, stocks: Cells[], funds: Cells[]) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'stocks.csv'), csv('stocks.csv', stocks))
  writeFileSync(join(dir, 'funds.csv'), csv('funds.csv', funds))
}
