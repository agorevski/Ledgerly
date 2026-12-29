import { describe, expect, test } from 'vitest'
import type { ExposureProfile, Holding, LedgerData } from '@/core/types'
import { exposure, type ExposureView } from './exposure'
import { account, ledger } from './fixtures'
import { netWorth } from './ledger'

const DAY = '2026-06-01'
const holding = (id: string, value: number, extra: Partial<Holding> = {}, profile?: Partial<ExposureProfile>): [Holding, number] => [{
  id, accountId: 'inv', symbol: id.toUpperCase(), name: id, assetClass: 'us-stock', color: '', prices: [{ date: '2026-01-01', price: 1 }],
  ...(profile ? { exposure: { weights: {}, source: 'user', ...profile } } : {}), ...extra,
}, value]

/** Each holding is bought at one cent a share, so shares equal cents of value. `cash` is what stays uninvested. */
const world = (rows: [Holding, number][], cash = 0, extra: Partial<LedgerData> = {}): LedgerData => ledger({
  accounts: [account({ id: 'inv', kind: 'investment', openingBalance: cash + rows.reduce((s, [, v]) => s + v, 0), taxTreatment: 'taxable', institution: 'Broker' })],
  holdings: rows.map(([h]) => h),
  activities: rows.filter(([, v]) => v).map(([h, v]) => ({ id: `t-${h.id}`, accountId: 'inv', holdingId: h.id, date: '2026-01-02', kind: 'buy', quantity: String(v), price: '0.01', fee: 0, cash: -v, createdAt: 0 })),
  ...extra,
})
const run = (d: LedgerData, scope: 'investments' | 'net-worth' = 'investments', accountIds?: string[]) => exposure(d, DAY, { scope, accountIds })
const table = (r: ReturnType<typeof run>, view: ExposureView) => Object.fromEntries(r.breakdowns[view].slices.map((s) => [s.key, s.value]))

test('adds a company held directly to the same company inside a fund', () => {
  const r = run(world([
    holding('fund', 60_000, {}, { companies: [{ key: 'Apple', weight: 0.1 }, { key: 'Banco', weight: 0.05 }] }),
    holding('share', 20_000, {}, { companies: [{ key: ' apple ', weight: 1 }] }),
    holding('other', 20_000, {}, { companies: [{ key: 'Apple', weight: 0.04 }, { key: 'Banco', weight: 0.2 }] }),
  ]))
  const [apple, banco, rest] = r.breakdowns.company.slices
  expect(apple).toEqual({
    key: 'apple', label: 'Apple', value: 26_800, share: 0.268,
    sources: [{ id: 'share', label: 'SHARE', value: 20_000 }, { id: 'fund', label: 'FUND', value: 6_000 }, { id: 'other', label: 'OTHER', value: 800 }],
  })
  expect(banco.value).toBe(7_000)
  expect(rest).toMatchObject({ value: 66_200, unknown: true })
  expect(r.breakdowns.company.classified).toBeCloseTo(0.338)
  // Fund and other share min(10%, 4%) Apple + min(5%, 20%) Banco.
  expect(r.overlaps.find((o) => o.a === 'fund' && o.b === 'other')).toEqual({ a: 'fund', b: 'other', share: 0.09, companies: ['Banco', 'Apple'] })
  expect(r.overlaps.map((o) => o.share)).toEqual([0.1, 0.09, 0.04])
})

test('partial weights leave an unknown remainder, listed last', () => {
  const r = run(world([holding('f', 1_000, {}, { weights: { sector: [{ key: 'energy', weight: 0.2 }, { key: 'energy', weight: 0.1 }] } })]))
  expect(r.breakdowns.sector.slices.map((s) => [s.key, s.value, s.unknown])).toEqual([['energy', 300, undefined], ['unknown', 700, true]])
  expect(r.breakdowns.sector.classified).toBeCloseTo(0.3)
  expect(r.unclassified[0].missing).toEqual(['region', 'country', 'industry', 'currency', 'marketCap', 'style'])
})

test('rounds to whole cents that add up exactly', () => {
  const third = { weights: { region: ['us', 'japan', 'uk'].map((key) => ({ key, weight: 1 / 3 })) } }
  expect(table(run(world([holding('f', 100, {}, third)])), 'region')).toEqual({ us: 34, japan: 33, uk: 33 })
  const tenths = { weights: { region: ['us', 'japan', 'uk', 'canada', 'custom', 'a', 'b', 'c', 'd', 'e'].map((key) => ({ key, weight: 0.1 })) } }
  const r = run(world([holding('f', 1_237, {}, tenths), holding('g', 998, {}, third)], 13))
  for (const b of Object.values(r.breakdowns)) expect(b.slices.reduce((s, x) => s + x.value, 0), b.view).toBe(b.base)
  expect(r.breakdowns.region.slices.some((s) => s.unknown)).toBe(false)
})

