import { describe, expect, it } from 'vitest'
import type { ExposureProfile, Holding } from '@/core/types'
import { createSampleData } from '@/data'
import { exposure, type ExposureBreakdown } from '@/engine'
import { answer, breaches, breakdownCsv, DEFAULT_LIMITS, knownText, looksLikeFund, markets, ownership, readLimits, rowsOf, sectorOf, single, tally, TAIL, toDraft, toProfile, twins, withIndustries } from './logic'

const breakdown = (values: number[], unknown = 0, na = 0): ExposureBreakdown => {
  const base = values.reduce((s, v) => s + v, 0) + unknown + na
  const slice = (key: string, value: number, extra = {}) => ({ key, label: key, value, share: value / base, sources: [], ...extra })
  return {
    view: 'country', base, classified: (base - unknown) / base,
    slices: [...values.map((v, i) => slice(`k${i}`, v)), ...(na ? [slice('not-applicable', na)] : []), ...(unknown ? [slice('unknown', unknown, { unknown: true })] : [])],
  }
}
const sum = (rows: { value: number }[]) => rows.reduce((s, r) => s + r.value, 0)

describe('rowsOf', () => {
  it('groups a long tail but never the unknown or not-applicable parts', () => {
    const b = breakdown(Array.from({ length: 14 }, (_, i) => 100 - i), 500, 300)
    const rows = rowsOf(b, 'countries')
    expect(rows).toHaveLength(11)
    expect(rows.slice(-3).map((r) => r.kind)).toEqual(['tail', 'na', 'unknown'])
    const tail = rows.find((r) => r.key === TAIL)!
    expect(tail.children).toHaveLength(6)
    expect(sum(tail.children!)).toBe(tail.value)
    expect(sum(rows)).toBe(b.base)
  })
  it('does not make a group of one', () => {
    expect(rowsOf(breakdown(Array(9).fill(10)), 'countries').some((r) => r.key === TAIL)).toBe(false)
  })
})

it('does not round nearly complete up to complete', () => {
  expect(knownText(0.9985)).toBe('99.8%')
  expect(knownText(1)).toBe('100%')
  expect(knownText(0.004)).toBe('Under 1%')
})

describe('limits', () => {
  it('falls back to the defaults for damaged settings and keeps a limit that is off', () => {
    expect(readLimits(undefined)).toEqual(DEFAULT_LIMITS)
    expect(readLimits({ company: null, sector: 500, country: 60 })).toEqual({ ...DEFAULT_LIMITS, company: null, country: 60 })
  })
  it('ignores unknown and not-applicable value, however large', () => {
    const report = { breakdowns: { company: breakdown([11, 10], 60, 19), sector: breakdown([1]), country: breakdown([1]) } } as never
    expect(breaches(report, { company: 10, sector: null, country: null }).map((b) => b.key)).toEqual(['k0'])
  })
})

describe('classification', () => {
  it('counts what is known and refuses more than 100%', () => {
    expect(tally([{ key: 'a', text: '60' }, { key: 'b', text: '12.5' }])).toMatchObject({ known: 72.5, unknown: 27.5, over: false })
    expect(tally([{ key: 'a', text: '60' }, { key: 'b', text: '41' }])).toMatchObject({ over: true, unknown: 0 })
    expect(tally([{ key: 'a', text: '33.34' }, { key: 'b', text: '33.33' }, { key: 'c', text: '33.34' }]).over).toBe(false)
  })
  it('flags half-filled, invalid and repeated rows but not blank ones', () => {
    const t = tally([{ key: 'a', text: '' }, { key: '', text: '5' }, { key: 'b', text: 'x' }, { key: '', text: '' }, { key: 'c', text: '1' }, { key: 'C ', text: '1' }])
    expect(t.invalid).toEqual([0, 1, 2])
    expect(t.duplicate).toEqual([5])
  })
  it('round-trips a profile and never saves weights above 1', () => {
    const p: ExposureProfile = { source: 'user', weights: { sector: [{ key: 'energy', weight: 0.0712 }] }, companies: [{ key: 'Apple', weight: 0.058 }], expenseRatio: 0.000945, asOf: '2026-09-30' }
    expect(toProfile(toDraft(p))).toEqual(p)
    const w = toProfile({ weights: { style: [{ key: 'value', text: '50.02' }, { key: 'growth', text: '50.02' }] }, expense: '' })!.weights.style!
    expect(w.reduce((s, x) => s + x.weight, 0)).toBeLessThanOrEqual(1 + 1e-12)
    expect(toProfile({ weights: { style: [] }, expense: '' })).toBeNull()
  })
  it('reads a single choice only when it covers everything', () => {
    expect(single([{ key: 'US', text: '100' }])).toEqual({ key: 'US' })
    expect(single([{ key: 'US', text: '60' }])).toBe('mixed')
    expect(single([])).toBeNull()
  })
  it('finds the same security elsewhere and guesses what a holding is', () => {
    const h = (id: string, symbol: string, name = 'Acme', assetClass: Holding['assetClass'] = 'us-stock') => ({ id, symbol, name, assetClass, accountId: id, color: '', prices: [] })
    expect(twins(h('1', 'vti'), [h('1', 'vti'), h('2', 'VTI '), h('3', ''), h('4', 'X')]).map((x) => x.id)).toEqual(['2'])
    expect(twins(h('1', ''), [h('2', '')])).toEqual([])
    expect(looksLikeFund(h('1', 'A'), false)).toBe(false)
    expect(looksLikeFund(h('1', 'A', 'World Index'), false)).toBe(true)
    expect(looksLikeFund(h('1', 'A', 'Acme', 'bond'), false)).toBe(true)
  })
})

describe('with sample data', () => {
  const data = createSampleData('2026-12-27')
  const report = exposure(data, '2026-12-27', { scope: 'investments' })
  it('splits a company into direct shares and funds', () => {
    const s = report.breakdowns.company.slices.find((x) => x.label === 'Novatech Systems')!
    const o = ownership(s.sources, data)
    expect(o).toMatchObject({ fundCount: 2 })
    expect(o.direct).toBeGreaterThan(0)
    expect(o.direct + o.funds).toBe(s.value)
    expect(answer('company', report, data)).toContain('held directly and')
  })
  it('splits known regions into US, developed and emerging without losing any', () => {
    const b = report.breakdowns.region
    const na = b.slices.find((s) => s.key === 'not-applicable')?.value ?? 0
    const m = markets(b)
    expect(m.developed).toBeGreaterThan(0)
    expect(m.emerging).toBeGreaterThan(0)
    expect(Object.values(m).reduce((s, v) => s + v, 0) + na / b.base).toBeCloseTo(b.classified, 9)
  })
  it('puts industries inside their sector and accounts for the rest', () => {
    const tech = withIndustries(rowsOf(report.breakdowns.sector, 'sectors'), report.breakdowns.industry, sectorOf).find((r) => r.key === 'information-technology')!
    expect(tech.children![0].key).toBe('semiconductors')
    expect(sum(tech.children!)).toBe(tech.value)
  })
  it('exports every row, including those grouped on screen', () => {
    const b = report.breakdowns.country
    const lines = breakdownCsv(b, 'Country', report.total).trim().split('\r\n')
    expect(lines).toHaveLength(b.slices.length + 2)
    expect(lines.at(-1)).toContain((b.base / 100).toFixed(2))
  })
})
