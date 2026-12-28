import { memo } from 'react'
import { href, navigate } from '@/app'
import { GoalShiftRow, goalShiftDomain, Legend, LineChart, type LineSeries } from '@/charts'
import { fmtDate } from '@/core/dates'
import { money0, pct } from '@/core/money'
import type { ISODate } from '@/core/types'
import type { WhatIf } from '@/engine'
import { Card, EmptyState, Masked, Money, Segmented, useMoneyText, usePrivacy } from '@/ui'
import { Callout } from '../cash-flow/Callout'
import type { Horizon } from './draft'

const months = (n: number | null) => (n === null ? 'Not known' : `${n.toFixed(1)} months`)
const rate = (n: number | null) => (n === null ? 'No income' : pct(n, 1))
const LEGEND = [
  { key: 'plan', label: 'With this plan', color: 'var(--accent)' },
  { key: 'base', label: 'If nothing changes', color: 'var(--text-3)', shape: 'dashed' as const },
]
const PATHS = [
  { key: 'before', label: 'Today’s path', color: 'var(--text-3)' },
  { key: 'after', label: 'With this plan', color: 'var(--accent)' },
]

/** Coloured only when the figures a person can see differ. */
function Metric({ label, before, after, better }: { label: string; before: string; after: string; better: number }) {
  const tone = before === after || !better ? '' : better > 0 ? 'text-positive' : 'text-negative'
  return (
    <div>
      <div className="stat-label">{label}</div>
      <div className={`figure figure-lg ${tone}`}><Masked>{after}</Masked></div>
      <div className="stat-sub">was <Masked>{before}</Masked></div>
    </div>
  )
}

export const Results = memo(function Results({ result, today, horizon, onHorizon }: {
  result: WhatIf; today: ISODate; horizon: Horizon; onHorizon: (h: Horizon) => void
}) {
  const text = useMoneyText()
  const hidden = usePrivacy()
  const { baseline, scenario, change, goals } = result
  const end = scenario.points.at(-1)!
  const was = baseline.points.at(-1)!
  const series: LineSeries[] = [
    { key: 'plan', name: 'With this plan', color: 'var(--accent)', area: true, points: scenario.points.map((p) => ({ date: p.date, value: p.balance })) },
    { key: 'base', name: 'If nothing changes', color: 'var(--text-3)', dashed: true, points: baseline.points.map((p) => ({ date: p.date, value: p.balance })) },
  ]
  const short = scenario.points.find((p) => p.spendable < 0)
  const shortBefore = baseline.lowestSpendable.balance < 0
  const domain = goalShiftDomain(goals, today)
  const delta = change.endBalance
  return (
    <div className="stack wi-results">
      <Card padded={false}>
        <div className="wi-chart">
          <div className="wi-top">
            <div>
              <div className="stat-label">Cash and savings on {fmtDate(scenario.end)}</div>
              <div className="row-wrap wi-figure">
                <span className="figure figure-xl"><Money value={end.balance} precision="whole" /></span>
                {delta !== 0 && <span className={`badge tone-${delta > 0 ? 'positive' : 'negative'}`}>{delta > 0 && !hidden ? '+' : ''}<Masked>{text.money0(delta)}</Masked></span>}
              </div>
              <div className="text-2"><Masked>Compared with {text.money0(was.balance)} if nothing changes.</Masked></div>
            </div>
            <Segmented<Horizon> label="Period" value={horizon} onChange={onHorizon} options={[{ value: '6', label: '6 months' }, { value: '12', label: '1 year' }, { value: '24', label: '2 years' }]} />
          </div>
          <LineChart series={series} label="Cash and savings, with this plan and if nothing changes" height={340} zero={false} hideValues={hidden} formatValue={money0} />
          <Legend items={LEGEND} />
        </div>
        <div className="wi-metrics">
          <Metric label="Monthly cash flow" after={text.money0(scenario.monthlyCashFlow)} before={text.money0(baseline.monthlyCashFlow)} better={change.monthlyCashFlow} />
          <Metric label="Savings rate" after={rate(scenario.savingsRate)} before={rate(baseline.savingsRate)} better={change.savingsRate ?? 0} />
          <Metric label="Emergency cover" after={months(scenario.coverMonths)} before={months(baseline.coverMonths)} better={change.coverMonths ?? 0} />
          <Metric label="Lowest balance" after={text.money0(scenario.lowest.balance)} before={text.money0(baseline.lowest.balance)} better={change.lowest} />
          {change.debtAtEnd !== 0 && <Metric label="Debt left" after={text.money0(scenario.debtAtEnd)} before={text.money0(baseline.debtAtEnd)} better={-change.debtAtEnd} />}
        </div>
      </Card>
      {short && (
        <Callout tone={scenario.firstNegative ? 'negative' : 'warning'} title={scenario.firstNegative ? `Your cash would run out around ${fmtDate(scenario.firstNegative)}` : `Checking and cash would run short around ${fmtDate(short.date)}`}>
          {scenario.firstNegative ? 'Savings would not cover the gap.' : 'You would need to move money from savings to cover it.'}{shortBefore && ' This happens without these decisions too.'}
        </Callout>
      )}
      <Card title="When your goals finish" aside={goals.length > 0 && <Legend items={PATHS} />}>
        {goals.length
          ? goals.map((g) => <GoalShiftRow key={g.goalId} label={g.name} before={g.before} after={g.after} domain={domain} onSelect={() => navigate(href('goals', [g.goalId]))} />)
          : <EmptyState compact title="No goals in progress">Add a <a className="link" href={href('goals')}>savings goal</a> to see how your decisions move its finish date.</EmptyState>}
      </Card>
      <Card title="What this assumes">
        <ul className="cf-notes">{[...scenario.assumptions, ...result.assumptions].map((a) => <li key={a}><Masked>{a}</Masked></li>)}</ul>
      </Card>
    </div>
  )
})
