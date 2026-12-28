import { ArrowDownRight, ArrowUpRight, Check, ChevronRight, X } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { href, navigate, openTransaction, saveSettings } from '@/app'
import { BarChart, Donut, GoalScene, Legend, LineChart, ProgressRing, Sparkline } from '@/charts'
import { addDays, addMonths, addMonthsToMonth, fmtDay, fmtDate, fmtMonth, fmtMonthShort, fmtRelative, monthEnd, monthStart } from '@/core/dates'
import { money0 as whole, pct } from '@/core/money'
import { put, snapshot, useLedger } from '@/core/store'
import type { AccountKind, Cents, ISODate, ISOMonth, LedgerData, Transaction } from '@/core/types'
import { unattendedOpenings } from '@/data/opening'
import {
  balances, budgetOverview, byCategory, byMonth, compareTx, goalStatus, insights, investmentSeries, monthToDate,
  netWorthSeries, portfolio, postOccurrence, summary, trackedFrom, worthChange, type BudgetStatus, type Forecast, type Insight, type Summary,
} from '@/engine'
import {
  AccountIcon, Button, Card, CategoryIcon, EmptyState, Icon, IconButton, Masked, MerchantAvatar, Money, ProgressBar, Segmented,
  toast, toastUndo, usePrivacy,
} from '@/ui'
import { EstimateNote, TrackedNote } from '../accounts/shared'
import { billsDue, billsOfMonth, totalOf, type BillRow } from './bills'
import { monthFilter, monthName, monthReview } from './review'

export interface View {
  data: LedgerData
  today: ISODate
  month: ISOMonth
  /** Today, or the last day of a past month. */
  asOf: ISODate
  current: boolean
  overview: ReturnType<typeof budgetOverview>
  totals: Summary
  /** Three-month forecast; only for the current month. */
  outlook: Forecast | null
}
type Props = { view: View }

const go = (to: string) => () => navigate(to)
const asOfNote = (v: View) => (v.current ? null : <span>on {fmtDay(v.asOf)}</span>)

/** Moves focus to the row that takes the place of one just removed. */
const useRowFocus = () => {
  const list = useRef<HTMLUListElement>(null)
  const keep = (index: number) => {
    const card = list.current?.closest('.card')
    requestAnimationFrame(() => {
      const buttons = card?.querySelectorAll<HTMLElement>('[data-row-action]') ?? []
      const target = buttons[Math.min(index, buttons.length - 1)] ?? card?.querySelector<HTMLElement>('a, button')
      target?.focus({ preventScroll: true })
    })
  }
  return [list, keep] as const
}

/* Net worth */

const RANGES = ['1M', '3M', '6M', 'YTD', '1Y', 'All'] as const
type Range = (typeof RANGES)[number]
const MONTHS: Partial<Record<Range, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 }
const SPAN: Record<Range, string> = { '1M': 'month', '3M': '3 months', '6M': '6 months', YTD: '', '1Y': 'year', All: '' }

export function NetWorthWidget({ view }: Props) {
  const { data, asOf, current } = view
  const hidden = usePrivacy()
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
        <LineChart key={series.length ? 'data' : 'empty'} label="Net worth" height="fill" series={points} hideValues={hidden} emptyText={`No balances recorded by ${fmtDate(asOf)}`} /></div></div>
      {series.some((p) => p.estimated) && <EstimateNote />}
    </Card>
  )
}

/* Month summary */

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

/* Spending */

export function SpendingWidget({ view }: Props) {
  const { data, today, month, asOf, current, totals } = view
  const hidden = usePrivacy()
  const [active, setActive] = useState<string | null>(null)
  const items = useMemo(() => {
    const groups = byCategory(data, { from: monthStart(month), to: asOf }).filter((g) => g.amount)
    const colors = new Map(data.categories.map((c) => [c.id, c.color]))
    const top = groups.filter((g) => g.amount > 0).slice(0, groups.length > 6 ? 5 : 6)
    const rest = totals.expenses - top.reduce((s, g) => s + g.amount, 0)
    return [
      ...top.map((g) => ({ key: g.categoryId ?? 'none', label: g.name, value: g.amount, color: (g.categoryId && colors.get(g.categoryId)) || 'var(--text-3)' })),
      ...(rest ? [{ key: 'other', label: rest < 0 ? 'Refunds' : 'Other', value: rest, color: '#7d858c' }] : []),
    ]
  }, [data, month, asOf, totals.expenses])
  return (
    <Card className="dash-card" title="Spending" href={href('reports')}>
      {items.length ? (
        <div className="dash-spending">
          <Donut items={items} label={`Spending in ${monthName(month, today)}`} centerLabel="Total spent" total={totals.expenses} size={200} formatValue={whole} hideValues={hidden} activeKey={active} onActiveChange={setActive} />
          <Legend layout="list" items={items} formatValue={whole} hideValues={hidden} activeKey={active} onActiveChange={setActive} />
        </div>
      ) : (
        <EmptyState compact icon={<Icon name="chart-pie" size={20} />} title={current ? 'No spending yet this month' : `No spending in ${monthName(month, today)}`}
          action={current && data.accounts.length > 0 && <Button size="sm" onClick={() => openTransaction()}>Add transaction</Button>} />
      )}
    </Card>
  )
}

