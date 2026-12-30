import { useMemo } from 'react'
import type { Plan } from '@/engine/retirement/plan'
import { policies, spendingBounds } from '@/engine/retirement/simulation'
import type { Projection } from '@/engine/retirement/projection'
import { useScenario } from './useScenario'
import { Card, Money, Select, Stat } from '@/ui'
import { planFields } from './Fields'

const descriptions = [
  'Keep essential and flexible spending constant in today’s money.',
  'Spend the selected percentage of opening assets plus income after separate costs.',
  'Recalculate a level payment from opening assets at the assumed real return through the final age, then add net income. This targets depletion, not an inheritance.',
  'Simplified Guyton–Klinger rules: if the draw needed for last year’s budget exceeds 120% of the reference rate, cut spending 10%. Below 80%, raise it 10%. Start with your planned budget.',
  'Use percentage-of-portfolio spending, limited to the lower and upper bounds below.',
]

const monthly = (annual: number) => Math.round(annual / 12)

export default function Spending({ projection, actual, change }: {
  projection: Projection; actual: number | null; change: (patch: Partial<Plan>) => void
}) {
  const { plan, result: selected } = projection
  const field = planFields(plan, change)
  const answer = useScenario(useMemo(() => ({ kind: 'policies' as const, projection }), [projection]))
  const results = answer?.kind === 'policies' ? answer.results : []
  const first = plan.retire - plan.age
  const target = selected.rows[first].spend
  const { lower, upper } = spendingBounds(plan)
  const reference = plan.essential + plan.flex
  const amount = (annual: number) => <Money value={monthly(annual)} />
  return <>
    <Card title="Retirement spending rule" className="stack-sm">
      <div className="fire-grid">
        <Select label="Withdrawal policy" value={String(plan.policy)}
          options={policies.map((label, i) => ({ label, value: String(i) }))} onChange={(v) => change({ policy: Number(v) })} />
        {field('rate', 'Reference withdrawal rate (%)')}
        {field('floor', 'Lower bound (% of budget)')}
        {field('ceiling', 'Upper bound (% of budget)')}
      </div>
      <p>{descriptions[plan.policy]}</p>
      <p className="hint">Until retirement, all rules use your full living budget. Afterward, essentials remain a minimum target even if assets run out. Separate costs reduce net income; one-time income can raise percentage-based spending. The reference rate does not affect Fixed real or VPW.</p>
    </Card>
    <Card title={`Monthly budget at age ${plan.retire}`} className="stack-sm">
      <div className="fire-grid">
        <Stat label="Median target" value={amount(target)} />
        <Stat label="Essential" value={amount(plan.essential)} />
        <Stat label="Flexible target" value={amount(target - plan.essential)} />
        <Stat label="Lower bound" value={amount(lower)} />
        <Stat label="Upper bound" value={amount(upper)} />
        <Stat label="Recorded monthly average" value={actual === null ? 'Unknown' : amount(actual)} />
      </div>
      {target !== reference && <p>The rule targets {amount(Math.abs(target - reference))} {target < reference ? 'less' : 'more'} per month than your planned budget.</p>}
      {actual === null ? <p>No recorded expenses in the last 12 months.</p> :
        <p>{actual > upper ? <>Above the upper bound by {amount(actual - upper)}.</> :
          actual < lower ? <>Below the lower bound by {amount(lower - actual)}.</> : 'Within the spending bounds.'}
          {' '}{actual > target ? <>Reaching the target would mean spending {amount(actual - target)} less per month.</> :
            actual < target ? <>Recorded expenses are {amount(target - actual)} below the monthly target.</> : 'Recorded spending matches the target.'}</p>}
      <p className="hint">Targets are not guaranteed income. Bounds are guides unless you choose Floor and ceiling. The recorded average divides the last 12 months of ledger expenses by 12, even with partial records. It may include costs modeled separately from this budget.</p>
    </Card>
    <Card title="Compare policies" className="stack-sm">
      {!results.length && <p role="status">Comparing policies…</p>}
      <div className="fire-scroll">
        <table className="fire-table">
          <thead><tr><th>Rule</th><th>Success</th><th>Monthly at {plan.retire}</th><th>Monthly at {plan.end}</th><th>Ending wealth</th><th>First gap age</th></tr></thead>
          <tbody>{results.map((result, i) => {
            const last = result.rows[result.rows.length - 1]
            return <tr key={policies[i]}>
              <th scope="row">{policies[i]}{i === plan.policy && ' (selected)'}</th>
              <td>{result.success.toFixed(2)}%</td><td>{amount(result.rows[first].spend)}</td>
              <td>{amount(last.spend)}</td><td><Money value={last.median} precision="whole" /></td><td>{result.failureAge ?? '—'}</td>
            </tr>
          })}</tbody>
        </table>
      </div>
      <p className="hint">Same 2,000 market paths and income and cost schedule. Success requires covering each rule’s targets and the ending wealth goal. Compare median living targets as well as success: a rule can succeed by cutting spending. First gap is the median age among failed paths, including missed ending goals.</p>
      <p>Selected rule: {selected.spendingFailure.toFixed(2)}% miss spending or costs; {selected.legacyFailure.toFixed(2)}% miss ending wealth. These can overlap.</p>
      {results.some((result) => result.capped) && <p role="alert">Extreme paths exceeded the calculation limit and were capped. Review your assumptions.</p>}
    </Card>
  </>
}
