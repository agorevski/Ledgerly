import { expect, test } from 'vitest'
import type { Plan, YearFlow } from './plan'
import { incomeDefaults, incomePlan } from './income'
import { riskDefaults } from './risk'
import { compareTax, taxDefaults, taxPlan } from './tax'

const base: Plan = {
  ...incomeDefaults, ...riskDefaults, target: 90, manual: 0, includeTax: 0,
  ...taxDefaults, age: 60, year: 2026, retire: 60, end: 60, wages: 0,
  taxable: 0, deferred: 0, free: 0, unknown: 0, assets: 0,
  essential: 0, flex: 0, legacy: 0, mean: 0, volatility: 0, inflation: 0,
  policy: 0, rate: 0, floor: 0, ceiling: 0,
}
const empty = { income: 0, cost: 0 }

test('comparison deduplicates targets, preserves the draft and ranks funded end wealth rather than tax paid', () => {
  const plan = { ...base, end: 62, taxable: 10000000, deferred: 30000000, assets: 40000000,
    taxCompareMax: 6000000, taxConvert: 3000000, taxOrder: 2 }
  const choices = compareTax(plan, Array(3).fill(empty))
  expect(choices).toHaveLength(9)
  expect(choices.filter(c => c.current).map(c => c.patch)).toEqual([{ taxOrder: 2, taxConvert: 3000000 }])
  const off = choices.find(c => c.patch.taxConvert === 0)!
  expect(choices[0].total).toBeGreaterThan(off.total)
  expect(choices[0].net).toBeGreaterThan(off.net!)
  expect(choices.map(c => c.net)).toEqual(choices.map(c => c.net!).sort((a, b) => b - a))
})

test('unfunded options rank last even if locked assets would leave more wealth', () => {
  const plan = { ...base, age: 50, retire: 50, end: 55, deferred: 20000000, assets: 20000000,
    taxCompareMax: 1000000, taxConvert: 2000000 }
  const flows = [...Array(5).fill(empty), { income: 0, cost: 900000 }]
  const choices = compareTax(plan, flows)
  expect(choices).toHaveLength(12)
  expect(choices[0]).toMatchObject({ funded: true, patch: { taxConvert: 1000000 } })
  expect(choices.at(-1)).toMatchObject({ funded: false, miss: { age: 55 } })
  expect(taxPlan({ ...plan, ...choices[0].patch }, flows).net).toBe(choices[0].net)
})

function project(patch: Partial<Plan>, flows: YearFlow[] = [empty]) {
  const p = { ...base, ...patch }
  return taxPlan({ ...p, assets: p.taxable + p.deferred + p.free + p.unknown }, flows).rows
}

test('draw order changes ordinary income, grossing up federal and state costs without taxing principal', () => {
  const p = { essential: 4000000, taxable: 6000000, deferred: 6000000, taxState: 5 }
  expect(project(p)[0]).toMatchObject({ sale: p.essential, tax: 0 })
  const row = project({ ...p, taxOrder: 1 })[0]
  expect(row.distribution).toBe(p.essential + row.tax)
  expect(row.us).toBe(124000 + Math.round((row.distribution - 2850000) * .12))
  expect(row.state).toBe(Math.round(row.distribution * .05))
})

test('Roth basis and five-year ladder unlock separately; unknown balances are not assigned access', () => {
  const p = { age: 48, retire: 48, end: 53, deferred: 6000000, free: 700000, unknown: 500000,
    taxConvert: 1000000, taxBasis: 200000, taxOrder: 2 }
  const rows = project(p, [empty, empty, empty, empty, { ...empty, cost: 400000 }, { ...empty, cost: 1100000 }])
  expect(rows[4]).toMatchObject({ roth: 200000, gap: 200000, shortfall: 0 })
  expect(rows[5]).toMatchObject({ matured: 1000000, roth: 1000000, gap: 100000 })
})

