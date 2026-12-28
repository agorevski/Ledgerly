import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { checkFunds } from './check-funds.ts'

const TODAY = '2026-08-31'
let dir: string

const put = (file: string, change: Record<string, unknown> = {}) => {
  const symbol = file.replace('local/', '').replace(/\.(json|yaml)$/, '')
  const fund = {
    symbol, name: 'Example fund', asOf: '2026-06-30', sourceUrl: 'https://example.com/fund.pdf', fetchedOn: '2026-08-01',
    ...(file.endsWith('.yaml') ? { updated_date: '2026-08-01T09:30:00-07:00', data_source: ['https://example.com/fund.pdf', 'Plan fact sheet, June 2026'] } : {}),
    weights: { country: { US: 0.9 } }, ...change,
  }
  writeFileSync(join(dir, file), file.endsWith('.yaml') ? stringify(fund) : JSON.stringify(fund))
}

beforeEach(() => {
  dir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.check-funds-'))
  mkdirSync(join(dir, 'local'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('checkFunds', () => {
  it('accepts good files in both folders, and a missing local folder', () => {
    put('AAA.json')
    put('local/PLAN-2050.yaml')
    expect(checkFunds(dir, TODAY)).toEqual([
      { file: 'AAA.json', errors: [], warnings: [] },
      { file: 'local/PLAN-2050.yaml', errors: [], warnings: [] },
    ])
    rmSync(join(dir, 'local'), { recursive: true })
    expect(checkFunds(dir, TODAY)).toHaveLength(1)
  })

  it('keeps unlisted symbols out of the shared folder', () => {
    put('PLAN-2050.json')
    expect(checkFunds(dir, TODAY)[0].errors).toEqual([expect.stringContaining('data/exposure/local')])
  })

  it('reports format problems and bad JSON, and still checks the other files', () => {
    put('AAA.json', { weights: { country: { US: 90 } } })
    writeFileSync(join(dir, 'BBB.json'), '{ "symbol": ')
    writeFileSync(join(dir, 'CCC.json'), 'null')
    put('DDD.json')
    const reports = checkFunds(dir, TODAY)
    expect(reports.map((r) => r.errors.length > 0)).toEqual([true, true, true, false])
    expect(reports[1].errors[0]).toMatch(/^cannot be read/)
  })

  it('only warns about duplicates and figures older than six months', () => {
    put('AAA.json', { asOf: '2026-02-28' })
    put('BBB.json', { asOf: '2026-02-27' })
    put('local/AAA.yaml')
    const reports = checkFunds(dir, TODAY)
    expect(reports.flatMap((r) => r.errors)).toEqual([])
    expect(reports.map((r) => r.warnings)).toEqual([['is also in local/AAA.yaml'], [expect.stringContaining('2026-02-27')], []])
  })

  it('checks only the symbols asked for, in any case, and reports missing ones', () => {
    put('AAA.json')
    put('BBB.json', { name: '' })
    expect(checkFunds(dir, TODAY, ['aaa', 'zzz'])).toEqual([
      { file: 'AAA.json', errors: [], warnings: [] },
      { file: 'ZZZ.json', errors: ['does not exist'], warnings: [] },
    ])
  })

  const local = (change: Record<string, unknown>) => { put('local/PLAN-1.yaml', change); return checkFunds(dir, TODAY)[0].errors }
  it('wants a local file to say when it was updated and where every figure came from', () => {
    expect(local({})).toEqual([])
    expect(local({ updated_date: undefined, data_source: undefined })).toEqual([expect.stringContaining('updated_date'), expect.stringContaining('data_source')])
    for (const v of ['2026-08-01', '2026-08-01T09:30:00', '2026-02-30T09:30:00Z', 'yesterday', 5]) expect(local({ updated_date: v }), String(v)).toEqual([expect.stringContaining('needs updated_date')])
    expect(local({ updated_date: '2026-09-02T00:00:00Z' })).toEqual(['has updated_date in the future'])
    expect(local({ updated_date: '2026-09-01T03:00:00Z' })).toEqual([])
    expect(local({ updated_date: '2026-07-01T00:00:00Z' })).toEqual(['has updated_date earlier than fetchedOn'])
    const main = 'https://example.com/fund.pdf'
    for (const v of [[], main, null]) expect(local({ data_source: v })).toEqual([expect.stringContaining('needs data_source')])
    expect(local({ data_source: ['https://example.com/other'] })).toEqual(['needs its sourceUrl in data_source too'])
    expect(local({ data_source: [main, 'http://example.com/x'] })).toEqual([expect.stringContaining('not an https address')])
    expect(local({ data_source: [main, main] })).toEqual(['lists a data_source twice'])
    expect(local({ data_source: [main, ' '] })).toHaveLength(1)
  })
  it('checks these fields in a shared file only when it has them', () => {
    put('AAA.json', { updated_date: 'soon' })
    put('BBB.json')
    expect(checkFunds(dir, TODAY).map((r) => r.errors.length)).toEqual([1, 0])
  })
  it('keeps YAML in the local folder and JSON in the shared one', () => {
    put('AAA.yaml')
    put('local/PLAN-1.json')
    writeFileSync(join(dir, 'local/PLAN-2.yml'), 'symbol: PLAN-2')
    expect(checkFunds(dir, TODAY).map((r) => r.errors)).toEqual([[expect.stringContaining('.json')], [expect.stringContaining('PLAN-1.yaml')], [expect.stringContaining('PLAN-2.yaml')]])
  })
  it('reads YAML safely: Norway stays Norway, and repeated keys and aliases are refused', () => {
    const write = (weights: string) => {
      writeFileSync(join(dir, 'local/PLAN-1.yaml'), `symbol: PLAN-1\nname: Plan\nasOf: 2026-06-30\nsourceUrl: https://example.com/f\nfetchedOn: 2026-08-01\nupdated_date: 2026-08-01T10:00:00Z\ndata_source:\n  - https://example.com/f\nweights:\n${weights}`)
      return checkFunds(dir, TODAY)[0].errors
    }
    expect(write('  country:\n    NO: 0.5\n    US: 0.2\n')).toEqual([])
    expect(write('  country:\n    US: 0.5\n    US: 0.2\n')).toEqual([expect.stringMatching(/^cannot be read/)])
    expect(write('  country: &a\n    US: 0.5\n  region: *a\n')).toEqual([expect.stringMatching(/^cannot be read/)])
  })
})
