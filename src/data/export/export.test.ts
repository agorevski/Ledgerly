import { describe, expect, test } from 'vitest'
import { emptyData } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { createSampleData } from '../sample'
import { createStarterData } from '../starter'
import { createBackup, csvText, parseBackup, transactionsToCsv } from './index'

const sample = createSampleData('2026-12-27')
const errorsAfter = (change: (file: { version: number; data: LedgerData }) => void) => {
  const file = JSON.parse(createBackup(sample, 0))
  change(file)
  const r = parseBackup(JSON.stringify(file))
  return r.ok ? [] : r.errors
}

describe('backup', () => {
  test.each([['sample', sample], ['empty', emptyData()], ['starter', createStarterData('Sam', 'EUR', 'de-DE')]])('%s data round-trips identically', (_, data) => {
    const text = createBackup(data, 5)
    const r = parseBackup(text)
    if (!r.ok) throw new Error(r.errors.join('\n'))
    expect(r.data).toStrictEqual(data)
    expect(r.warnings).toEqual([])
    expect(createBackup(r.data, 5)).toBe(text)
  })

  test('rejects files that are not usable backups', () => {
    const text = createBackup(sample, 0)
    for (const [input, message] of [[text.slice(0, -50), 'not valid JSON'], ['[]', 'not a Ledgerly backup'], ['{"a":1}', 'not a Ledgerly backup'], ['null', 'not a Ledgerly backup']]) {
      const r = parseBackup(input)
      expect(r.ok ? '' : r.errors[0]).toContain(message)
    }
    expect(errorsAfter((f) => { f.version = 99 })[0]).toContain('newer version')
  })

  test('names the damaged record', () => {
    expect(errorsAfter((f) => { f.data.transactions[0].amount = 1.5 })[0]).toMatch(/^Transaction 1 \(.+\): "amount" is 1.5 but should be a whole number of cents/)
    expect(errorsAfter((f) => { f.data.transactions[0].date = '2026-02-30' })[0]).toContain('"date"')
    expect(errorsAfter((f) => { delete (f.data as Partial<LedgerData>).goals })).toEqual(['The "goals" section is missing or damaged.'])
    expect(errorsAfter((f) => { f.data.accounts[1].id = f.data.accounts[0].id })[0]).toContain('more than once')
    expect(errorsAfter((f) => { f.data.settings.currency = 'dollars' })[0]).toContain('currency')
    expect(errorsAfter((f) => { (f.data.scenarios[0].items[0] as { kind: string }).kind = 'nope' })[0]).toContain('"kind"')
  })

  test('checks references and split totals', () => {
    expect(errorsAfter((f) => { f.data.accounts.pop(); f.data.accounts.shift() })[0]).toContain('account that is not in the backup')
    expect(errorsAfter((f) => { f.data.transactions.find((t) => t.splits)!.splits![0].amount += 1 })[0]).toContain('splits add up')
    expect(errorsAfter((f) => { delete f.data.transactions.find((t) => t.type === 'transfer')!.toAccountId })[0]).toContain('without a destination')
    const many = errorsAfter((f) => { f.data.categories = [] })
    expect(many).toHaveLength(21)
    expect(many[20]).toMatch(/and \d+ more/)
  })

  test('checks exposure profiles and tax treatment', () => {
    const withProfile = (change: (e: Record<string, any>) => void) => errorsAfter((f) => { change(f.data.holdings[0].exposure!) })
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 1.01 }] })[0]).toContain('a number from 0 to 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: -0.1 }] })[0]).toContain('a number from 0 to 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 0.7 }, { key: 'japan', weight: 0.31 }] })[0]).toContain('add up to no more than 1')
    expect(withProfile((e) => { e.companies = [{ key: 'A', weight: 0.7 }, { key: 'B', weight: 0.4 }] })[0]).toContain('add up to no more than 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 0.7 }, { key: 'japan', weight: 0.3002 }] })).toEqual([])
    expect(withProfile((e) => { e.weights.toString = [] })[0]).toContain('"weights"')
    expect(withProfile((e) => { e.sourceUrl = 'javascript:alert(1)' })[0]).toContain('a web address')
    expect(errorsAfter((f) => { (f.data.accounts[5] as { taxTreatment: string }).taxTreatment = 'none' })[0]).toContain('"taxTreatment"')
  })

  test('accepts backups made before exposure existed', () => {
    const old = {
      ...sample, holdings: sample.holdings.map(({ exposure: _, ...h }) => h), accounts: sample.accounts.map(({ taxTreatment: _, ...a }) => a),
    }
    const r = parseBackup(createBackup(old, 0))
    expect(r.ok && r.data).toStrictEqual(old)
  })

  test('a link to a deleted bill is only a warning', () => {
    const r = parseBackup(createBackup({ ...sample, recurring: sample.recurring.filter((x) => x.id !== 'r-rent') }, 0))
    expect(r.ok && r.warnings[0]).toContain('r-rent')
  })
})

test('CSV export guards formulas and writes one line per split', () => {
  for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', ' =1']) expect(csvText(s)).toBe(`"'${s}"`)
  expect(csvText('A-1 "x"')).toBe('"A-1 ""x"""')
  const t = sample.transactions.find((x) => x.splits)!
  const lines = transactionsToCsv(sample, [t]).trim().split('\r\n').slice(1)
  expect(lines).toHaveLength(3)
  expect(Math.round(lines.reduce((s, l) => s + Number(/",(-?[\d.]+),"/.exec(l)![1]) * 100, 0))).toBe(-t.amount)
})
