import { expect, test } from 'vitest'
import { defaultSettings } from './ledger'
import { retirementProblem } from './retirement'
import { rowProblems } from './schema'

test('partial plans only compare supplied ages and allocations', () => {
  expect(retirementProblem({ age: 65, end: 65, riskStocks: 100, incDeath: 0, incCouple: 1 })).toBeNull()
  expect(retirementProblem({ age: 65, end: 64 })).toBeTruthy()
  expect(retirementProblem({ age: 65, retire: 63 })).toBeTruthy()
  expect(retirementProblem({ incCouple: 1, age: 65, incDeath: 60 })).toBeTruthy()
  expect(retirementProblem({ riskStocks: 65.5, riskBonds: 35 })).toBeTruthy()
})

test('validates option indices, integer years, percentages and cents across domains', () => {
  expect(retirementProblem({ policy: 4, taxOrder: 2, taxGain: -10.3, riskRealYield: -1.5, incClaim: 70 })).toBeNull()
  for (const assumptions of [
    { policy: 5 }, { taxOrder: 1.5 }, { incCouple: 2 }, { incClaim: 61 }, { riskYears: 0 },
    { incCareYears: 3.1 }, { floor: 105 }, { target: 0 }, { mean: NaN }, { inflation: Infinity },
    { incPension: 0.1 }, { taxConvert: -1 }, { free: Number.MAX_SAFE_INTEGER + 1 },
  ]) expect(retirementProblem(assumptions)).toBeTruthy()
})

test('settings accept old flat assumptions but reject malformed keys, amounts and reversed events', () => {
  const check = (assumptions: unknown, events: unknown[] = []) => rowProblems('settings', {
    ...defaultSettings(), retirementPlans: [{ id: 'p', name: 'Plan', year: 2026, assumptions, events, returns: [] }],
  })
  expect(check({ age: 40 })).toEqual([])
  expect(check({ incCalim: 62 })).not.toEqual([])
  expect(check({ taxBasis: '123' })).not.toEqual([])
  expect(check({}, [{ name: 'Gift', start: 65, end: 64, amount: -100 }])).not.toEqual([])
})
