import { FlaskConical, Landmark } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href, navigate, useToday } from '@/app'
import { BarChart, Legend, LineChart, type LineSeries } from '@/charts'
import { fmtDate, fmtDay, fmtMonth, fmtMonthShort } from '@/core/dates'
import { money0 } from '@/core/money'
import type { LedgerData } from '@/core/types'
import { forecast, type Forecast } from '@/engine'
import { Badge, Button, Card, EmptyState, Masked, MerchantAvatar, Money, Segmented, Stat, useMoneyText, usePrivacy } from '@/ui'
import { useLedgerData } from '../goals/use-ledger-data'
import { Callout } from './Callout'
import './cash-flow.css'
import { cashEvents, lowCash, monthRows, pastBalances, valueOf, type Measure } from './model'

type Horizon = '3' | '6' | '12'
const PAST_DAYS: Record<Horizon, number> = { 3: 30, 6: 45, 12: 90 }
const EVENTS = 10

export default function CashFlowPage() {
  const data = useLedgerData()
  const today = useToday()
  const [horizon, setHorizon] = useState<Horizon>('12')
  const [measure, setMeasure] = useState<Measure>('all')
  const f = useMemo(() => forecast(data, today, { months: Number(horizon) }), [data, today, horizon])
  if (!data.accounts.length)
    return (
      <div className="page">
        <EmptyState icon={<Landmark size={22} />} title="Add an account to look ahead" action={<Button variant="primary" onClick={() => navigate(href('accounts'))}>Go to accounts</Button>}>
          Cash flow projects your balance from what you have today, your recurring payments and your usual spending.
        </EmptyState>
      </div>
    )
  return (
    <div className="page stack">
      <Warning f={f} />
      <Projection {...{ data, f, today, horizon, setHorizon, measure, setMeasure }} />
      {!data.recurring.length && (
        <Callout title="Add your recurring payments for a better forecast" action={<Button size="sm" onClick={() => navigate(href('recurring'))}>Recurring payments</Button>}>
          Without them, only everyday spending is projected.
        </Callout>
      )}
      <div className="grid grid-main">
        <Events data={data} f={f} today={today} measure={measure} />
        <div className="stack">
          <Card title="What this assumes"><ul className="cf-notes">{f.assumptions.map((a) => <li key={a}><Masked>{a}</Masked></li>)}</ul></Card>
          <Card title="Thinking about a change?">
            <p className="text-2">Try a purchase, a raise or a cancelled subscription against this same forecast.</p>
            <Button className="cf-try" icon={<FlaskConical size={17} />} onClick={() => navigate(href('what-if'))}>Open the simulator</Button>
          </Card>
        </div>
      </div>
      <Months f={f} />
    </div>
  )
}

function Warning({ f }: { f: Forecast }) {
  const text = useMoneyText()
  const low = lowCash(f)
  if (!low) return null
  const savings = f.points.find((p) => p.date === low.lowest.date)!.savings
  const covered = low.lowest.balance + savings >= 0
  return (
    <Callout tone={low.state === 'out' ? 'negative' : 'warning'} title={low.state === 'out' ? `Checking and cash may run out around ${fmtDate(low.from)}` : `Checking and cash may run low around ${fmtDate(low.from)}`}>
      The lowest point is {text.money0(low.lowest.balance)} on {fmtDate(low.lowest.date)}.{' '}
      {savings > 0 && (covered ? `Savings of ${text.money0(savings)} would cover it if you move money in time.` : 'Savings would not cover the whole gap.')}
    </Callout>
  )
}

