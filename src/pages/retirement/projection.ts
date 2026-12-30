import type { RetirementPlan } from '@/core/types'
import { withEvents, type Plan, type retirementSnapshot } from '@/engine/fire'
import { incomeDefaults, incomePlan } from '@/engine/fire-income'
import { riskDefaults } from '@/engine/fire-risk'
import { policies, simulate } from '@/engine/fire-sim'
import { taxDefaults, taxPlan } from '@/engine/fire-tax'

export type Snapshot = ReturnType<typeof retirementSnapshot>

export function newPlan(snapshot: Snapshot, year: number): RetirementPlan {
  return {
    id: '', name: 'My retirement', year, events: [], returns: [],
    assumptions: {
      age: 45, retire: 50, end: 100, essential: Math.max(0, snapshot.actual ?? 0), flex: 0, wages: 0, legacy: 0,
      mean: 6, volatility: 14, inflation: 2.5, policy: 0, rate: 4, floor: 80, ceiling: 120,
      target: 90, manual: 0, includeTax: 0, ...snapshot.buckets, ...incomeDefaults, ...riskDefaults, ...taxDefaults,
    },
  }
}

export function resolvePlan(draft: RetirementPlan, snapshot: Snapshot, year: number, usd: boolean): Plan {
  const defaults = newPlan(snapshot, year).assumptions
  const settings = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, draft.assumptions[key] ?? fallback]))
  const p = { ...settings, year } as Plan
  if (!p.manual) Object.assign(p, snapshot.buckets)
  if (!usd) p.includeTax = 0
  p.assets = p.taxable + p.free + p.deferred + p.unknown
  return p
}

export function problem(p: Plan, draft: RetirementPlan) {
  if (![p.age, p.retire, p.end].every(Number.isInteger) || p.age < 18 || p.age > p.retire || p.retire > p.end || p.end > 120)
    return 'Set ages in order: current age (at least 18), retirement, then final age (up to 120).'
  if (draft.events.some((e) => e.start > e.end)) return 'Check the start and end ages of each event.'
  if (!policies[p.policy] || p.inflation < -5 || p.inflation > 25 || p.mean < -25 || p.mean > 30 || p.volatility < 0 || p.volatility > 60 ||
    [p.taxable, p.deferred, p.free, p.unknown, p.essential, p.flex, p.legacy, p.wages].some((v) => !Number.isSafeInteger(v) || v < 0))
    return 'Check balances, annual amounts, policy and market assumptions.'
  if (!p.essential && !p.flex) return 'Enter annual living expenses to project retirement.'
  return null
}

export function project(plan: Plan, draft: RetirementPlan, trials = 2000) {
  const beforeTax = withEvents(incomePlan(plan), plan.age, draft.events)
  const tax = plan.includeTax ? taxPlan(plan, beforeTax) : null
  const flows = beforeTax.map((f, i) => ({ ...f, cost: f.cost + (tax?.rows[i]?.tax ?? 0) }))
  const result = simulate(plan, flows, trials)
  const gap = tax?.rows.find((r) => r.gap > 0)
  let liquid = plan.taxable
  const bridge = flows.findIndex((flow, i) => {
    if (plan.age + i >= 60) return false
    liquid += flow.income - flow.cost - result.rows[i].spend
    return liquid < 0
  })
  return { plan, beforeTax, flows, result, gap, tax, bridge: bridge < 0 ? null : plan.age + bridge }
}

export type Projection = ReturnType<typeof project>
