import { useMemo, useState } from 'react'
import { href, navigate } from '@/app'
import { BarChart, Legend, LineChart } from '@/charts'
import { addDays, diffDays, fmtDate, fmtMonth, monthEnd, monthOf, monthStart } from '@/core/dates'
import { pct } from '@/core/money'
import { byCategory, investmentReturn, investmentSeries, netWorthSeries, portfolio, summary, type Step, type Summary } from '@/engine'
import { AccountIcon, Button, Card, CategoryIcon, EmptyState, Money, Segmented, usePrivacy } from '@/ui'
import { buckets, cashFlowReport, categoryChanges, fmtSpan, investmentMonths, netWorthReport, summariseBuckets, yearOverYear, type CategoryChange, type CashFlowLine, type Span, type YearRow } from '@/engine'
import { categoryParam, CompareNote, defineTable, Delta, Figure, Figures, NoActivity, Report, type ReportContext } from './parts'
import { EstimateNote, TrackedNote } from '../accounts/shared'
import { EXPENSES, INCOME } from './spending'

const stepFor = ({ from, to }: Span): Step => (diffDays(from, to) <= 120 ? 'day' : diffDays(from, to) <= 1100 ? 'week' : 'month')

export function SavingsTrend({ ctx }: { ctx: ReportContext }) {
  const { data, filter, before, span } = ctx
  const hide = usePrivacy()
  const [view, setView] = useState<'rate' | 'amount'>('rate')
  const { rows, now, prev } = useMemo(() => {
    let running = 0
    const list = summariseBuckets(data, filter, buckets(span, 0, 'Month').list)
    return { rows: list.map((m) => ({ ...m, running: (running += m.net) })), now: summary(data, filter), prev: before && summary(data, before) }
  }, [data, filter, before, span])
  const best = rows.filter((r) => r.savingsRate !== null).reduce<(typeof rows)[number] | undefined>((m, r) => (m && m.savingsRate! >= r.savingsRate! ? m : r), undefined)
  const rated = rows.filter((r) => r.savingsRate !== null)
  return (
    <Report
      ctx={ctx} id="savings" title="Savings trend" empty={now.income || now.expenses ? undefined : <NoActivity />}
      note={<><CompareNote compare={ctx.compare} /> The savings rate is the share of income you did not spend.</>}
      tables={[defineTable<(typeof rows)[number]>({
        id: 'months', title: 'By month', rows: [...rows].reverse(), rowKey: (r) => r.key, link: (r) => ctx.drill({ from: r.from, to: r.to }),
        columns: [
          { key: 'month', label: 'Month', value: (r) => r.title },
          { key: 'income', label: 'Income', kind: 'money', value: (r) => r.income },
          { key: 'expenses', label: 'Expenses', kind: 'money', value: (r) => r.expenses },
          { key: 'kept', label: 'Kept', kind: 'money', tone: 'auto', value: (r) => r.net },
          { key: 'rate', label: 'Savings rate', kind: 'percent', value: (r) => r.savingsRate },
          { key: 'running', label: 'Kept since start', kind: 'money', value: (r) => r.running, muted: true },
        ],
        total: ['Total', now.income, now.expenses, now.net, now.savingsRate, null],
      })]}
    >
      <Card>
        <Figures legend={<Segmented size="sm" label="Show" value={view} onChange={setView} options={[{ value: 'rate', label: 'Savings rate' }, { value: 'amount', label: 'Amount kept' }]} />}>
          <Figure label="Savings rate" value={now.savingsRate === null ? 'No income' : pct(now.savingsRate, 1)} sub={<Delta unit="points" now={now.savingsRate} before={prev?.savingsRate} />} />
          <Figure label="Kept" value={now.net} tone="auto" sub={<Delta now={now.net} before={prev?.net} />} />
          {best && rated.length > 1 && <Figure label="Best month" value={pct(best.savingsRate!, 1)} sub={best.title} />}
        </Figures>
        {view === 'rate' && rated.length > 1 ? (
          <LineChart
            label="Savings rate by month" height={320} smooth={false} zero formatValue={(v) => `${v.toFixed(1)}%`.replace('-', '−')} formatAxis={(v) => `${v}%`.replace('-', '−')} formatDate={(d) => fmtMonth(monthOf(d))}
            series={[{ key: 'rate', name: 'Savings rate', color: 'var(--accent)', area: true, endDot: true, points: rated.map((r) => ({ date: monthStart(r.key), value: r.savingsRate! * 100 })) }]}
            reference={now.savingsRate === null ? undefined : { value: now.savingsRate * 100, label: 'Whole period', color: 'var(--text-3)' }}
          />
        ) : (
          <BarChart label="Amount kept by month" height={320} hideValues={hide} onSelect={(r) => navigate(ctx.drill({ from: r.from, to: r.to }))} data={rows.map((r) => ({ ...r, values: { kept: r.net } }))} series={[{ key: 'kept', name: 'Kept', color: INCOME.color }]} />
        )}
      </Card>
    </Report>
  )
}

