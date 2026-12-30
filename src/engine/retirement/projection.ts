import type { RetirementPlan } from '@/core/types'
import { retirementProblem, type RetirementAssumptions } from '@/core/retirement'
import { withEvents, type Plan, type retirementSnapshot } from './plan'
import { incomeDefaults, incomePlan } from './income'
import { householdTimeline } from './household'
import { riskDefaults } from './risk'
import { simulate, successRate } from './simulation'
import { taxDefaults, taxPlan } from './tax'

export type Snapshot = ReturnType<typeof retirementSnapshot>

function defaults(snapshot: Snapshot): RetirementAssumptions {
  return {
    age: 45, retire: 50, end: 100, essential: Math.max(0, snapshot.actual ?? 0), flex: 0, wages: 0, legacy: 0,
    mean: 6, volatility: 14, inflation: 2.5, policy: 0, rate: 4, floor: 80, ceiling: 120,
    target: 90, manual: 0, includeTax: 0, ...snapshot.buckets, ...incomeDefaults, ...riskDefaults, ...taxDefaults,
  }
}

export function newPlan(snapshot: Snapshot, year: number): RetirementPlan {
  return { id: '', name: 'My retirement', year, events: [], returns: [], assumptions: defaults(snapshot) }
}

export function resolvePlan(draft: Pick<RetirementPlan, 'assumptions'>, snapshot: Snapshot, year: number, usd: boolean): Plan {
  const p = { ...defaults(snapshot), ...draft.assumptions, year, assets: 0 }
  if (!p.manual) Object.assign(p, snapshot.buckets)
  if (!usd) p.includeTax = 0
  p.assets = p.taxable + p.free + p.deferred + p.unknown
  return p
}

type Schedule = Pick<RetirementPlan, 'events'>

export function problem(p: Plan, draft: Schedule) {
  const { assets: _assets, year: _year, ...assumptions } = p
  const issue = retirementProblem(assumptions)
  if (issue) return issue
  if (draft.events.some((e) => e.start > e.end)) return 'Check the start and end ages of each event.'
  if (!p.essential && !p.flex) return 'Enter annual living expenses to project retirement.'
  return null
}

function schedule(plan: Plan, draft: Schedule) {
  const household = householdTimeline(plan)
  const beforeTax = withEvents(incomePlan(plan, household), plan.age, draft.events)
  const tax = plan.includeTax ? taxPlan(plan, beforeTax, household) : null
  const flows = beforeTax.map((f, i) => ({ ...f, cost: f.cost + (tax?.rows[i]?.tax ?? 0) }))
  return { beforeTax, flows, tax }
}

export function earliestAge(plan: Plan, draft: Schedule) {
  for (let retire = plan.age; retire <= plan.end; retire++) {
    const candidate = { ...plan, retire }
    if (successRate(candidate, schedule(candidate, draft).flows, 300) >= plan.target) return retire
  }
  return null
}

export function project(plan: Plan, draft: Schedule, trials = 2000) {
  const { beforeTax, flows, tax } = schedule(plan, draft)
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

/** One result per open editor. Risk controls, labels and search targets do not affect market paths. */
export function createProjector() {
  let last: { plan: Plan; events: Schedule['events']; projection: Projection } | undefined
  return (plan: Plan, events: Schedule['events']) => {
    const previous = last
    if (previous && previous.plan === plan && previous.events === events) return previous.projection
    const same = previous && (Object.keys(plan) as (keyof Plan)[]).every((key) =>
      key === 'target' || key.startsWith('risk') || key === 'taxCompareMax' ||
      (!plan.includeTax && key.startsWith('tax') && key !== 'taxable') || plan[key] === previous.plan[key])
      && events.length === previous.events.length && events.every(({ start, end, amount }, i) => {
        const old = previous.events[i]
        return old.start === start && old.end === end && old.amount === amount
      })
    const projection = same ? { ...previous.projection, plan } : project(plan, { events })
    last = { plan, events, projection }
    return projection
  }
}
