import { expect, test } from 'vitest'
import type { ExposureDimension } from '@/core/types'
import { exposure } from '@/engine/exposure'
import { builtInReferences, EXPOSURE_KEYS, findReference } from './exposure'
import { createSampleData } from './sample'

const DAY = '2026-12-27'
const sample = createSampleData(DAY)
const used = (weights: Partial<Record<ExposureDimension, { key: string; weight: number }[]>>) =>
  Object.entries(weights).flatMap(([d, rows]) => rows.map((r) => [d as ExposureDimension, r.key] as const))

test('every country but Argentina and Vietnam counts in a known region', () => {
  const regions = new Set(EXPOSURE_KEYS.region.map((k) => k.key))
  expect(EXPOSURE_KEYS.country.filter((k) => !k.region).map((k) => k.key)).toEqual(['AR', 'VN'])
  for (const k of EXPOSURE_KEYS.country) if (k.region) expect(regions.has(k.region), k.key).toBe(true)
  expect(new Set(EXPOSURE_KEYS.country.map((k) => k.region).filter(Boolean))).toEqual(new Set([...regions].filter((r) => !r.endsWith('-other'))))
})

test('every profile uses listed keys and adds up to no more than 1', () => {
  for (const p of [...Object.values(builtInReferences()), ...sample.holdings.map((h) => h.exposure!)]) {
    for (const [d, key] of used(p.weights)) expect(EXPOSURE_KEYS[d].some((k) => k.key === key), `${d} ${key}`).toBe(true)
    for (const rows of [...Object.values(p.weights), p.companies ?? []]) {
      expect(rows.reduce((s, r) => s + r.weight, 0)).toBeLessThan(1.001)
      expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
    }
  }
})

test('reference profiles are dated and sourced, and callers get their own copy', () => {
  expect(Object.keys(builtInReferences())).toContain('VTI')
  for (const p of Object.values(builtInReferences())) expect(p).toMatchObject({ source: 'reference', asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), sourceUrl: expect.stringMatching(/^https:/) })
  const vti = findReference(' vti ')!
  vti.companies!.length = 0
  expect(findReference('VTI')!.companies).not.toHaveLength(0)
  expect(findReference('constructor')).toBeUndefined()
})

test('sample data answers every exposure question', () => {
  const r = exposure(sample, DAY, { scope: 'investments' })
  const slices = (view: keyof typeof r.breakdowns) => r.breakdowns[view].slices.filter((s) => !s.unknown && s.key !== 'not-applicable')

  const novatech = slices('company')[0]
  expect(novatech.label).toBe('Novatech Systems')
  expect(novatech.sources.map((s) => s.id).sort()).toEqual(['h-nvtc', 'h-tr55', 'h-ustm'])

  const funds = r.overlaps.find((o) => o.a !== 'h-nvtc' && o.b !== 'h-nvtc')!
  expect([funds.a, funds.b].sort()).toEqual(['h-tr55', 'h-ustm'])
  expect(funds.share).toBeCloseTo(0.034 + 0.03 + 0.026 + 0.018)

  const markets = new Set(slices('region').map((s) => EXPOSURE_KEYS.region.find((k) => k.key === s.key)!.market))
  expect(markets).toEqual(new Set(['us', 'developed', 'emerging']))
  expect(slices('industry').map((s) => s.key)).toContain('semiconductors')
  for (const view of ['country', 'sector', 'currency', 'marketCap', 'style', 'creditQuality', 'maturity'] as const) expect(slices(view).length, view).toBeGreaterThan(2)
  expect(slices('taxTreatment').map((s) => s.key).sort()).toEqual(['tax-deferred', 'tax-free', 'taxable'])
  expect(slices('account').map((s) => s.key).sort()).toEqual(['brokerage', 'plan', 'roth'])
  expect(slices('institution').map((s) => s.label)).toEqual(['Meridian Invest'])
  expect(exposure(sample, DAY, { scope: 'net-worth' }).breakdowns.institution.slices.length).toBeGreaterThan(2)
  expect(r.costs).toMatchObject({ covered: 1, annual: expect.any(Number) })
  expect(r.costs.annual).toBeGreaterThan(1000)
  expect(r.unclassified.map((u) => u.holdingId)).toEqual(['h-reix'])
})
