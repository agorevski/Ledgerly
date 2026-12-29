import { useMemo } from 'react'
import { href } from '@/app'
import { BarChart, Legend, LineChart } from '@/charts'
import { addMonthsToMonth, fmtDay, fmtMonth, fmtMonthShort, monthEnd, monthStart } from '@/core/dates'
import { monthName } from '@/core/text'
import { byMonth } from '@/engine'
import { Button, Card, EmptyState, Icon, Money } from '@/ui'
import { go, type Props } from './shared'


const FLOW_SERIES = [{ key: 'income' as const, name: 'Income', color: 'var(--income)' }, { key: 'expenses' as const, name: 'Expenses', color: 'var(--expense)' }]

export function CashFlowWidget({ view }: Props) {
  const { data, today, month, current, outlook } = view
  const line = useMemo(() => [{ key: 'cash', name: 'Cash', color: 'var(--info)', area: true, points: outlook?.points.map((p) => ({ date: p.date, value: p.balance })) ?? [] }], [outlook])
  const past = useMemo(
    () => (current ? [] : byMonth(data, { from: monthStart(addMonthsToMonth(month, -5)), to: monthEnd(month) })
      .map((m) => ({ key: m.month, label: fmtMonthShort(m.month), title: fmtMonth(m.month), values: { income: m.income, expenses: m.expenses } }))),
    [data, month, current],
  )
  const liquid = data.accounts.some((a) => a.kind === 'checking' || a.kind === 'savings' || a.kind === 'cash')
  if (!current)
    return (
      <Card className="dash-card" title="Cash flow" href={href('cash-flow')} aside={`6 months to ${monthName(month, today)}`}>
        <div className="dash-fill is-short"><div><BarChart label="Income and expenses by month" height="fill" data={past} series={FLOW_SERIES} highlight={month} /></div></div>
        <div className="dash-legend"><Legend items={FLOW_SERIES.map((s) => ({ key: s.key, label: s.name, color: s.color }))} /></div>
      </Card>
    )
  return (
    <Card className="dash-card" title="Cash flow" href={href('cash-flow')} aside={liquid && 'next 3 months'}>
      {liquid && outlook ? (
        <>
          <div className="dash-saved is-plain">
            <div><span className="dash-label">Cash today</span><span className="figure figure-md"><Money value={outlook.points[0].balance} precision="whole" /></span></div>
            <div><span className="dash-label">Lowest, {fmtDay(outlook.lowest.date)}</span><span className="figure figure-md"><Money value={outlook.lowest.balance} precision="whole" tone={outlook.lowest.balance < 0 ? 'negative' : undefined} /></span></div>
          </div>
          <div className="dash-fill is-short"><div><LineChart label="Expected cash" height="fill" series={line} /></div></div>
        </>
      ) : (
        <EmptyState compact icon={<Icon name="chart-line" size={20} />} title="No cash accounts yet" action={<Button size="sm" onClick={go(href('accounts'))}>Add an account</Button>}>Add a checking or savings account to see a forecast.</EmptyState>
      )}
    </Card>
  )
}