const METRICS = { expenses: 'Expenses', income: 'Income', net: 'Kept' }
export function YearOverYear({ ctx }: { ctx: ReportContext }) {
  const { data, span, filter, compare } = ctx
  const hide = usePrivacy()
  const [metric, setMetric] = useState<keyof typeof METRICS>('expenses')
  const { yoy, cats } = useMemo(() => {
    const yoy = yearOverYear(data, span, filter.accountIds, compare.first)
    const rows = yoy.rows.filter((r) => r.previous)
    const type = metric === 'income' ? 'income' : 'expense'
    const spans = rows.length ? { now: { from: rows[0].now.from, to: rows[rows.length - 1].now.to }, before: { from: rows[0].before.from, to: rows[rows.length - 1].before.to } } : null
    const of = (s: Span) => byCategory(data, { ...s, accountIds: filter.accountIds }, type)
    return { yoy, cats: spans && { type, ...spans, rows: categoryChanges(of(spans.now), of(spans.before)) } }
  }, [data, span, filter, compare.first, metric])
  const icons = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories])
  const { matched, rows } = yoy
  const good = metric === 'expenses' ? 'down' : 'up'
  const get = (s: Summary | null) => s && s[metric]
  const name = METRICS[metric]
  const whole = rows.length === matched.months
  const change = (now: number, before: number | null) => (before ? (now - before) / Math.abs(before) : null)
  return (
    <Report
      ctx={ctx} id="year-over-year" title="Year over year" subtitle={`${fmtSpan(yoy.span)}, beside the same months a year earlier`} empty={rows.some((r) => r.current.income || r.current.expenses) ? undefined : <NoActivity />}
      note={matched.months === 0
        ? 'There is no history from a year earlier yet, so only this period is shown.'
        : `${yoy.capped ? 'Showing the last 12 months of your range. ' : ''}${whole ? 'Every month has history from a year earlier.' : `Totals compare the ${matched.months} of ${rows.length} months that have history from a year earlier.`}`}
      tables={[
        defineTable<YearRow>({
          id: `months-${metric}`, title: `${name} by month`, rows: [...rows].reverse(), rowKey: (r) => r.month, link: (r) => ctx.drill({ ...r.now, type: metric === 'net' ? null : metric === 'income' ? 'income' : 'expense' }),
          columns: [
            { key: 'month', label: 'Month', value: (r) => (r.now.to < monthEnd(r.month) && r.now.to === ctx.today ? `${fmtMonth(r.month)} so far` : fmtMonth(r.month)) },
            { key: 'now', label: 'This period', kind: 'money', value: (r) => get(r.current) },
            { key: 'before', label: 'Year earlier', kind: 'money', value: (r) => get(r.previous), muted: true },
            { key: 'change', label: 'Change', kind: 'money', sign: 'always', value: (r) => (r.previous ? get(r.current)! - get(r.previous)! : null) },
            { key: 'percent', label: 'Change %', kind: 'percent', sign: 'always', value: (r) => (r.previous ? change(get(r.current)!, get(r.previous)) : null), muted: true },
          ],
        }),
        ...(cats ? [defineTable<CategoryChange>({
          id: `categories-${cats.type}`, title: cats.type === 'income' ? 'Income changes by category' : 'Spending changes by category', rows: cats.rows, rowKey: (r) => categoryParam(r.categoryId),
          link: (r) => ctx.drill({ ...cats.now, category: categoryParam(r.categoryId), type: cats.type }),
          columns: [
            { key: 'category', label: 'Category', value: (r) => r.name, cell: (r) => <span className="row"><CategoryIcon category={icons.get(r.categoryId ?? '')} size="sm" />{r.name}</span> },
            { key: 'now', label: 'This period', kind: 'money', value: (r) => r.now },
            { key: 'before', label: 'Year earlier', kind: 'money', value: (r) => r.before, muted: true },
            { key: 'change', label: 'Change', kind: 'money', sign: 'always', value: (r) => r.change },
          ],
          note: `${fmtSpan(cats.now)}, compared with ${fmtSpan(cats.before)}.`,
        })] : []),
      ]}
    >
      <Card>
        <div className="rp-chart-head">
          <Segmented size="sm" label="Compare" value={metric} onChange={setMetric} options={[{ value: 'expenses', label: 'Expenses' }, { value: 'income', label: 'Income' }, { value: 'net', label: 'Kept' }]} />
          <Legend items={[{ key: 'now', label: 'This period', color: 'var(--accent)' }, { key: 'before', label: 'Year earlier', color: 'var(--border-strong)' }]} />
        </div>
        {matched.months > 0 && (
          <Figures>
            <Figure label="This period" value={matched.now[metric]} sub={<Delta now={matched.now[metric]} before={matched.before[metric]} good={good} text="vs a year earlier" />} />
            <Figure label="Year earlier" value={matched.before[metric]} />
          </Figures>
        )}
        <BarChart
          label={`${name} by month, beside a year earlier`} height={320} hideValues={hide} onSelect={(d) => navigate(ctx.drill({ ...d.now }))}
          data={rows.map((r) => ({ key: r.month, now: r.now, label: fmtMonth(r.month).slice(0, 3), title: fmtMonth(r.month), values: { before: get(r.previous) ?? 0, now: get(r.current) ?? 0 } }))}
          series={[{ key: 'before', name: 'Year earlier', color: 'var(--border-strong)' }, { key: 'now', name: 'This period', color: 'var(--accent)' }]}
        />
      </Card>
    </Report>
  )
}

