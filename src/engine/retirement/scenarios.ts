import type { RetirementPlan } from '@/core/types'
import type { Plan } from './plan'
import { policies, simulate, successRate } from './simulation'
import { earliestAge, problem, project, resolvePlan, type Projection, type Snapshot } from './projection'

type Events = RetirementPlan['events']
type Job =
  | { kind: 'age'; plan: Plan; events: Events }
  | { kind: 'policies'; projection: Projection }
  | { kind: 'compare'; projection: Projection; events: Events; saved: RetirementPlan[]; snapshot: Snapshot; usd: boolean }

export function stressSuccess({ plan, flows, result }: Projection, loss: number) {
  if (!loss) return result.success
  return successRate({ ...plan, assets: Math.max(0, plan.assets - loss) }, flows)
}

function compare({ projection, events, saved, snapshot, usd }: Extract<Job, { kind: 'compare' }>) {
  const p = projection.plan
  const variants = [
    { name: 'Retire now', plan: { ...p, retire: p.age } },
    { name: 'Two years later', plan: { ...p, retire: Math.min(p.end, p.retire + 2) } },
    { name: 'Cut flexible spending 20%', plan: { ...p, flex: Math.round(p.flex * .8) } },
    { name: '30% loss today', plan: { ...p, assets: Math.round(p.assets * .7) } },
  ]
  function row(name: string, { plan, result }: Projection, id?: string) {
    return { name, id, retire: plan.retire, success: result.success, end: result.rows.at(-1)!.median,
      failureAge: result.failureAge, shortfall: result.shortfall }
  }
  return [
    row('Current draft', projection),
    ...variants.map(({ name, plan }) => row(name, project(plan, { events }))),
    ...saved.flatMap((item) => {
      const plan = resolvePlan(item, snapshot, p.year, usd)
      return problem(plan, item) ? [] : [row(item.name, project(plan, item), item.id)]
    }),
  ]
}

export function calculate(job: Job) {
  switch (job.kind) {
    case 'age': return { kind: job.kind, age: earliestAge(job.plan, job) } as const
    case 'compare': return { kind: job.kind, rows: compare(job) } as const
    case 'policies': {
      const { plan, result, flows } = job.projection
      const results = policies.map((_, policy) => policy === plan.policy ? result : simulate({ ...plan, policy }, flows))
      return { kind: job.kind, results } as const
    }
  }
}

export type ScenarioJob = Job
export type ScenarioResult = ReturnType<typeof calculate>
