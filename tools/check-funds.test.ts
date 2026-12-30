import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFunds } from './check-funds.ts'
import { cells, writeTables, type Cells } from './fund-csv.ts'

const TODAY = '2026-08-31'
let dir: string

beforeEach(() => { dir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.check-funds-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('checkFunds', () => {
  it('reports every row of both tables, and only warns about figures older than six months', () => {
    writeTables(dir, [cells('AAA', { asOf: '2026-02-28', fetchedOn: '2026-03-01', updated_date: '2026-03-01T12:00:00Z' })], [cells('BBB'), cells('CCC', { 'country:US': '90' })])
    expect(checkFunds(dir, TODAY)).toEqual([
      { file: 'stocks.csv: AAA', errors: [], warnings: [] },
      { file: 'funds.csv: BBB', errors: [], warnings: [expect.stringContaining('2026-01-31')] },
      { file: 'funds.csv: CCC', errors: [expect.stringContaining('fraction')], warnings: [] },
    ])
  })

  it('uses February 29 as the six-month cutoff in a leap year', () => {
    const dates = { fetchedOn: '2024-03-01', updated_date: '2024-03-01T12:00:00Z' }
    writeTables(dir, [], [cells('AAA', { ...dates, asOf: '2024-02-28' }), cells('BBB', { ...dates, asOf: '2024-02-29' })])
    expect(checkFunds(dir, '2024-08-31').map((r) => r.warnings)).toEqual([[expect.stringContaining('2024-02-28')], []])
  })

  it('checks only the symbols asked for, in any case, and reports missing ones', () => {
    writeTables(dir, [], [cells('AAA'), cells('BBB', { name: '' })])
    expect(checkFunds(dir, TODAY, ['aaa', 'zzz']).map((r) => [r.file, r.errors])).toEqual([['funds.csv: AAA', []], ['ZZZ', ['has no row']]])
  })

  it('reports a missing table and files in the old format', () => {
    writeTables(dir, [], [])
    rmSync(join(dir, 'stocks.csv'))
    mkdirSync(join(dir, 'local'))
    writeFileSync(join(dir, 'local/PLAN-1.yaml'), 'symbol: PLAN-1')
    expect(checkFunds(dir, TODAY).map((r) => r.file)).toEqual(['stocks.csv', 'local/PLAN-1.yaml'])
  })

  const errors = (change: Cells) => { writeTables(dir, [], [cells('PLAN-1', { local: 'yes', fetchedOn: '2026-08-01', updated_date: '2026-08-01T09:30:00-07:00', ...change })]); return checkFunds(dir, TODAY)[0].errors }
  it('wants a row to say when it was updated and where every figure came from', () => {
    expect(errors({})).toEqual([])
    expect(errors({ updated_date: '', data_source: '' })).toEqual([expect.stringContaining('updated_date'), expect.stringContaining('data_source')])
    for (const v of ['2026-08-01', '2026-08-01T09:30:00', '2026-02-30T09:30:00Z', 'yesterday']) expect(errors({ updated_date: v }), v).toEqual([expect.stringContaining('needs updated_date')])
    expect(errors({ updated_date: '2026-09-02T00:00:00Z' })).toEqual(['has updated_date in the future'])
    expect(errors({ updated_date: '2026-09-01T03:00:00Z' })).toEqual([])
    expect(errors({ updated_date: '2026-07-01T00:00:00Z' })).toEqual(['has updated_date earlier than fetchedOn'])
    const main = 'https://example.com/fund.pdf'
    expect(errors({ data_source: 'https://example.com/other' })).toEqual(['needs its sourceUrl in data_source too'])
    expect(errors({ data_source: `${main} | http://example.com/x` })).toEqual([expect.stringContaining('not an https address')])
    expect(errors({ data_source: `${main} | ${main}` })).toEqual(['lists a data_source twice'])
  })
})
