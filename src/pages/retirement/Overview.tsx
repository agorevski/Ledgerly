import { useMemo } from 'react'
import { href } from '@/app'
import { LineChart } from '@/charts'
import { money, pct } from '@/core/money'
import type { LedgerData } from '@/core/types'
import { riskSnapshot, rebalance } from '@/engine/retirement/risk'
import { policies } from '@/engine/retirement/simulation'
import { Card, LinkButton, Money, Stat } from '@/ui'
import type { Projection, Snapshot } from '@/engine/retirement/projection'

export function Overview({ projection, snapshot, data, today }: {
  projection: Projection; snapshot: Snapshot; data: LedgerData; today: string
}) {
  const { plan: p, result, flows, gap, tax } = projection
  const risk = useMemo(() => riskSnapshot(data, today), [data, today])
  const concentrated = risk.companies.find((c) => c.share * 100 > p.riskLimit)
  const drift = rebalance(risk, p)?.rows.find((r) => r.actual > r.target)
  const first = tax?.rows[0]
  const year = (age: number) => p.year + age - p.age
  const draw = Math.max(0, result.rows[0].spend + flows[0].cost - flows[0].income)
  const final = result.rows.at(-1)!
  const series = (['high', 'median', 'low'] as const).map((key, i) => ({
    key, name: ['90th percentile', 'Median', '10th percentile'][i],
    color: ['var(--text-3)', 'var(--accent)', 'var(--warning)'][i], area: i === 1, dashed: i !== 1,
    points: result.rows.map((row) => ({ date: `${year(row.age)}-12-31`, value: row[key] })),
  }))
  return <>
    <Card title="Projected wealth" aside={`Ages ${p.age}–${p.end} · ${policies[p.policy]}`}>
      <p className="hint">Year-end assets in today’s money. The solid line is the median; dashed lines show the 10th and 90th percentiles.</p>
      <LineChart label="Projected wealth" series={series} zero smooth={false} formatValue={money}
        formatDate={(d) => `${d.slice(0, 4)} · Age ${p.age + Number(d.slice(0, 4)) - p.year}`} />
      <div className="wl-strip">
        <Stat label="Monthly living target" value={<Money value={Math.round(result.rows[0].spend / 12)} precision="whole" />} />
        <Stat label="First year draw" value={<Money value={draw} precision="whole" />} sub={p.assets ? `${(100 * draw / p.assets).toFixed(2)}% of starting assets` : 'No starting assets'} />
        <Stat label="Cash runway" value={p.manual || !draw ? '—' : `${(12 * snapshot.cash / draw).toFixed(1)} months`} sub="Bank cash at this draw" />
        <Stat label="Median ending wealth" value={<Money value={final.median} precision="whole" />} />
      </div>
    </Card>
    <div className="grid grid-2">
      <Card title="What could go wrong?" className="stack-sm">
        <p>{result.spendingFailure.toFixed(1)}% of paths miss spending. {result.legacyFailure.toFixed(1)}% miss the ending wealth target. These can overlap.</p>
        {result.failureAge !== null && <p>Among failed paths, the median first miss is at age {result.failureAge}. Median cumulative shortfall including the legacy goal: <Money value={result.shortfall} precision="whole" />.</p>}
        <p className="hint">Returns are independent normal draws, floored at a total loss. Income and spending precede returns. Success means meeting the chosen policy and ending target, not maintaining a fixed lifestyle. Assets are pooled regardless of access rules.</p>
        {result.capped && <p role="alert">Some paths exceeded the calculation limit. Reduce extreme assumptions.</p>}
      </Card>
      <Card title={`${p.year} action plan`} className="stack-sm">
        {gap && <p>Estimated locked funds needed at age {gap.age}: <Money value={gap.gap} />. Check the withdrawal sequence and account access.</p>}
        {first && first.rmd > 0 && <p>Estimated required distribution this year: <Money value={first.rmd} />.</p>}
        {first && first.conversion > 0 && <p>Review the tax impact of converting <Money value={first.conversion} /> to Roth this year.</p>}
        {!p.manual && concentrated && <p>{concentrated.label} represents {pct(concentrated.share, 1)} of investments, above your {p.riskLimit}% position threshold.</p>}
        {!p.manual && drift && <p>{drift.key} exceed the target allocation by <Money value={drift.actual - drift.target} />. Review sales against upcoming withdrawals.</p>}
        {p.unknown > 0 && <p>Classify <Money value={p.unknown} /> before relying on tax or early-access estimates.</p>}
        {result.success < p.target && <p>Below your {p.target}% target. Compare later retirement and reduced flexible spending in Scenarios.</p>}
        {snapshot.actual !== null && snapshot.actual > p.flex + p.essential && <p>Recorded spending exceeds your living budget. Reconcile debt, healthcare and one-time costs.</p>}
        {!p.incBridge && p.retire < 65 && <p>Check health coverage between retirement and age 65. No bridge premium is modeled.</p>}
        <p>Review {draw ? <>how to fund <Money value={draw} /> this year and </> : null}whether withdrawals can reduce concentrated holdings.</p>
        <div className="row-wrap">
          <LinkButton size="sm" href={href('retirement', 'risk')}>Review risk</LinkButton>
          <LinkButton size="sm" href={href('retirement', 'spending')}>Check spending</LinkButton>
          {data.settings.currency === 'USD' && <LinkButton size="sm" href={href('retirement', 'tax')}>Compare withdrawals</LinkButton>}
        </div>
      </Card>
    </div>
    <Card>
      <details><summary>Year-by-year cash flow and wealth</summary>
        <div className="fire-scroll"><table className="fire-table">
          <thead><tr><th>Year</th><th>Age</th><th>Income</th><th>Living target</th><th>Other costs</th><th>10th</th><th>Median</th><th>90th</th></tr></thead>
          <tbody>{result.rows.map((r, i) => <tr key={r.age}><th>{year(r.age)}</th><td>{r.age}</td>
            {[flows[i].income, r.spend, flows[i].cost, r.low, r.median, r.high].map((value, j) => <td key={j}><Money value={value} precision="whole" /></td>)}</tr>)}</tbody>
        </table></div>
      </details>
    </Card>
  </>
}