export function CashFlow({ ctx }: { ctx: ReportContext }) {
  const { data, span, before, accountId } = ctx
  const hide = usePrivacy()
  const weekStart = data.settings.weekStart
  const { unit, now, prev } = useMemo(() => {
    const b = buckets(span, weekStart)
    return { unit: b.unit, now: cashFlowReport(data, span, b.list, accountId), prev: before && cashFlowReport(data, { from: before.from!, to: before.to! }, [], accountId) }
  }, [data, span, before, weekStart, accountId])
  type Period = (typeof now.periods)[number]
  return (
    <Report
      ctx={ctx} id="cash-flow" title="Cash flow" empty={now.flows.length ? undefined : <NoActivity />}
      note={<><CompareNote compare={ctx.compare} /> Counts money entering or leaving {accountId ? 'this account' : 'checking, savings and cash, including card and loan payments. Moves between those accounts cancel out'}.</>}
      tables={[
        defineTable<Period>({
          id: 'periods', title: `By ${unit.toLowerCase()}`, rows: [...now.periods].reverse(), rowKey: (r) => r.key, link: (r) => ctx.drill({ from: r.from, to: r.to }),
          columns: [
            { key: 'period', label: unit, value: (r) => r.title },
            { key: 'in', label: 'Money in', kind: 'money', value: (r) => r.moneyIn },
            { key: 'out', label: 'Money out', kind: 'money', value: (r) => r.moneyOut },
            { key: 'net', label: 'Net', kind: 'money', tone: 'auto', value: (r) => r.net },
            { key: 'balance', label: 'Balance after', kind: 'money', value: (r) => r.balance, muted: true },
          ],
          total: ['Total', now.moneyIn, now.moneyOut, now.moneyIn - now.moneyOut, now.closing],
        }),
        defineTable<CashFlowLine>({
          id: 'sources', title: 'Where it came from and went', rows: now.flows, rowKey: (f) => f.key,
          columns: [
            { key: 'label', label: 'Kind', value: (f) => f.label },
            { key: 'direction', label: 'Direction', value: (f) => (f.direction === 'in' ? 'In' : 'Out'), muted: true },
            { key: 'count', label: 'Movements', kind: 'number', value: (f) => f.count, muted: true },
            { key: 'amount', label: 'Amount', kind: 'money', value: (f) => f.amount },
          ],
        }),
      ]}
    >
      <Card>
        <Figures legend={<Legend items={[{ ...INCOME, label: 'Money in' }, { ...EXPENSES, label: 'Money out' }]} />}>
          <Figure label="Started with" value={now.opening} sub={now.tracked ? <TrackedNote value={now.tracked}>, not money in</TrackedNote> : undefined} />
          <Figure label="Money in" value={now.moneyIn} sub={<Delta now={now.moneyIn} before={prev?.moneyIn} />} />
          <Figure label="Money out" value={now.moneyOut} sub={<Delta now={now.moneyOut} before={prev?.moneyOut} good="down" />} />
          <Figure label="Ended with" value={now.closing} sub={<><Money value={now.closing - now.opening - now.tracked} precision="whole" tone="auto" sign="always" /> overall</>} />
        </Figures>
        <BarChart
          label={`Money in and out by ${unit.toLowerCase()}`} height={320} hideValues={hide} onSelect={(r) => navigate(ctx.drill({ from: r.from, to: r.to }))}
          data={now.periods.map((r) => ({ ...r, values: { in: r.moneyIn, out: r.moneyOut } }))}
          series={[{ key: 'in', name: 'Money in', color: INCOME.color }, { key: 'out', name: 'Money out', color: EXPENSES.color }]}
        />
      </Card>
    </Report>
  )
}

