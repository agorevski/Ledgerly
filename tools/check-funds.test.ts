import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFunds } from './check-funds.ts'

const TODAY = '2026-08-31'
let dir: string

const put = (file: string, change: Record<string, unknown> = {}) => {
  const symbol = file.replace('local/', '').replace('.json', '')
  writeFileSync(join(dir, file), JSON.stringify({
    symbol, name: 'Example fund', asOf: '2026-06-30', sourceUrl: 'https://example.com/fund.pdf', fetchedOn: '2026-08-01',
    weights: { country: { US: 0.9 } }, ...change,
  }))
}

beforeEach(() => {
  dir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.check-funds-'))
  mkdirSync(join(dir, 'local'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('checkFunds', () => {
  it('accepts good files in both folders, and a missing local folder', () => {
    put('AAA.json')
    put('local/PLAN-2050.json')
    expect(checkFunds(dir, TODAY)).toEqual([
      { file: 'AAA.json', errors: [], warnings: [] },
      { file: 'local/PLAN-2050.json', errors: [], warnings: [] },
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
    put('local/AAA.json')
    const reports = checkFunds(dir, TODAY)
    expect(reports.flatMap((r) => r.errors)).toEqual([])
    expect(reports.map((r) => r.warnings)).toEqual([['is also in local/AAA.json'], [expect.stringContaining('2026-02-27')], []])
  })

  it('checks only the symbols asked for, in any case, and reports missing ones', () => {
    put('AAA.json')
    put('BBB.json', { name: '' })
    expect(checkFunds(dir, TODAY, ['aaa', 'zzz'])).toEqual([
      { file: 'AAA.json', errors: [], warnings: [] },
      { file: 'ZZZ.json', errors: ['does not exist'], warnings: [] },
    ])
  })
})
