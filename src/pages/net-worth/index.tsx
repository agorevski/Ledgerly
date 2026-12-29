import { Plus, Scale } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, useLedgerData, useRange, useToday } from '@/app'
import { Legend, LineChart } from '@/charts'
import { addDays, fmtDate, fmtMonth, monthOf, monthStart } from '@/core/dates'
import { money, pct } from '@/core/money'
import type { Cents } from '@/core/types'
import { changeRatio, netWorthSeries, trackedValues, worthChange, type Changed } from '@/engine'
import { AccountIcon, Button, Card, EmptyState, Money, Segmented, Stat, usePrivacy } from '@/ui'
import { baseDate, stepFor } from '../accounts/logic'
import { Change, EstimateNote, GROUPS, inOrder, TrackedNote } from '../accounts/shared'
import './net-worth.css'

export default function NetWorthPage() {
  const data = useLedgerData()
  const today = useToday()
  const privacy = usePrivacy()
  const [range, setRange] = useRange('net-worth', 'last-12-months')
  const [view, setView] = useState<'net' | 'both'>('net')
  const [allMonths, setAllMonths] = useState(false)
  const end = range.end > today ? today : range.end
  const from = useMemo(() => baseDate(data, range.start, end), [data, range.start, end])
  const series = useMemo(() => netWorthSeries(data, from, end, stepFor(from, end)), [data, from, end])

  const change = useMemo(() => worthChange(data, from, end), [data, from, end])
  const groups = useMemo(() => {
    const at = new Map(data.accounts.map((a, i) => [a.id, i]))
    return GROUPS.map((g) => {
      const accounts = inOrder(data.accounts.filter((a) => g.kinds.includes(a.kind))).map((account) => ({ account, ...change.accounts[at.get(account.id)!] }))
      const sum = (k: 'start' | 'end' | 'tracked' | 'change') => accounts.reduce((s, x) => s + x[k], 0)
      return { ...g, accounts, start: sum('start'), end: sum('end'), tracked: sum('tracked'), change: sum('change'), estimated: accounts.some((x) => x.estimated) }
    }).filter((g) => g.accounts.length)
  }, [data, change])

  const months = useMemo(() => {
    const first = baseDate(data, '1970-01-02', end)
    // Starts at the close of the month before, so the first month has something to compare with.
    const points = netWorthSeries(data, addDays(monthStart(monthOf(range.start)), -1), end, 'month')
    const entered = trackedValues(data)
    return points.map((p, i) => {
      const before = points[i - 1]
      const tracked = before ? entered.reduce((s, t) => s + (t.date > before.date && t.date <= p.date ? t.amount : 0), 0) : 0
      return { ...p, tracked, change: i && before.date >= first ? p.net - before.net - tracked : null }
    }).slice(1).filter((p) => p.date >= first).reverse()
  }, [data, range.start, end])

  if (!data.accounts.length) return (
    <div className="page wl-page">
      <EmptyState icon={<Scale size={20} />} title="See what you own and owe" action={<Button variant="primary" icon={<Plus size={17} />} onClick={() => navigate(href('accounts', [], { add: 'checking' }))}>Add account</Button>}>
        Add your accounts, property and debts to follow your net worth over time.
      </EmptyState>
    </div>
  )

  const first = series[0]
  const last = series[series.length - 1]
  const points = (k: 'net' | 'assets' | 'liabilities') => series.map((p) => ({ date: p.date, value: p[k], estimated: p.estimated }))
  const estimated = series.some((p) => p.estimated)
  const period = `${change.estimated ? 'estimated, ' : ''}since ${fmtDate(first.date)}`
  /** A percentage would compare with a start that left out what was only tracked later. */
  const ratio = (now: Cents, before: Cents) => (before > 0 && !change.tracked ? changeRatio(now, before) : null)
  const visible = allMonths ? months : months.slice(0, 12)
  return (
    <div className="page wl-page">
      <HeaderControls><RangePicker value={range} onChange={setRange} /></HeaderControls>
      <div className="stack">
        <div className="grid grid-main">
          <Card>
            <div className="wl-hero">
              <div>
                <div className="stat-label">Net worth{end !== today && ` on ${fmtDate(end)}`}</div>
                <div className="figure figure-xl"><Money value={last.net} /></div>
                <Change value={change.change} ratio={ratio(last.net, first.net)}>{period}</Change>
                <TrackedNote value={change.tracked} />
              </div>
              <Segmented size="sm" label="Chart" value={view} onChange={setView} options={[{ value: 'net', label: 'Net worth' }, { value: 'both', label: 'Assets and debts' }]} />
            </div>
            <LineChart
              label={view === 'net' ? 'Net worth' : 'Assets and liabilities'} height={270} hideValues={privacy} formatValue={money}
              series={view === 'net'
                ? [{ key: 'net', name: 'Net worth', points: points('net'), color: 'var(--accent)', area: true, endDot: true }]
                : [{ key: 'assets', name: 'Assets', points: points('assets'), color: 'var(--accent)', endDot: true }, { key: 'liabilities', name: 'Liabilities', points: points('liabilities'), color: 'var(--expense)', endDot: true }]}
            />
            {estimated && <EstimateNote />}
            {view === 'both' && <Legend className="nw-legend" items={[{ key: 'a', label: 'Assets', color: 'var(--accent)', shape: 'line' }, { key: 'l', label: 'Liabilities', color: 'var(--expense)', shape: 'line' }]} />}
            <div className="wl-strip">
              <Stat label="Assets" value={<Money value={last.assets} precision="whole" />} sub={<Change value={change.assets} ratio={ratio(last.assets, first.assets)} />} />
              <Stat label="Liabilities" value={<Money value={last.liabilities} precision="whole" />} sub={<Change value={change.liabilities} goodWhen="down" ratio={ratio(last.liabilities, first.liabilities)} />} />
              <Stat label="Debt to assets" value={last.assets ? pct(last.liabilities / last.assets, 1) : 'None'} sub={first.assets ? `was ${pct(first.liabilities / first.assets, 1)}` : undefined} />
            </div>
          </Card>
          <Card title="Breakdown">
            <div className="nw-sides">
              <Side title="What you own" total={last.assets} groups={groups} sign={1} />
              <Side title="What you owe" total={last.liabilities} groups={groups} sign={-1} />
            </div>
          </Card>
        </div>
        <div className="grid grid-2 nw-tables">
          <Card padded={false} title="By account" aside={<span className="text-sm">Since {fmtDate(from)}</span>}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Account</th><th className="t-right nw-wide">Before</th><th className="t-right">{end === today ? 'Now' : 'After'}</th><th className="t-right">Change</th></tr></thead>
                {groups.map((g) => (
                  <tbody key={g.id}>
                    <tr className="nw-group"><th scope="rowgroup"><span className="legend" style={{ '--c': g.color } as React.CSSProperties}>{g.label}</span></th><Figures {...g} /></tr>
                    {g.accounts.map((x) => (
                      <tr key={x.account.id}>
                        <td><a className="row nw-account" href={href('accounts', x.account.id)}><AccountIcon account={x.account} size="sm" /><span className="wl-link truncate">{x.account.name}</span></a></td>
                        <Figures {...x} />
                      </tr>
                    ))}
                  </tbody>
                ))}
                <tfoot><tr><td>Net worth</td><Figures {...change} /></tr></tfoot>
              </table>
            </div>
          </Card>
          <Card padded={false} title="By month">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Month</th><th className="t-right nw-wide">Assets</th><th className="t-right nw-wide">Liabilities</th><th className="t-right">Net worth</th><th className="t-right">Change</th></tr></thead>
                <tbody>
                  {visible.map((m) => (
                    <tr key={m.date}>
                      <td className="nw-month">{fmtMonth(monthOf(m.date))}</td><td className="t-right nw-wide"><Money value={m.assets} precision="whole" /></td><td className="t-right nw-wide"><Money value={m.liabilities} precision="whole" /></td>
                      <td className="t-right strong"><Money value={m.net} precision="whole" /></td><td className="t-right">{m.change !== null && <><Money value={m.change} tone="auto" sign="always" precision="whole" /><TrackedNote value={m.tracked}>{''}</TrackedNote></>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {months.length > 12 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setAllMonths(!allMonths)}>{allMonths ? 'Show fewer' : `Show all ${months.length} months`}</Button></div>}
          </Card>
        </div>
      </div>
    </div>
  )
}

const Figures = ({ start, end, tracked, change, estimated }: Changed) => (
  <>
    <td className="t-right text-2 nw-wide"><Money value={start} precision="whole" />{estimated && start !== 0 && <span className="hint">Estimated</span>}</td><td className="t-right strong"><Money value={end} precision="whole" /></td>
    <td className="t-right"><Money value={change} tone="auto" sign="always" precision="whole" /><TrackedNote value={tracked}>{''}</TrackedNote></td>
  </>
)

interface Group { id: string; label: string; color: string; accounts: { end: Cents }[] }
/** Splits by the sign of each account, as the engine does, so an overdrawn account counts as owed. */
function Side({ title, total, groups, sign }: { title: string; total: Cents; groups: Group[]; sign: 1 | -1 }) {
  const rows = groups.map((g) => ({ ...g, value: g.accounts.reduce((s, a) => s + Math.max(0, a.end * sign), 0) })).filter((g) => g.value > 0)
  return (
    <div>
      <div className="between"><span className="text-3">{title}</span><Money value={total} precision="whole" className="strong" /></div>
      {rows.length ? (
        <>
          <div className="nw-bar" aria-hidden>{rows.map((g) => <i key={g.id} style={{ flexGrow: g.value, background: g.color }} />)}</div>
          <ul>{rows.map((g) => (
            <li key={g.id}><span className="legend" style={{ '--c': g.color } as React.CSSProperties}><span className="truncate">{g.label}</span></span><Money value={g.value} precision="whole" className="text-2" /><span className="num text-3">{pct(g.value / total)}</span></li>
          ))}</ul>
        </>
      ) : <p className="hint">Nothing here.</p>}
    </div>
  )
}
