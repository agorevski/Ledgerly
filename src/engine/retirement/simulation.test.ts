import { expect, it } from 'vitest'
import type { Plan } from './plan'
import { incomeDefaults } from './income'
import { riskDefaults } from './risk'
import { policies, simulate, successRate } from './simulation'
import { taxDefaults } from './tax'

const plan: Plan = {
  ...incomeDefaults, ...riskDefaults, ...taxDefaults, target: 90, manual: 0, includeTax: 0,
  age: 60, retire: 60, end: 62, year: 2026, assets: 30000, taxable: 30000, free: 0, deferred: 0, unknown: 0,
  essential: 6000, flex: 4000, legacy: 0, wages: 0, mean: 0, inflation: 0, volatility: 0,
  policy: 0, rate: 4, floor: 80, ceiling: 120,
}
const flows = Array.from({ length: 3 }, () => ({ income: 0, cost: 0 }))

it('screens the same paths and ending wealth goal as the detailed projection', () => {
  for (const policy of policies.keys()) {
    const input = { ...plan, policy, volatility: 24, legacy: 1500 }
    expect(successRate(input, flows, 300)).toBe(simulate(input, flows, 300).success)
  }
})

it('replays from the current age with withdrawals before returns, without extending short histories', () => {
  const earlyLoss = simulate(plan, flows, 2000, [-50, 100, 0])
  const lateLoss = simulate(plan, flows, 2000, [100, -50, 0])
  expect(earlyLoss).toMatchObject({ success: 0, failureAge: 62, shortfall: 10000 })
  expect(lateLoss).toMatchObject({ success: 100, failureAge: null, shortfall: 0 })
  expect(lateLoss.rows.at(-1)?.median).toBe(5000)
  expect(() => simulate(plan, flows, 1, [4])).toThrow(RangeError)
})

it('tracks missed spending even after recovery, and distinguishes legacy-only failure', () => {
  const result = simulate({ ...plan, assets: 10000, mean: 5, inflation: 5 }, [flows[0], flows[1], { income: 17000, cost: 5000 }])
  expect(result).toMatchObject({ failureAge: 61, shortfall: 10000, spendingFailure: 100, legacyFailure: 0 })
  expect(result.rows.at(-1)?.median).toBe(2000)
  expect(simulate({ ...plan, legacy: 500 }, flows)).toMatchObject({ success: 0, failureAge: 62, shortfall: 500, spendingFailure: 0, legacyFailure: 100 })
})

it('switches to variable withdrawals at retirement, offsets costs and protects essentials', () => {
  const result = simulate({ ...plan, retire: 61, policy: 1, rate: 50 }, [flows[0], { income: 1000, cost: 500 }, flows[2]])
  expect(result.rows.map((r) => r.spend)).toEqual([10000, 10500, 6000])
  expect(simulate({ ...plan, policy: 2, assets: 36000 }, flows).rows.map((r) => r.spend)).toEqual([12000, 12000, 12000])
  expect(simulate({ ...plan, policy: 3 }, flows).rows.map((r) => r.spend)).toEqual([9000, 8100, 7290])
  expect(simulate({ ...plan, policy: 3, assets: 500000 }, flows).rows[0].spend).toBe(11000)
  expect(simulate({ ...plan, policy: 4, rate: 50 }, flows).rows.map((r) => r.spend)).toEqual([12000, 9000, 8000])
})

it('reuses the same paths and reports dispersion, failure rates and finite capped wealth', () => {
  const market = { ...plan, volatility: 25 }
  const result = simulate(market, flows)
  expect(result).toEqual(simulate(market, flows))
  expect(result.success).toBeGreaterThan(0)
  expect(result.success).toBeLessThan(100)
  const first = result.rows[0]
  expect(first.low).toBeLessThan(first.median)
  expect(first.high).toBeGreaterThan(first.median)
  const extreme = simulate({ ...plan, assets: 1e13 }, flows, 1, [1000, 1000, 1000])
  expect(extreme.capped).toBe(true)
  expect(Number.isSafeInteger(extreme.rows.at(-1)?.high)).toBe(true)
})