/* Budget */

const budgetNote = (b: BudgetStatus, current: boolean): ReactNode => {
  const amount = <Money value={b.left} sign="never" precision="whole" />
  if (b.state === 'over') return <span className="text-negative">{amount} over</span>
  if (b.budget.period === 'yearly') return <span className="text-3">{amount} left for the year</span>
  return <span className="text-3">{amount} {current ? 'left' : 'under'}</span>
}
const BAR = { over: 'negative', close: 'warning', 'on-track': 'accent' } as const

export function BudgetWidget({ view }: Props) {
  const { data, today, month, current, overview: { budgets, total } } = view
  const top = useMemo(() => [...budgets].sort((a, b) => Number(b.state === 'over') - Number(a.state === 'over') || b.used - a.used).slice(0, 5), [budgets])
  const categories = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories])
  if (!budgets.length)
    return (
      <Card className="dash-card" title="Budget" href={href('budgets')}>
        <EmptyState compact icon={<Icon name="piggy-bank" size={20} />} title={current ? 'No budget yet' : `No budget in ${monthName(month, today)}`} action={current && <Button size="sm" onClick={go(href('budgets'))}>Create a budget</Button>}>
          {current && 'Set a limit for a category to see how it is going.'}
        </EmptyState>
      </Card>
    )
  const over = total.left < 0
  return (
    <Card
      className="dash-card" title="Budget" href={href('budgets')}
      aside={<span className={over ? 'text-negative' : ''}><b className={over ? '' : 'dash-strong'}><Money value={total.left} sign="never" precision="whole" /></b> {over ? 'over' : current ? 'left' : 'under budget'}</span>}
    >
      <ProgressBar size="lg" label={current ? 'Budget used this month' : `Budget used in ${monthName(month, today)}`} value={total.limit > 0 ? total.used : over ? 1 : 0} tone={over ? 'negative' : 'accent'} pace={current ? total.elapsed : undefined} />
      <div className="between dash-planned"><span><Money value={total.spent} precision="whole" /> spent</span><span><Money value={total.limit} precision="whole" /> planned</span></div>
      <ul className="dash-list">
        {top.map((b) => (
          <li key={b.budget.id} className="dash-budget">
            <CategoryIcon category={categories.get(b.budget.categoryId)} />
            <div className="grow">
              <div className="between"><span className="truncate">{b.categoryName}</span><span className="dash-note">{budgetNote(b, current)}</span></div>
              <ProgressBar size="sm" label={`${b.categoryName} budget used`} value={b.state === 'over' ? 1 : b.used} tone={BAR[b.state]} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/* Bills */

const DAYS = 14
const SHOWN_BILLS = 5

export function BillsWidget({ view }: Props) {
  const { data, today, month, current } = view
  const [list, keepFocus] = useRowFocus()
  const rows = useMemo(() => (current ? billsDue(data, today, DAYS) : billsOfMonth(data, month)), [data, today, month, current])
  const name = monthName(month, today)
  const more = rows.length - SHOWN_BILLS

  const pay = (b: BillRow, index: number) => {
    const s = snapshot()
    const recurring = s.recurring.find((r) => r.id === b.recurring?.id)
    const posted = recurring && postOccurrence(s, recurring, b.date, { date: b.date < today ? b.date : today, status: 'cleared', createdAt: Date.now() })
    if (!posted) return void toast({ tone: 'info', message: `${b.name} was already recorded` })
    // A failed save is reported by the shell.
    void useLedger.getState().commit(`Mark ${b.name} as paid`, [put('transactions', posted.transaction), put('recurring', posted.recurring), ...unattendedOpenings(s, [posted.transaction], today)]).catch(() => undefined)
    toastUndo(`${b.name} marked as paid`)
    keepFocus(index)
  }
  const status = (b: BillRow) => {
    if (b.transaction) return <span className="hint">Paid {fmtDay(b.transaction.date)}</span>
    if (b.date < today) return <span className="hint dash-late">{current ? `Overdue, ${fmtRelative(b.date, today).toLowerCase()}` : `Not paid, was due ${fmtDay(b.date)}`}</span>
    return <span className="hint">{fmtRelative(b.date, today)}{b.recurring?.autopay && ', autopay'}</span>
  }

  return (
    <Card
      className="dash-card" title={current ? 'Upcoming bills' : `Bills in ${name}`} href={href('recurring')}
      aside={rows.length > 0 && <><b className="dash-strong"><Money value={totalOf(rows)} precision="whole" /></b> {current ? `in ${DAYS} days` : 'in total'}</>}
    >
      {rows.length ? (
        <>
          <ul className="dash-list" ref={list}>
            {rows.slice(0, SHOWN_BILLS).map((b, i) => {
              const body = (
                <>
                  <MerchantAvatar name={b.name} />
                  <span className="grow"><span className="dash-name truncate">{b.name}</span>{status(b)}</span>
                  <span className="strong"><Money value={b.amount} /></span>
                </>
              )
              return (
                <li key={b.key}>
                  {b.transaction
                    ? <button type="button" className="dash-row" onClick={() => openTransaction({ id: b.transaction!.id })}>{body}</button>
                    : <div className="dash-row">{body}</div>}
                  {b.recurring && <IconButton size="sm" variant="outline" className="dash-pay" data-row-action label={`Mark ${b.name} as paid`} icon={<Check size={15} />} onClick={() => pay(b, i)} />}
                </li>
              )
            })}
          </ul>
          {more > 0 && <a className="dash-more" href={href('recurring')}>{more} more {current ? `in the next ${DAYS} days` : `in ${name}`}</a>}
        </>
      ) : data.recurring.length || !current ? (
        <EmptyState compact icon={<Icon name="circle-check" size={20} />} title={current ? `Nothing due in the next ${DAYS} days` : `No bills in ${name}`} />
      ) : (
        <EmptyState compact icon={<Icon name="calendar-days" size={20} />} title="No bills set up" action={<Button size="sm" onClick={go(href('recurring'))}>Add a bill</Button>}>
          Add rent, utilities and subscriptions to see what is due.
        </EmptyState>
      )}
    </Card>
  )
}

/* Recent transactions */

const dayText = (d: ISODate, today: ISODate) => (d === today || d === addDays(today, -1) ? fmtRelative(d, today) : d.slice(0, 4) === today.slice(0, 4) ? fmtDay(d) : fmtDate(d))
const signed = (t: Transaction): Cents => (t.type === 'expense' ? -t.amount : t.amount)

export function RecentWidget({ view }: Props) {
  const { data, today, month, asOf, current } = view
  const rows = useMemo(() => {
    const from = current ? '' : monthStart(month)
    return data.transactions.filter((t) => t.date >= from && t.date <= asOf).sort((a, b) => compareTx(b, a)).slice(0, 7)
  }, [data, month, asOf, current])
  const categories = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories])
  const accounts = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name])), [data.accounts])
  const kind = (t: Transaction) => {
    if (t.type === 'transfer') return `Transfer to ${accounts.get(t.toAccountId ?? '') ?? 'another account'}`
    if (t.splits?.length) return `Split in ${t.splits.length}`
    return (t.categoryId && categories.get(t.categoryId)?.name) || 'Uncategorised'
  }
  return (
    <Card className="dash-card" title={current ? 'Recent transactions' : `Last transactions in ${monthName(month, today)}`} href={href('transactions')}>
      {rows.length ? (
        <ul className="dash-list">
          {rows.map((t) => (
            <li key={t.id}>
              <button type="button" className="dash-row" onClick={() => openTransaction({ id: t.id })}>
                <MerchantAvatar name={t.payee || kind(t)} />
                <span className="grow"><span className="dash-name truncate">{t.payee || 'No merchant'}</span><span className="hint truncate">{kind(t)}, {dayText(t.date, today)}</span></span>
                <span className="strong">{t.type === 'transfer' ? <Money value={t.amount} /> : <Money value={signed(t)} tone="income" sign="always" />}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact icon={<Icon name="receipt-text" size={20} />} title={current ? 'No transactions yet' : `No transactions in ${monthName(month, today)}`}
          action={current && data.accounts.length > 0 && <Button size="sm" onClick={() => openTransaction()}>Add transaction</Button>} />
      )}
    </Card>
  )
}

/* Insights */

const TONE = { critical: 'negative', warning: 'warning', positive: 'positive', neutral: 'info' } as const
const INSIGHT_ICON: [string, string][] = [
  ['budget', 'piggy-bank'], ['spike', 'trending-up'], ['review-rise', 'trending-up'], ['spending-down', 'trending-down'], ['savings-rate', 'percent'],
  ['review-saved', 'percent'], ['review-budget', 'piggy-bank'], ['price-rise', 'receipt'], ['large', 'shopping-bag'], ['review-largest', 'shopping-bag'],
  ['low', 'wallet'], ['idle', 'coins'], ['goal', 'target'],
]
const insightIcon = (id: string) => INSIGHT_ICON.find(([k]) => id.startsWith(k))?.[1] ?? 'lightbulb'

export function InsightsWidget({ view }: Props) {
  const { data, today, month, current, overview, outlook } = view
  const [list, keepFocus] = useRowFocus()
  const found = useMemo(
    () => (current ? insights(data, today, { forecast: outlook ?? undefined }) : monthReview(data, month, today, overview.budgets)),
    [data, today, month, current, overview, outlook],
  )
  const dismiss = (n: Insight, index: number) => {
    const dismissed = () => useLedger.getState().settings.dismissed
    saveSettings({ dismissed: [...dismissed(), n.id].slice(-500) })
    toast({ id: 'insight', message: 'Insight dismissed', action: { label: 'Undo', onClick: () => saveSettings({ dismissed: dismissed().filter((id) => id !== n.id) }) } })
    keepFocus(index)
  }
  return (
    <Card className="dash-card" title={current ? 'Insights' : `${monthName(month, today)} in review`} href={href('reports')}>
      {found.length ? (
        <ul className="dash-list dash-insights" ref={list}>
          {found.slice(0, 4).map((n, i) => (
            <li key={n.id}>
              <span className={`tile tile-md tone-${TONE[n.tone]}`} aria-hidden><Icon name={insightIcon(n.id)} size={17} /></span>
              <div className="grow"><a href={n.route}><Masked>{n.title}</Masked></a><p><Masked>{n.body}</Masked></p></div>
              <IconButton size="sm" data-row-action label={`Dismiss: ${n.title}`} icon={<X size={15} />} onClick={() => dismiss(n, i)} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact icon={<Icon name="lightbulb" size={20} />} title={current ? 'Nothing needs your attention' : 'Nothing to review'}>
          {current ? 'Trends, price rises and budget warnings show up here.' : `There are no findings for ${monthName(month, today)}.`}
        </EmptyState>
      )}
    </Card>
  )
}

/* Goals */

export function GoalsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const goals = useMemo(
    () => data.goals.filter((g) => !g.archived && (current || g.startDate <= asOf)).sort((a, b) => a.order - b.order).map((g) => goalStatus(g, asOf)),
    [data, asOf, current],
  )
  return (
    <Card className="dash-card" title="Savings goals" href={href('goals')} aside={goals.length > 0 && asOfNote(view)}>
      {goals.length ? (
        <>
          <ul className="dash-list dash-goals">
            {goals.slice(0, 5).map(({ goal: g, saved, progress }) => (
              <li key={g.id}>
                <a className="dash-row" href={href('goals')}>
                  <span className="dash-thumb"><GoalScene scene={g.scene} /></span>
                  <span className="grow"><span className="dash-name">{g.name}</span><span className="hint"><Money value={saved} precision="compact" /> of <Money value={g.target} precision="compact" /></span></span>
                  <ProgressRing value={progress} label={`${g.name} progress`} size={38} />
                </a>
              </li>
            ))}
          </ul>
          {goals.length > 5 && <a className="dash-more" href={href('goals')}>{goals.length - 5} more</a>}
        </>
      ) : (
        <EmptyState compact icon={<Icon name="target" size={20} />} title={current ? 'No goals yet' : `No goals by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('goals'))}>Create a goal</Button>}>
          {current && 'Save towards a trip, a car or a cushion.'}
        </EmptyState>
      )}
    </Card>
  )
}

/* Accounts */

const KIND: Record<AccountKind, string> = {
  checking: 'Checking', savings: 'Savings', cash: 'Cash', credit: 'Credit card', investment: 'Investments', loan: 'Loan', asset: 'Asset',
}

export function AccountsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const rows = useMemo(() => {
    const value = balances(data, asOf)
    return data.accounts.filter((a) => !a.archived && a.openingDate <= asOf).sort((a, b) => a.order - b.order).map((a) => ({ a, value: value[a.id] }))
  }, [data, asOf])
  return (
    <Card className="dash-card" title="Accounts" href={href('accounts')} aside={rows.length > 0 && asOfNote(view)}>
      {rows.length ? (
        <>
          <ul className="dash-list">
            {rows.slice(0, 6).map(({ a, value }) => (
              <li key={a.id}>
                <a className="dash-row" href={href('accounts', a.id)}>
                  <AccountIcon account={a} />
                  <span className="grow"><span className="dash-name truncate">{a.name}</span><span className="hint truncate">{KIND[a.kind]}</span></span>
                  <span className="strong"><Money value={value} /></span>
                </a>
              </li>
            ))}
          </ul>
          {rows.length > 6 && <a className="dash-more" href={href('accounts')}>{rows.length - 6} more</a>}
        </>
      ) : (
        <EmptyState compact icon={<Icon name="landmark" size={20} />} title={current ? 'No accounts yet' : `No accounts by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('accounts'))}>Add an account</Button>} />
      )}
    </Card>
  )
}

/* Cash flow: a forecast for the current month, a look back for past ones */

const FLOW_SERIES = [{ key: 'income' as const, name: 'Income', color: 'var(--income)' }, { key: 'expenses' as const, name: 'Expenses', color: 'var(--expense)' }]

export function CashFlowWidget({ view }: Props) {
  const { data, today, month, current, outlook } = view
  const hidden = usePrivacy()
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
        <div className="dash-fill is-short"><div><BarChart label="Income and expenses by month" height="fill" data={past} series={FLOW_SERIES} highlight={month} hideValues={hidden} /></div></div>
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
          <div className="dash-fill is-short"><div><LineChart label="Expected cash" height="fill" series={line} hideValues={hidden} /></div></div>
        </>
      ) : (
        <EmptyState compact icon={<Icon name="chart-line" size={20} />} title="No cash accounts yet" action={<Button size="sm" onClick={go(href('accounts'))}>Add an account</Button>}>Add a checking or savings account to see a forecast.</EmptyState>
      )}
    </Card>
  )
}

