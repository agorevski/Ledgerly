import { useMemo, useState } from 'react'
import type { RetirementPlan } from '@/core/types'
import { returnSource } from '@/data/retirement-returns'
import { replay } from '@/engine/fire-sim'
import { Button, Card, Money } from '@/ui'
import { problem, project, resolvePlan, type Projection, type Snapshot } from './projection'

export function Compare({ draft, projection, saved, snapshot, usd, open }: {
  draft: RetirementPlan; projection: Projection; saved: RetirementPlan[]; snapshot: Snapshot; usd: boolean
  open: (item: RetirementPlan) => void
}) {
  const { plan: p } = projection
  const [search, setSearch] = useState<{ plan: Projection; age: number | null }>()
  const comparisons = useMemo(() => {
    const variants = [
      { name: 'Retire now', plan: { ...p, retire: p.age } },
      { name: 'Two years later', plan: { ...p, retire: Math.min(p.end, p.retire + 2) } },
      { name: 'Cut flexible spending 20%', plan: { ...p, flex: Math.round(p.flex * .8) } },
      { name: '30% loss today', plan: { ...p, assets: Math.round(p.assets * .7) } },
    ]
    return [
      { name: 'Current draft', projection, item: null },
      ...variants.map(({ name, plan }) => ({ name, projection: project(plan, draft), item: null })),
      ...saved.flatMap((item) => {
        const plan = resolvePlan(item, snapshot, p.year, usd)
        return problem(plan, item) ? [] : [{ name: item.name, projection: project(plan, item), item }]
      }),
    ]
  }, [p, draft, projection, saved, snapshot, usd])
  const horizon = p.end - p.age + 1
  const replays = useMemo(() => replay(p, projection.flows, draft.returns), [draft.returns, projection, p])
  const findAge = () => {
    for (let age = p.age; age <= p.end; age++) {
      if (project({ ...p, retire: age }, draft, 300).result.success >= p.target) {
        setSearch({ plan: projection, age })
        return
      }
    }
    setSearch({ plan: projection, age: null })
  }
  return <>
    <Card title="Compare retirement decisions" className="stack-sm">
      <p className="hint">Save a copy to compare your own alternatives. The loss scenario changes pooled assets only, keeping the baseline tax schedule.</p>
      <div className="fire-scroll"><table className="fire-table">
        <thead><tr><th>Scenario</th><th>Retire at</th><th>Success</th><th>Median end</th><th>Median first miss*</th><th>Shortfall*</th><th /></tr></thead>
        <tbody>{comparisons.map(({ name, projection: { plan, result }, item }, i) => <tr key={i}>
          <th>{name}</th><td>{plan.retire}</td><td>{result.success.toFixed(1)}%</td><td><Money value={result.rows.at(-1)!.median} precision="whole" /></td>
          <td>{result.failureAge ?? '—'}</td><td><Money value={result.shortfall} precision="whole" /></td>
          <td>{item && <Button size="sm" onClick={() => open(item)}>Open</Button>}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="hint">* Among failed paths only. Compare similar ages, horizons and spending rules. Account access constraints are not enforced in these pooled results.</p>
      <div className="row-wrap"><Button onClick={findAge}>Find earliest age at {p.target}%</Button>
        {search?.plan === projection && <span role="status">{search.age === null ? 'No age meets this target.' : `Age ${search.age}`} Screening estimate using 300 paths; verify in the full plan.</span>}</div>
    </Card>
    <Card title="Historical replay" className="stack-sm">
      {draft.returns.length ? <p>Using your nominal returns. Clear them to restore US benchmarks.</p> : <>
        <p>US benchmarks, 1928–2025. Annual rebalancing between the S&amp;P 500 including dividends and 10-year Treasuries. The bond tent cuts stocks from 60% to 40% over ten years before retirement, then reverses. Rising equity starts at 40% and reaches 80% twenty years after retirement.</p>
        <p className="hint">Historical real returns from <a href={returnSource}>NYU Stern (workbook)</a>, before costs. Cash flows and any tax schedule still use plan assumptions. These overlapping sequences are not independent trials.</p>
      </>}
      {!replays.length ? <p>Add at least {horizon} annual returns in Lifetime plan to replay every complete sequence without repeating years.</p> : <>
        {replays[0].paths.map(({ label }, i) => <p key={label}>{label}: {replays.filter((r) => r.paths[i].failure === null).length} of {replays.length} sequences met both targets.</p>)}
        <div className="fire-scroll"><table className="fire-table"><thead><tr><th>{draft.returns.length ? 'Starting observation' : 'Start year'}</th><th>Strategy</th><th>Ending wealth</th><th>First miss</th><th>Shortfall</th></tr></thead>
          <tbody>{replays.flatMap(({ start, paths }) => paths.map((r) => <tr key={`${start}-${r.label}`}><th>{start}</th><td>{r.label}</td><td><Money value={r.end} /></td><td>{r.failure ?? '—'}</td><td><Money value={r.gap} /></td></tr>))}</tbody>
        </table></div>
      </>}
    </Card>
  </>
}