function Projection({ data, f, today, horizon, setHorizon, measure, setMeasure }: {
  data: LedgerData; f: Forecast; today: string; horizon: Horizon; setHorizon: (h: Horizon) => void; measure: Measure; setMeasure: (m: Measure) => void
}) {
  const text = useMoneyText()
  const hidden = usePrivacy()
  const past = useMemo(() => pastBalances(data, today, PAST_DAYS[horizon]), [data, today, horizon])
  const series = useMemo<LineSeries[]>(() => [
    { key: 'plan', name: 'Projected', color: 'var(--accent)', dashed: true, area: true, points: f.points.map((p) => ({ date: p.date, value: valueOf(p, measure) })) },
    { key: 'past', name: 'Actual', color: 'var(--accent)', points: past.map((p) => ({ date: p.date, value: valueOf(p, measure) })) },
  ], [f, past, measure])
  const all = measure === 'all'
  const low = all ? f.lowest : f.lowestSpendable
  const end = f.points[f.points.length - 1]
  const now = valueOf(f.points[0], measure)
  const change = valueOf(end, measure) - now
  return (
    <Card padded={false}>
      <div className="cf-main">
        <div className="cf-top">
          <div>
            <div className="stat-label">{all ? 'Cash and savings' : 'Checking and cash'} on {fmtDate(f.end)}</div>
            <div className="row-wrap cf-figure">
              <span className="figure figure-xl"><Money value={valueOf(end, measure)} precision="whole" /></span>
              {change !== 0 && <Badge tone={change > 0 ? 'positive' : 'negative'}><Money value={change} precision="whole" sign="always" /></Badge>}
            </div>
            <div className="text-2"><Masked>Compared with {text.money0(now)} today.</Masked></div>
          </div>
          <div className="cf-controls">
            <Segmented<Horizon> label="Period" value={horizon} onChange={setHorizon} options={[{ value: '3', label: '3 months' }, { value: '6', label: '6 months' }, { value: '12', label: '1 year' }]} />
            <Segmented<Measure> size="sm" label="Balance shown" value={measure} onChange={setMeasure} options={[{ value: 'all', label: 'With savings' }, { value: 'spendable', label: 'Checking and cash' }]} />
          </div>
        </div>
        <LineChart
          series={series} label={`${all ? 'Cash and savings' : 'Checking and cash'}, actual and projected`} height={320} zero={low.balance <= 0} today={today} hideValues={hidden} formatValue={money0}
          reference={{ value: low.balance, label: `Lowest ${text.money0(low.balance)}, ${fmtDay(low.date)}`, color: low.balance < 0 ? 'var(--negative)' : 'var(--text-3)' }}
        />
        <Legend items={[{ key: 'past', label: 'Actual', color: 'var(--accent)', shape: 'line' }, { key: 'plan', label: 'Projected', color: 'var(--accent)', shape: 'dashed' }]} />
      </div>
      <div className="cf-metrics">
        <Stat size="lg" label="Lowest point" value={<Money value={low.balance} precision="whole" tone={low.balance < 0 ? 'negative' : undefined} />} sub={fmtDate(low.date)} />
        <Stat size="lg" label="Monthly cash flow" value={<Money value={f.monthlyCashFlow} precision="whole" tone={f.monthlyCashFlow < 0 ? 'negative' : undefined} />} sub="average change, with savings" />
        <Stat size="lg" label="Everyday spending" value={<Money value={f.typical.monthly} precision="whole" />} sub="a month, besides recurring items" />
        <Stat size="lg" label="Emergency cover today" value={f.coverMonthsNow === null ? 'Not known' : `${f.coverMonthsNow.toFixed(1)} months`} sub="of your usual outgoings" />
      </div>
    </Card>
  )
}

