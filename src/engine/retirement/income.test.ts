import { expect, test } from 'vitest'
import type { Plan } from './plan'
import { claimingOptions, incomeCoverage, incomeDefaults, incomePlan, pensionComparison } from './income'
import { riskDefaults } from './risk'
import { taxDefaults } from './tax'

const base: Plan = {
  ...riskDefaults, ...taxDefaults, target: 90, manual: 0, includeTax: 0,
  ...incomeDefaults, age: 64, retire: 65, end: 66, year: 2026, wages: 10000,
  assets: 0, taxable: 0, deferred: 0, free: 0, unknown: 0,
  essential: 0, flex: 0, legacy: 0, mean: 0, volatility: 0, inflation: 0,
  policy: 0, rate: 0, floor: 0, ceiling: 0,
}

test('wages end independently, each person crosses to Medicare at 65 and care ends on schedule', () => {
  const years = incomePlan({
    ...base, incCouple: 1, incPartnerAge: 63, incPartnerWages: 5000, incBridge: 200, incSubsidy: 50,
    incMedicare: 100, incCare: 500, incCareStart: 65, incCareYears: 1, incMedicalRate: 10,
  })
  expect(years.map(y => [y.income, y.cost])).toEqual([[15000, 300], [5000, 825], [0, 242]])
})

test('claiming compares only future choices, with partner claims already filed held fixed', () => {
  const plan = { ...base, age: 62, end: 70, incSocial: 10000, incCouple: 1, incPartnerAge: 67,
    incPartnerSocial: 1000, incPartnerClaim: 62 }
  const options = claimingOptions(plan)
  expect(options).toHaveLength(9)
  expect(options[0]).toEqual({ incClaim: 62, incPartnerClaim: 62, total: 9 * 7700 })
  expect(options.find(o => o.incClaim === 70)?.total).toBe(12400 + 9 * 700)
})

test('a survivor keeps the larger Social Security amount and a share of the pension; insurance is not taxable', () => {
  const p = { ...base, age: 70, end: 72, incPartnerAge: 68, incCouple: 1, incDeath: 71,
    incSocial: 1000, incPartnerSocial: 800, incPension: 200, incInsurance: 3000, incPremium: 50, essential: 3000 }
  const { rows, uninsured } = incomeCoverage(p)
  expect(rows.map(y => [y.income, y.cost, y.benefits])).toEqual([[2000, 50, 2000], [4100, 0, 1100], [1100, 0, 1100]])
  expect(uninsured).toBe(800)
  expect(incomePlan({ ...p, incPartnerDies: 1, incTerm: 70 })[1].income).toBe(1200)
})

test('pension COLA lags inflation and the taxable lump replaces rather than adds to the annuity', () => {
  const p = { ...base, inflation: 10, incPension: 1100, incLump: 2100 }
  expect(pensionComparison(p)).toEqual({ total: 2100, breakEven: 66 })
  expect(incomePlan({ ...p, incTakeLump: 1 }).map(y => y.ordinary)).toEqual([0, 2100, 0])
})

test('the bridge flags an early shortfall even when retirement and unclassified assets are ample', () => {
  const { rows } = incomeCoverage({ ...base, age: 58, retire: 58, end: 60, essential: 100,
    taxable: 125, deferred: 500, unknown: 500, assets: 1125 })
  expect(rows.map(y => [y.liquid, y.draw, y.short])).toEqual([[100, 0, 0], [25, 0, 75], [0, 100, 0]])
})