/* Investments */

export function InvestmentsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const hidden = usePrivacy()
  const folio = useMemo(() => portfolio(data, asOf), [data, asOf])
  const trend = useMemo(() => investmentSeries(data, addMonths(asOf, -6), asOf, 'week'), [data, asOf])
  const guessed = trend.map((p) => !!p.estimated)
  const top = useMemo(() => folio.positions.filter((p) => p.value > 0).sort((a, b) => b.value - a.value).slice(0, 4), [folio])
  if (!folio.total && !top.length)
    return (
      <Card className="dash-card" title="Investments" href={href('investments')}>
        <EmptyState compact icon={<Icon name="trending-up" size={20} />} title={current ? 'No investments yet' : `No investments by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('investments'))}>Add investments</Button>} />
      </Card>
    )
  return (
    <Card className="dash-card" title="Investments" href={href('investments')} aside={asOfNote(view)}>
      <div className="dash-invest">
        <div>
          <span className="figure figure-lg"><Money value={folio.total} /></span>
          <span className="hint">
            {folio.basis === 'unknown' ? 'Gain unknown, no costs entered' : <><Money value={folio.unrealised} tone="auto" sign="always" precision="whole" />{folio.costBasis > 0 && ` (${pct(folio.unrealised / folio.costBasis, 1)})`} unrealised{folio.basis === 'partial' && ', where the cost is known'}</>}
          </span>
        </div>
        <Sparkline values={trend.map((p) => p.value)} estimated={guessed} label="Portfolio value over 6 months" height={48} hideValues={hidden} />
      </div>
      {guessed.includes(true) && <EstimateNote />}
      <ul className="dash-list">
        {top.map((p) => (
          <li key={p.holding.id}>
            <a className="dash-row" href={href('investments')}>
              <MerchantAvatar name={p.holding.symbol || p.holding.name} color={p.holding.color} />
              <span className="grow"><span className="dash-name truncate">{p.holding.name || p.holding.symbol}</span><span className="hint truncate">{pct(folio.total ? p.value / folio.total : 0)} of portfolio</span></span>
              <span className="strong"><Money value={p.value} precision="whole" /></span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}