export function NetWorthGrowth({ ctx }: { ctx: ReportContext }) {
  const { data, span, accountId, compare } = ctx
  const hide = usePrivacy()
  const r = useMemo(() => {
    const scoped = accountId ? { ...data, accounts: data.accounts.filter((a) => a.id === accountId) } : data
    const report = netWorthReport(data, span, accountId)
    const from = report.start.date
    const earlier = compare.status === 'full' ? netWorthReport(data, compare, accountId) : null
    return { ...report, points: netWorthSeries(scoped, from < span.to ? from : span.to, span.to, stepFor(span)), earlier: earlier && earlier.change.change }
  }, [data, span, accountId, compare])
  const { change, tracked, estimated } = r.change
  const single = !!accountId
  const line = (key: 'net' | 'assets' | 'liabilities') => r.points.map((p) => ({ date: p.date, value: p[key], estimated: p.estimated }))
  return (
    <Report
      ctx={ctx} id="net-worth" title={single ? `Balance of ${ctx.account!.name}` : 'Net worth growth'} note={<CompareNote compare={compare} what={single ? 'history in this account' : 'history'} />}
      empty={data.accounts.length ? undefined : <EmptyState title="Add an account first" action={<Button variant="primary" onClick={() => navigate(href('accounts'))}>Open accounts</Button>}>Net worth is everything you own minus everything you owe.</EmptyState>}
      tables={[
        defineTable<(typeof r.months)[number]>({
          id: 'months', title: 'By month', rows: [...r.months].reverse(), rowKey: (m) => m.key, link: (m) => ctx.drill({ from: m.from, to: m.to }),
          columns: [
            { key: 'month', label: 'Month', value: (m) => m.title },
            { key: 'assets', label: 'You own', kind: 'money', value: (m) => m.assets, muted: true },
            { key: 'liabilities', label: 'You owe', kind: 'money', value: (m) => m.liabilities, muted: true },
            { key: 'net', label: single ? 'Balance' : 'Net worth', kind: 'money', value: (m) => m.net },
            ...(tracked ? [{ key: 'tracked', label: 'Newly tracked', kind: 'money' as const, value: (m: (typeof r.months)[number]) => m.tracked || null, muted: true }] : []),
            { key: 'change', label: 'Change', kind: 'money', tone: 'auto', sign: 'always', value: (m) => m.change },
          ],
        }),
        ...(single ? [] : [defineTable<(typeof r.accounts)[number]>({
          id: 'accounts', title: 'What changed', rows: r.accounts, rowKey: (a) => a.account.id, link: (a) => href('accounts', [a.account.id]),
          columns: [
            { key: 'account', label: 'Account', value: (a) => a.account.name, cell: (a) => <span className="row"><AccountIcon account={a.account} size="sm" /><span className="truncate">{a.account.name}</span></span> },
            { key: 'start', label: 'Start', kind: 'money', value: (a) => a.start, muted: true },
            { key: 'end', label: 'End', kind: 'money', value: (a) => a.end },
            ...(tracked ? [{ key: 'tracked', label: 'Newly tracked', kind: 'money' as const, value: (a: (typeof r.accounts)[number]) => a.tracked || null, muted: true }] : []),
            { key: 'change', label: 'Change', kind: 'money', tone: 'auto', sign: 'always', value: (a) => a.change },
          ],
          total: ['Total', r.start.net, r.end.net, ...(tracked ? [tracked] : []), change],
        })]),
      ]}
    >
      <Card>
        <Figures legend={!single && <Legend items={[{ key: 'net', label: 'Net worth', color: 'var(--accent)', shape: 'line' }, { key: 'assets', label: 'You own', color: 'var(--info)', shape: 'dashed' }, { key: 'liabilities', label: 'You owe', color: 'var(--expense)', shape: 'dashed' }]} />}>
          <Figure label={single ? 'Balance' : 'Net worth'} value={r.end.net} sub="at the end of the period" />
          <Figure label="Change" value={change} tone="auto" sub={tracked ? <TrackedNote value={tracked}>, not counted as a change</TrackedNote> : r.start.net > 0 ? `${estimated ? 'Estimated, ' : ''}${change > 0 ? '+' : ''}${pct(change / r.start.net, 1)} since the start` : undefined} />
          {r.earlier !== null && <Figure label="Change in the earlier period" value={r.earlier} sub={<Delta now={change} before={r.earlier} text="difference" />} />}
        </Figures>
        <LineChart
          label={single ? 'Balance over time' : 'Net worth over time'} height={340} hideValues={hide}
          series={[
            { key: 'net', name: single ? 'Balance' : 'Net worth', color: 'var(--accent)', area: true, endDot: true, points: line('net') },
            ...(single ? [] : [
              { key: 'assets', name: 'You own', color: 'var(--info)', dashed: true, points: line('assets') },
              { key: 'liabilities', name: 'You owe', color: 'var(--expense)', dashed: true, points: line('liabilities') },
            ]),
          ]}
        />
        {r.points.some((p) => p.estimated) && <EstimateNote />}
      </Card>
    </Report>
  )
}

