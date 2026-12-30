import { stocks, treasuries, startYear } from '@/data/retirement-returns'
import type { Plan, YearFlow } from './plan'

export const policies = ['Fixed real', 'Percentage of portfolio', 'Variable percentage (VPW)', 'Guardrails', 'Floor and ceiling']

export function replay(plan: Plan, flows: YearFlow[], custom: number[]) {
  const horizon = plan.end - plan.age + 1
  const count = (custom.length || stocks.length) - horizon + 1
  const strategies = [
    { label: '60% stocks', weight: () => .6 },
    { label: 'Bond tent', weight: (age: number) => .4 + .02 * Math.min(10, Math.abs(age - plan.retire)) },
    { label: 'Rising equity', weight: (age: number) => .4 + .02 * Math.min(20, Math.max(0, age - plan.retire)) },
  ]
  return Array.from({ length: count }, (_, i) => {
    const paths = custom.length ? [{ label: 'Your returns', returns: custom.slice(i, i + horizon) }]
      : strategies.map(({ label, weight }) => ({
        label,
        returns: Array.from({ length: horizon }, (_, j) => {
          const w = weight(plan.age + j)
          const real = (w * stocks[i + j] + (1 - w) * treasuries[i + j]) / 10000
          // The simulator deflates nominal inputs; preserve observed real purchasing power.
          return (1 + real) * (100 + plan.inflation) - 100
        }),
      }))
    return { start: (custom.length ? 1 : startYear) + i, paths: paths.map(({ label, returns }) => {
      const result = simulate(plan, flows, 1, returns)
      return { label, end: result.rows.at(-1)!.median, failure: result.failureAge, gap: result.shortfall }
    }) }
  })
}

// Restart at the same seed so changing a plan never changes its market paths.
function normalDraw() {
  let seed = 42173
  function uniform() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed + 0.5) / 4294967296
  }
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
}

function percentile(sorted: ArrayLike<number>, fraction = 0.5) {
  const position = (sorted.length - 1) * fraction
  const index = Math.floor(position)
  return Math.round(sorted[index] + (sorted[Math.ceil(position)] - sorted[index]) * (position - index))
}

const ascending = (a: number, b: number) => a - b

export function spendingBounds(p: Plan) {
  const base = p.essential + p.flex
  const lower = Math.max(p.essential, Math.round(base * p.floor / 100))
  return { lower, upper: Math.max(lower, Math.round(base * p.ceiling / 100)) }
}

function nextTarget(p: Plan, previous: number, assets: number, netIncome: number, vpw: number) {
  const draw = assets * p.rate / 100
  switch (p.policy) {
    case 1: return Math.max(p.essential, Math.round(netIncome + draw))
    case 2: return Math.max(p.essential, Math.round(netIncome + assets * vpw))
    case 3: {
      const need = Math.max(previous - netIncome, 0)
      if (need > draw * 1.2) return Math.max(p.essential, Math.round(previous * 0.9))
      if (need < draw * 0.8) return Math.round(previous * 1.1)
      return previous
    }
    case 4: {
      const { lower, upper } = spendingBounds(p)
      return Math.min(upper, Math.max(lower, Math.round(netIncome + draw)))
    }
    default: return p.essential + p.flex
  }
}

/** Cash flows precede each year's return. A replay requires one return per year and never wraps. */
export function simulate(plan: Plan, flows: YearFlow[], trials = 2000, history?: number[]) {
  return runPaths(plan, flows, trials, history, true)
}

export function successRate(plan: Plan, flows: YearFlow[], trials = 2000) {
  return runPaths(plan, flows, trials, undefined, false).success
}

function runPaths(plan: Plan, flows: YearFlow[], trials: number, history: number[] | undefined, detailed: boolean) {
  const horizon = plan.end - plan.age + 1
  if (history && history.length < horizon) throw new RangeError('Provide a historical return for every year of the plan.')
  const count = history || !plan.volatility ? 1 : Math.max(1, Math.floor(trials))
  const normal = normalDraw()
  const realRate = (plan.mean - plan.inflation) / (100 + plan.inflation)
  const years = Array.from({ length: horizon }, (_, i) => {
    const age = plan.age + i
    const remaining = plan.end - age + 1
    // Beginning-of-year annuity payment that exhausts the balance at the assumed real return.
    const vpw = remaining === 1 ? 1 : realRate <= -1 ? 0 : realRate === 0 ? 1 / remaining
      : realRate / ((1 + realRate) * -Math.expm1(-remaining * Math.log1p(realRate)))
    return { age, vpw, wealth: detailed ? new Float64Array(count) : null, spending: detailed ? new Float64Array(count) : null }
  })
  const failureAges: number[] = []
  const gaps: number[] = []
  let spendingFailures = 0
  let legacyFailures = 0
  let failures = 0
  let capped = false
  function cents(n: number) {
    if (n <= Number.MAX_SAFE_INTEGER) return n
    capped = true
    return Number.MAX_SAFE_INTEGER
  }
  for (let trial = 0; trial < count; trial++) {
    let assets = plan.assets
    let target = plan.essential + plan.flex
    let firstGap: number | null = null
    let gap = 0
    for (let i = 0; i < years.length; i++) {
      const year = years[i]
      const netIncome = flows[i].income - flows[i].cost
      if (year.age >= plan.retire) target = cents(nextTarget(plan, target, assets, netIncome, year.vpw))
      const balance = assets + netIncome - target
      if (balance < 0) {
        firstGap ??= year.age
        gap = cents(gap - balance)
      }
      const nominal = history ? history[i] : plan.mean + plan.volatility * normal()
      assets = cents(Math.round(Math.max(0, balance) * Math.max(0, 100 + nominal) / (100 + plan.inflation)))
      if (year.wealth && year.spending) {
        year.wealth[trial] = assets
        year.spending[trial] = target
      }
    }
    if (firstGap !== null) spendingFailures++
    if (assets < plan.legacy) {
      legacyFailures++
      gap = cents(gap + (plan.legacy - assets))
    }
    if (gap) failures++
    if (gap && detailed) {
      failureAges.push(firstGap ?? plan.end)
      gaps.push(gap)
    }
  }
  const rows = years.flatMap(({ age, wealth, spending }) => {
    if (!wealth || !spending) return []
    wealth.sort()
    spending.sort()
    return [{ age, low: percentile(wealth, 0.1), median: percentile(wealth), high: percentile(wealth, 0.9), spend: percentile(spending) }]
  })
  return {
    rows, capped,
    success: 100 * (count - failures) / count,
    spendingFailure: 100 * spendingFailures / count,
    legacyFailure: 100 * legacyFailures / count,
    failureAge: gaps.length ? percentile(failureAges.sort(ascending)) : null,
    shortfall: gaps.length ? percentile(gaps.sort(ascending)) : 0,
  }
}