test('Rule of 55 only unlocks the qualifying plan and fixed SEPP continues past age 60', () => {
  const p = { age: 58, retire: 58, end: 63, deferred: 6000000, taxRule55: 400000, taxSepp: 100000, essential: 700000 }
  const rows = project(p, Array(6).fill(empty))
  expect(rows[0]).toMatchObject({ distribution: 500000, gap: 200000 })
  expect(rows[1].gap).toBe(600000)
  expect(rows.map(r => r.sepp)).toEqual([100000, 100000, 100000, 100000, 100000, 0])
  expect(project({ ...p, age: 54, retire: 54 })[0].gap).toBe(600000)
})

test('RMD uses prior closing value, is not converted, and reinvests the surplus', () => {
  const rows = project({ age: 74, year: 2034, end: 75, deferred: 24600000 }, [empty, empty])
  expect(rows[0].rmd).toBe(0)
  expect(rows[1]).toMatchObject({ rmd: 1000000, distribution: 1000000, remaining: 1000000, pretax: 23600000 })
})

test('harvest resets basis and losses carry beyond the annual deduction', () => {
  const rows = project({ taxable: 2000000, taxGain: -30, taxHarvest: 1000000, end: 61 },
    Array(2).fill({ income: 4000000, benefits: 4000000, cost: 0 }))
  expect(rows[0]).toMatchObject({ harvest: -600000, carry: 300000 })
  expect(rows[1]).toMatchObject({ harvest: 0, carry: 0 })
  expect(rows[0].us).toBe(rows[1].us)
})

test('ACA cutoff does not force an unnecessary subsidy loss but gross-ups fund an unavoidable one', () => {
  const p = { deferred: 3000000, taxAcaLimit: 1000000, incBridge: 700000, incSubsidy: 500000 }
  expect(project({ ...p, essential: 1000000 })[0]).toMatchObject({ distribution: 1000000, aca: 0 })
  expect(project({ ...p, essential: 1000001 })[0]).toMatchObject({ distribution: 1500001, aca: 500000 })
})

test('IRMAA uses income from two years earlier, net wage taxes are not charged again', () => {
  const rows = project({ age: 63, retire: 64, end: 65, wages: 4000000, taxWageRate: 100, taxIrmaa: 1 },
    [{ income: 4000000, cost: 0 }, empty, empty])
  expect(rows[0]).toMatchObject({ tax: 0, magi: 16000000 })
  expect(rows[2].irmaa).toBe(24040 * 12)
  expect(project({ age: 65, taxIrmaa: 1 })[0].irmaa).toBeNull()
})

test('the survivor alone earns wages and needs coverage, but joint filing lasts through the death year', () => {
  const plan = { ...base, age: 64, retire: 67, end: 67, wages: 500000,
    incCouple: 1, incPartnerAge: 62, incPartnerWages: 1000000, incDeath: 65,
    incPension: 2000000, incSurvivor: 100, incBridge: 200, incSubsidy: 100, incMedicare: 50,
    incMedicalRate: 10, taxJoint: 1, taxAcaLimit: 1, taxIrmaa: 1 }
  const flows = incomePlan(plan)
  expect(flows.map(y => [y.income, y.medical])).toEqual([
    [1500000, 200], [3000000, 110], [3000000, 121], [2000000, 67],
  ])
  const { rows } = taxPlan(plan, flows)
  expect(rows.map(r => [r.magi, r.aca])).toEqual([
    [1500000, 200], [3000000, 110], [3000000, 121], [2000000, 0],
  ])
  expect(rows[1]).toMatchObject({ us: 0, irmaa: 0 })
  expect(rows[2].us).toBeGreaterThan(0)

  const survivor = { ...plan, incPartnerDies: 1 }
  const choices = compareTax(survivor, incomePlan(survivor))
  for (const choice of choices) {
    expect(choice.rows[1]).toMatchObject({ magi: 2500000, aca: 0, irmaa: null })
  }
})