function Months({ f }: { f: Forecast }) {
  const hidden = usePrivacy()
  const rows = useMemo(() => monthRows(f), [f])
  const sum = (k: 'moneyIn' | 'spending' | 'debt' | 'moved' | 'net') => rows.reduce((s, r) => s + r[k], 0)
  return (
    <Card padded={false} title="Money in and out" aside={<Legend items={[{ key: 'in', label: 'In', color: 'var(--income)' }, { key: 'out', label: 'Out', color: 'var(--expense)' }]} />}>
      <div className="cf-bars">
        <BarChart
          label="Projected money in and out by month" height={210} hideValues={hidden} formatValue={money0}
          series={[{ key: 'in', name: 'In', color: 'var(--income)' }, { key: 'out', name: 'Out', color: 'var(--expense)' }]}
          data={rows.map((r) => ({ key: r.month, label: fmtMonthShort(r.month), title: `${fmtMonth(r.month)}${r.partial ? ', part of the month' : ''}`, values: { in: r.moneyIn, out: r.moneyOut } }))}
        />
      </div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Projected months">
        <table className="table cf-table">
          <thead><tr><th>Month</th><th className="t-right">Money in</th><th className="t-right">Spending</th><th className="t-right">Debt payments</th><th className="t-right">Invested or moved</th><th className="t-right">Net</th><th className="t-right">Cash and savings</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month}>
                <td className="cf-month">{fmtMonth(r.month)}{r.partial && <span className="hint">part of the month</span>}</td>
                <td className="t-right"><Money value={r.moneyIn} precision="whole" /></td>
                <td className="t-right"><Money value={r.spending} precision="whole" /></td>
                <td className="t-right"><Money value={r.debt} precision="whole" /></td>
                <td className="t-right"><Money value={r.moved} precision="whole" /></td>
                <td className="t-right"><Money value={r.net} precision="whole" tone="auto" sign="always" /></td>
                <td className="t-right strong"><Money value={r.end} precision="whole" /></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <td>Total</td>{(['moneyIn', 'spending', 'debt', 'moved'] as const).map((k) => <td key={k} className="t-right"><Money value={sum(k)} precision="whole" /></td>)}
            <td className="t-right"><Money value={sum('net')} precision="whole" sign="always" /></td><td />
          </tr></tfoot>
        </table>
      </div>
    </Card>
  )
}

function Events({ data, f, today, measure }: { data: LedgerData; f: Forecast; today: string; measure: Measure }) {
  const [shown, setShown] = useState(EVENTS)
  const events = useMemo(() => cashEvents(data, today, f.end, measure), [data, today, f.end, measure])
  const after = useMemo(() => new Map(f.points.map((p) => [p.date, valueOf(p, measure)])), [f, measure])
  const name = (id?: string) => data.accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const list = events.slice(0, shown)
  return (
    <Card padded={false} title="Coming up" aside={<span className="text-sm">{measure === 'all' ? 'Affects cash and savings' : 'Affects checking and cash'}</span>}>
      {list.length ? (
        <ul className="list-lined cf-events">
          {list.map((e, i) => (
            <li key={e.id} className="list-row">
              <span className="cf-date">{e.date !== list[i - 1]?.date && fmtDay(e.date)}</span>
              <MerchantAvatar name={e.name} />
              <div className="grow">
                <div className="truncate strong">{e.name}</div>
                <span className="hint">
                  {name(e.accountId)}{e.toAccountId && ` to ${name(e.toAccountId)}`}
                  {e.late && <span className="text-warning">{e.late < today ? `. Was due ${fmtDay(e.late)}, assumed tomorrow` : '. Due today, assumed tomorrow'}</span>}
                  {e.cardPayment && '. Mostly card spending already counted'}
                </span>
              </div>
              <div className="cf-amount">
                <Money value={e.amount} sign="always" tone={e.cardPayment ? 'muted' : 'income'} />
                {e.date !== list[i + 1]?.date && <span className="hint">Balance <Money value={after.get(e.date) ?? 0} precision="whole" /></span>}
              </div>
            </li>
          ))}
        </ul>
      ) : <EmptyState compact title="Nothing scheduled">Recurring payments and future transactions appear here.</EmptyState>}
      {shown < events.length && <div className="cf-more"><Button size="sm" variant="ghost" onClick={() => setShown(shown + 20)}>Show more</Button></div>}
    </Card>
  )
}