export function Investments({ ctx }: { ctx: ReportContext }) {
  const { data, span, accountId, compare } = ctx
  const hide = usePrivacy()
  const r = useMemo(() => {
    const at = portfolio(data, span.to, accountId)
    const result = investmentReturn(data, span.from, span.to, accountId)
    const series = investmentSeries(data, result.from > span.from ? result.from : addDays(span.from, -1), span.to, stepFor(span), accountId)
    return {
      at, result, series, months: investmentMonths(data, span, accountId),
      earlier: compare.status === 'full' ? investmentReturn(data, compare.from, compare.to, accountId) : null,
      holdings: at.positions.filter((p) => p.shares || p.realised).sort((x, y) => y.value - x.value),
    }
  }, [data, span, accountId, compare])
  const { at, result } = r
  const added = r.months.reduce((s, m) => s + m.added, 0)
  const any = data.accounts.some((a) => a.kind === 'investment')
  return (
    <Report
      ctx={ctx} id="investments" title="Investments" note={<><CompareNote compare={compare} what="investment history" /> {result.label}. Prices are the ones you entered or imported.</>}
      empty={any && (at.total || r.series.some((p) => p.value)) ? undefined : (
        <EmptyState title={any ? 'Nothing invested in this period' : 'No investment accounts yet'} action={<Button onClick={() => navigate(href('investments'))}>Open investments</Button>}>
          {any ? 'Choose a later date range or another account.' : 'Add an investment account to follow its value and return.'}
        </EmptyState>
      )}
      tables={[
        defineTable<(typeof r.holdings)[number]>({
          id: 'holdings', title: 'Holdings at the end of the period', rows: r.holdings, rowKey: (p) => p.holding.id, link: () => href('investments'), empty: 'No holdings, only cash',
          columns: [
            { key: 'holding', label: 'Holding', value: (p) => (p.holding.symbol ? `${p.holding.symbol} ${p.holding.name}` : p.holding.name), cell: (p) => <>{p.holding.symbol || p.holding.name}{p.holding.symbol && <span className="hint truncate">{p.holding.name}</span>}</> },
            { key: 'shares', label: 'Shares', kind: 'number', value: (p) => p.shares, muted: true },
            { key: 'cost', label: 'Average cost', kind: 'money', value: (p) => (p.shares && p.basis !== 'unknown' ? p.averageCost : null), muted: true },
            { key: 'price', label: 'Price', kind: 'money', value: (p) => (p.shares ? p.price : null), muted: true },
            { key: 'value', label: 'Value', kind: 'money', value: (p) => p.value },
            { key: 'gain', label: 'Gain', kind: 'money', tone: 'auto', sign: 'always', value: (p) => (p.shares && p.basis === 'unknown' ? null : p.unrealised) },
            { key: 'ratio', label: 'Gain %', kind: 'percent', sign: 'always', value: (p) => p.unrealisedRatio, muted: true },
            { key: 'realised', label: 'Realised', kind: 'money', tone: 'auto', value: (p) => p.realised || null },
          ],
          total: ['Total', null, null, null, at.holdingsValue, at.unrealised, at.costBasis > 0 ? at.unrealised / at.costBasis : null, at.realised || null],
          note: at.cash || at.basis !== 'known' ? <>{at.cash ? <>Plus <Money value={at.cash} /> in uninvested cash. </> : ''}{at.basis !== 'known' && 'Gains leave out shares whose cost is not known.'}</> : undefined,
        }),
        defineTable<(typeof r.months)[number]>({
          id: 'months', title: 'By month', rows: [...r.months].reverse(), rowKey: (m) => m.key, link: (m) => ctx.drill({ from: m.from, to: m.to, type: 'transfer' }),
          columns: [
            { key: 'month', label: 'Month', value: (m) => m.title },
            { key: 'added', label: result.tracked ? 'Added, withdrawn or newly tracked' : 'Added or withdrawn', kind: 'money', value: (m) => m.added, muted: true },
            { key: 'gain', label: 'Gain or loss', kind: 'money', tone: 'auto', sign: 'always', value: (m) => m.gain },
            { key: 'value', label: 'Value at end', kind: 'money', value: (m) => m.value },
          ],
          total: ['Total', added, result.gain, at.total],
        }),
      ]}
    >
      <Card>
        <Figures legend={<Legend items={[{ key: 'value', label: 'Value', color: 'var(--accent)', shape: 'line' }, { key: 'contributed', label: result.tracked ? 'Put in or newly tracked' : 'Net contributions', color: 'var(--text-3)', shape: 'dashed' }]} />}>
          <Figure label="Value" value={at.total} sub="at the end of the period" />
          <Figure
            label="Gain in this period" value={result.gain ?? 'Not known'} tone="auto"
            sub={result.gain === null ? (result.knownFrom ? `Prices are only known from ${fmtDate(result.knownFrom)}` : 'Prices at the start are not known') : result.tracked ? <TrackedNote value={result.tracked}>, not a gain</TrackedNote> : <Delta now={result.gain} before={r.earlier?.gain} />}
          />
          <Figure
            label="Return" value={result.ratio === null ? (result.unknown ? 'Not known' : 'Not available') : pct(result.ratio, 1)}
            sub={result.unknown === 'tracked' ? 'Some of it was first tracked during this period' : result.annualised !== null ? `${pct(result.annualised, 1)} a year` : <Delta unit="points" now={result.ratio} before={r.earlier?.ratio} />}
          />
        </Figures>
        <LineChart
          label="Investment value and contributions" height={320} hideValues={hide}
          series={[
            { key: 'value', name: 'Value', color: 'var(--accent)', area: true, endDot: true, points: r.series.map((p) => ({ date: p.date, value: p.value, estimated: p.estimated })) },
            { key: 'contributed', name: result.tracked ? 'Put in or newly tracked' : 'Net contributions', color: 'var(--text-3)', dashed: true, points: r.series.map((p) => ({ date: p.date, value: p.contributed })) },
          ]}
        />
        {r.series.some((p) => p.estimated) && <EstimateNote />}
      </Card>
    </Report>
  )
}
