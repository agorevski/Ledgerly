import { ArrowDownRight, ArrowUpRight, ChevronRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href } from '@/app'
import { LineChart } from '@/charts'
import { addMonths, fmtDay, fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import type { ISODate } from '@/core/types'
import { netWorthSeries, trackedFrom, worthChange } from '@/engine'
import { Card, EstimateNote, Money, Segmented, TrackedNote } from '@/ui'
import type { Props } from './shared'


const RANGES = ['1M', '3M', '6M', 'YTD', '1Y', 'All'] as const
type Range = (typeof RANGES)[number]
const MONTHS: Partial<Record<Range, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 }
const SPAN: Record<Range, string> = { '1M': 'month', '3M': '3 months', '6M': '6 months', YTD: '', '1Y': 'year', All: '' }

export function NetWorthWidget({ view }: Props) {
  const { data, asOf, current } = view
  const [range, setRange] = useState<Range>('1Y')
  const first = useMemo(
    () => [trackedFrom(data), ...data.accounts.map((a) => a.openingDate), ...data.transactions.map((t) => t.date)].filter((d) => d !== undefined).reduce<ISODate | null>((m, d) => (!m || d < m ? d : m), null),
    [data],
  )
  const n = MONTHS[range]
  const wanted = n ? addMonths(asOf, -n) : range === 'YTD' ? `${Number(asOf.slice(0, 4)) - 1}-12-31` : '0001-01-01'
  const from = first && first > wanted ? first : wanted
  const series = useMemo(
    () => (first && from <= asOf ? netWorthSeries(data, from, asOf, from >= addMonths(asOf, -3) ? 'day' : 'week') : []),
    [data, first, from, asOf],
  )
  const points = useMemo(() => [{ key: 'net', name: 'Net worth', area: true, endDot: true, points: series.map((p) => ({ date: p.date, value: p.net, estimated: p.estimated })) }], [series])
  const now = series.at(-1)?.net ?? 0
  const start = series[0]?.net ?? 0
  const { change, tracked, estimated } = useMemo(() => (series.length ? worthChange(data, series[0].date, asOf) : { change: 0, tracked: 0, estimated: false }), [data, series, asOf])
  const period = from !== wanted ? `since ${fmtDate(from)}` : range === 'YTD' ? (current ? 'this year' : `from January 1 to ${fmtDay(asOf)}`)
    : current ? `past ${SPAN[range]}` : `in the ${SPAN[range]} to ${fmtDay(asOf)}`
  return (
    <Card className="dash-card dash-worth">
      <div className="dash-worth-head">
        <div>
          <h2 className="dash-label"><a href={href('net-worth')}>Net worth{!current && ` on ${fmtDate(asOf)}`}<ChevronRight size={15} aria-hidden /></a></h2>
          <div className="figure figure-xl"><Money value={now} /></div>
          <p className="dash-change">
            {!series.length ? <span className="text-3">Nothing recorded by this date</span> : change === 0 ? <span className="text-3">No change {period}</span> : (
              <>
                <span className={change > 0 ? 'text-positive' : 'text-negative'}>
                  {change > 0 ? <ArrowUpRight size={15} aria-label="Up" /> : <ArrowDownRight size={15} aria-label="Down" />}
                  <Money value={change} sign="never" precision="whole" />{start > 0 && !tracked && ` (${pct(Math.abs(change / start), 1)})`}
                </span>
                <span className="text-3">{estimated && 'estimated, '}{period}</span>
              </>
            )}
          </p>
          <TrackedNote value={tracked}>, not counted as a change</TrackedNote>
        </div>
        <Segmented size="sm" label="Net worth range" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r, ariaLabel: r === 'All' ? 'All time' : r === 'YTD' ? 'Year to date' : `Past ${SPAN[r]}` }))} />
      </div>
      <div className="dash-fill"><div>
        {/* The chart only measures itself on mount, so remount it when data first appears. */}
        <LineChart key={series.length ? 'data' : 'empty'} label="Net worth" height="fill" series={points} emptyText={`No balances recorded by ${fmtDate(asOf)}`} /></div></div>
      {series.some((p) => p.estimated) && <EstimateNote />}
    </Card>
  )
}