test('published weights a little over 1 are scaled back', () => {
  expect(table(run(world([holding('f', 10_002, {}, { weights: { style: [{ key: 'value', weight: 0.5001 }, { key: 'growth', weight: 0.5001 }] } })])), 'style'))
    .toEqual({ value: 5_001, growth: 5_001 })
})

test('credit quality and maturity cover bonds only', () => {
  const r = run(world([
    holding('stock', 5_000),
    holding('bond', 2_000, { assetClass: 'bond' }, { weights: { creditQuality: [{ key: 'aaa', weight: 0.75 }] } }),
    holding('mixed', 1_000, {}, { weights: { creditQuality: [{ key: 'aaa', weight: 0.2 }] } }),
  ], 500))
  expect(r.breakdowns.creditQuality.base).toBe(2_200)
  expect(table(r, 'creditQuality')).toEqual({ aaa: 1_700, unknown: 500 })
  expect(r.breakdowns.creditQuality.slices[0].share).toBeCloseTo(1_700 / 8_500)
  expect(r.breakdowns.maturity).toMatchObject({ base: 2_000, classified: 0 })
  expect(r.unclassified.find((u) => u.holdingId === 'bond')!.missing).toEqual(['region', 'country', 'currency', 'maturity'])
  expect(table(r, 'sector')).toEqual({ 'not-applicable': 2_500, unknown: 6_000 })
})

describe('scope', () => {
  const base = world([holding('f', 1_000, {}, { weights: { sector: [{ key: 'energy', weight: 1 }], currency: [{ key: 'EUR', weight: 1 }] } })], 200)
  const d: LedgerData = {
    ...base,
    accounts: [
      ...base.accounts,
      account({ id: 'bank', kind: 'checking', openingBalance: 300, institution: 'Bank' }),
      account({ id: 'car', kind: 'asset', openingBalance: 900, valuations: [{ date: '2026-02-01', value: 500 }] }),
      account({ id: 'card', kind: 'credit', openingBalance: -150 }),
      account({ id: 'margin', kind: 'investment', openingBalance: -50 }),
    ],
  }

  test('investments include their cash and exclude everything else', () => {
    const r = run(d)
    expect([r.total, r.debts]).toEqual([1_200, 50])
    expect(table(r, 'currency')).toEqual({ EUR: 1_000, USD: 200 })
    expect(table(r, 'assetClass')).toEqual({ 'us-stock': 1_000, cash: 200 })
  })

  test('net worth adds bank cash and assets, labelled where a dimension does not apply', () => {
    const r = run(d, 'net-worth')
    expect([r.total, r.debts]).toEqual([2_000, 200])
    expect(r.total - r.debts).toBe(netWorth(d, DAY).net)
    expect(table(r, 'assetClass')).toEqual({ 'us-stock': 1_000, cash: 500, 'other-assets': 500 })
    expect(r.breakdowns.sector.slices[1]).toMatchObject({ key: 'not-applicable', label: 'Not applicable', value: 1_000 })
    expect(r.breakdowns.sector.classified).toBe(1)
    expect(table(r, 'currency')).toEqual({ EUR: 1_000, USD: 1_000 })
    expect(table(r, 'taxTreatment')).toEqual({ taxable: 1_200, 'not-applicable': 800 })
    expect(table(r, 'institution')).toEqual({ Broker: 1_200, Bank: 300, 'not-applicable': 500 })
  })

  test('can be limited to chosen accounts', () => {
    expect(run(d, 'net-worth', ['bank']).total).toBe(300)
    expect(run(d, 'investments', ['bank']).total).toBe(0)
  })
})

test('fund costs are weighted over the funds whose cost is known', () => {
  const r = run(world([
    holding('a', 300_000, {}, { expenseRatio: 0.001 }), holding('b', 100_000, {}, { expenseRatio: 0.005 }), holding('c', 100_000),
    holding('share', 500_000, {}, { companies: [{ key: 'Apple', weight: 1 }] }),
  ], 9_000))
  expect(r.costs).toEqual({ annual: 800, ratio: 0.002, covered: 0.8 })
})

test('empty data and a holding without shares give an empty report', () => {
  for (const d of [ledger({ accounts: [] }), world([holding('none', 0, {}, { companies: [{ key: 'Apple', weight: 1 }], expenseRatio: 0.01 })])]) {
    const r = run(d, 'net-worth')
    expect(r).toMatchObject({ total: 0, debts: 0, overlaps: [], unclassified: [], costs: { annual: 0, ratio: null, covered: 0 } })
    for (const b of Object.values(r.breakdowns)) expect(b).toMatchObject({ slices: [], base: 0, classified: 0 })
  }
})
