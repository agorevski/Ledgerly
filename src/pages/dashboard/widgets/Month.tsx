import { useMemo } from 'react'
import { href } from '@/app'
import { BarChart } from '@/charts'
import { addMonthsToMonth, fmtDay, fmtMonth, fmtMonthShort, monthStart } from '@/core/dates'
import { pct } from '@/core/money'
import type { Cents } from '@/core/types'
import { monthName } from '@/core/text'
import { byMonth, monthFilter, monthToDate, summary } from '@/engine'
import { Card, Money, ProgressBar } from '@/ui'
import type { Props } from './shared'


function Compare({ now, before, against, goodWhenMore, comparable }: { now: Cents; before: Cents; against: string; goodWhenMore: boolean; comparable: boolean }) {
  if (!comparable) return <p className="dash-compare">No activity {against.replace(/^on/, 'by')} to compare with</p>
  const diff = now - before
  if (diff === 0) return <p className="dash-compare">Same as {against}</p>
  return (
    <p className="dash-compare">
      <b className={diff > 0 === goodWhenMore ? 'text-positive' : 'text-warning'}><Money value={diff} sign="never" precision="whole" /> {diff > 0 ? 'more' : 'less'}</b> than {against}
    </p>
  )
}

const rateText = (v: number) => (v <= -1 ? 'Below −100%' : pct(v))
const RATE_SERIES = [{ key: 'rate', name: 'Savings rate', color: 'var(--accent)' }]

export function MonthWidget({ view }: Props) {
  const { data, today, month, asOf, current, totals } = view
  const { before, against } = useMemo(() => {
    if (current) {
      const mtd = monthToDate(data, today)
      return { before: mtd.previous, against: `on ${fmtDay(mtd.previousTo)}` }
    }
    const prev = addMonthsToMonth(month, -1)
    return { before: summary(data, monthFilter(prev)), against: `in ${monthName(prev, today)}` }
  }, [data, today, month, current])
  const rates = useMemo(
    () => byMonth(data, { from: monthStart(addMonthsToMonth(month, -6)), to: asOf })
      .map((m) => ({ key: m.month, label: fmtMonthShort(m.month), title: fmtMonth(m.month), values: { rate: Math.max(-1, m.savingsRate ?? 0) } })),
    [data, month, asOf],
  )
  const name = monthName(month, today)
  const top = Math.max(totals.income, totals.expenses, 1)
  const compare = { against, comparable: before.income !== 0 || before.expenses !== 0 }
  return (
    <Card className="dash-card dash-month" title={current ? `${name} so far` : name} href={href('reports')}>
      <div className="dash-flow">
        <div className="between"><span className="text-2">Income</span><span className="figure figure-md"><Money value={totals.income} /></span></div>
        <ProgressBar size="lg" label="Income" value={totals.income / top} color="var(--income)" />
        <Compare {...compare} now={totals.income} before={before.income} goodWhenMore />
      </div>
      <div className="dash-flow">
        <div className="between"><span className="text-2">Expenses</span><span className="figure figure-md"><Money value={totals.expenses} /></span></div>
        <ProgressBar size="lg" label="Expenses" value={totals.expenses / top} color="var(--expense)" />
        <Compare {...compare} now={totals.expenses} before={before.expenses} goodWhenMore={false} />
      </div>
      <div className="dash-saved">
        <div><span className="dash-label">{totals.net < 0 ? 'Overspent' : 'Saved'}</span><span className="figure figure-md"><Money value={totals.net} sign="never" precision="whole" /></span></div>
        <div><span className="dash-label">Savings rate</span><span className="figure figure-md">{totals.savingsRate === null ? 'n/a' : pct(totals.savingsRate)}</span></div>
      </div>
      <BarChart label="Savings rate by month" axis={false} height={78} data={rates} series={RATE_SERIES} highlight={month} formatValue={rateText} />
    </Card>
  )
}
