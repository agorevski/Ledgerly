import { useMemo, useState } from 'react'
import { href, navigate } from '@/app'
import { BarChart, DayHeatmap, Donut, Legend, YearHeatmap } from '@/charts'
import { diffDays, fmtMonth, monthOf, monthRange } from '@/core/dates'
import { pct } from '@/core/money'
import { byCategory, byDay, byMerchant, isFinished, lines, monthlyEquivalent, recurringTotals, summary, type Line } from '@/engine'
import { Badge, Button, CategoryIcon, EmptyState, MerchantAvatar, Segmented, usePrivacy, Card } from '@/ui'
import { buckets, elapsedDays, subscriptionCharges, summariseBuckets, weekdayPattern, type BucketSummary } from '@/engine'
import { categoryParam, CompareNote, defineTable, Delta, Figure, Figures, NoActivity, RankedBars, Report, type ReportContext } from './parts'

export const INCOME = { key: 'income', label: 'Income', color: 'var(--income)' }
export const EXPENSES = { key: 'expenses', label: 'Expenses', color: 'var(--expense)' }

export function IncomeExpenses({ ctx }: { ctx: ReportContext }) {
  const { data, filter, before, span, compare } = ctx
  const hide = usePrivacy()
  const weekStart = data.settings.weekStart
  const { unit, rows, now, prev } = useMemo(() => {
    const b = buckets(span, weekStart)
    return { unit: b.unit, rows: summariseBuckets(data, filter, b.list), now: summary(data, filter), prev: before && summary(data, before) }
  }, [data, filter, before, span, weekStart])
  const open = (r: BucketSummary) => ctx.drill({ from: r.from, to: r.to })
  const table = defineTable<BucketSummary>({
    id: 'periods', title: `By ${unit.toLowerCase()}`, rows: [...rows].reverse(), rowKey: (r) => r.key, link: open,
    columns: [
      { key: 'period', label: unit, value: (r) => r.title },
      { key: 'income', label: 'Income', kind: 'money', value: (r) => r.income },
      { key: 'expenses', label: 'Expenses', kind: 'money', value: (r) => r.expenses },
      { key: 'kept', label: 'Kept', kind: 'money', tone: 'auto', value: (r) => r.net },
      { key: 'rate', label: 'Savings rate', kind: 'percent', value: (r) => r.savingsRate },
    ],
    total: ['Total', now.income, now.expenses, now.net, now.savingsRate],
  })
  return (
    <Report ctx={ctx} id="income-expenses" title="Income and expenses" note={<CompareNote compare={compare} />} tables={[table]} empty={now.income || now.expenses ? undefined : <NoActivity />}>
      <Card>
        <Figures legend={<Legend items={[INCOME, EXPENSES]} />}>
          <Figure label="Income" value={now.income} sub={<Delta now={now.income} before={prev?.income} />} />
          <Figure label="Expenses" value={now.expenses} sub={<Delta now={now.expenses} before={prev?.expenses} good="down" />} />
          <Figure label="Kept" value={now.net} tone="auto" sub={now.savingsRate === null ? 'No income to compare with' : `${pct(now.savingsRate, 1)} of income`} />
        </Figures>
        <BarChart
          label={`Income and expenses by ${unit.toLowerCase()}`} height={360} hideValues={hide} onSelect={(d) => navigate(open(d))}
          data={rows.map((r) => ({ ...r, values: { income: r.income, expenses: r.expenses } }))}
          series={[{ key: 'income', name: 'Income', color: INCOME.color }, { key: 'expenses', name: 'Expenses', color: EXPENSES.color }]}
        />
      </Card>
    </Report>
  )
}

function TypeSwitch({ value, onChange }: { value: Line['type']; onChange: (v: Line['type']) => void }) {
  return <Segmented size="sm" label="Show" value={value} onChange={onChange} options={[{ value: 'expense', label: 'Spending' }, { value: 'income', label: 'Income' }]} />
}

const OTHER = '#88868f'
export function ByCategory({ ctx }: { ctx: ReportContext }) {
  const { data, filter, before } = ctx
  const hide = usePrivacy()
  const [type, setType] = useState<Line['type']>('expense')
  const [active, setActive] = useState<string | null>(null)
  const { rows, prev, cats, total } = useMemo(() => {
    const rows = byCategory(data, filter, type)
    return {
      rows, total: rows.reduce((s, r) => s + r.amount, 0), cats: new Map(data.categories.map((c) => [c.id, c])),
      prev: before && new Map(byCategory(data, before, type).map((r) => [r.categoryId, r.amount])),
    }
  }, [data, filter, before, type])
  const open = (id: string | null) => ctx.drill({ category: categoryParam(id), type })
  const positive = rows.filter((r) => r.amount > 0)
  const top = positive.slice(0, positive.length > 9 ? 8 : 9)
  const rest = positive.slice(top.length)
  const items = [
    ...top.map((r) => ({ key: categoryParam(r.categoryId), label: r.name, value: r.amount, color: cats.get(r.categoryId ?? '')?.color ?? OTHER, share: r.share, href: open(r.categoryId) as string | null })),
    ...(rest.length ? [{ key: 'rest', label: `${rest.length} smaller categories`, value: rest.reduce((s, r) => s + r.amount, 0), color: 'var(--border-strong)', share: rest.reduce((s, r) => s + r.share, 0), href: null }] : []),
  ]
  const previousTotal = prev && [...prev.values()].reduce((s, v) => s + v, 0)
  const table = defineTable<(typeof rows)[number]>({
    id: type === 'expense' ? 'spending' : 'income', title: 'Categories', rows, rowKey: (r) => categoryParam(r.categoryId), link: (r) => open(r.categoryId),
    columns: [
      { key: 'category', label: 'Category', value: (r) => r.name, cell: (r) => <span className="row"><CategoryIcon category={cats.get(r.categoryId ?? '')} size="sm" />{r.name}</span> },
      { key: 'amount', label: 'Amount', kind: 'money', value: (r) => r.amount },
      { key: 'share', label: 'Share', kind: 'percent', value: (r) => r.share, muted: true },
      { key: 'count', label: 'Transactions', kind: 'number', value: (r) => r.count, muted: true },
      ...(prev ? [{ key: 'change', label: 'Change', kind: 'money' as const, sign: 'always' as const, muted: true, value: (r: (typeof rows)[number]) => r.amount - (prev.get(r.categoryId) ?? 0) }] : []),
    ],
    total: ['Total', total, null, null, ...(prev ? [total - (previousTotal ?? 0)] : [])],
  })
  return (
    <Report
      ctx={ctx} id="by-category" title={type === 'expense' ? 'Spending by category' : 'Income by category'} note={<CompareNote compare={ctx.compare} />} tables={rows.length ? [table] : []}
      empty={ctx.data.transactions.length ? undefined : <NoActivity />}
    >
      <Card>
        <div className="rp-chart-head">
          <TypeSwitch value={type} onChange={setType} />
          <span className="stat-sub"><Delta now={total} before={previousTotal} good={type === 'expense' ? 'down' : 'up'} /></span>
        </div>
        {rows.length ? (
          <div className="rp-split">
            <Donut items={items} label="Share by category" size={260} hideValues={hide} centerLabel={type === 'expense' ? 'Spent' : 'Received'} total={total} activeKey={active} onActiveChange={setActive} onSelect={(i) => { if (i.href) navigate(i.href) }} />
            <RankedBars label="Largest categories" rows={items} />
          </div>
        ) : <NoActivity />}
      </Card>
    </Report>
  )
}

export function ByMerchant({ ctx }: { ctx: ReportContext }) {
  const { data, filter, before } = ctx
  const [type, setType] = useState<Line['type']>('expense')
  const { rows, prev, total } = useMemo(() => {
    const rows = byMerchant(data, filter, type)
    return { rows, total: rows.reduce((s, r) => s + r.amount, 0), prev: before && new Map(byMerchant(data, before, type).map((r) => [r.payee.toLowerCase(), r.amount])) }
  }, [data, filter, before, type])
  const open = (payee: string) => (payee === 'No merchant' ? null : ctx.drill({ payee, type }))
  const table = defineTable<(typeof rows)[number]>({
    id: type === 'expense' ? 'spending' : 'income', title: 'Merchants', rows, rowKey: (r) => r.payee.toLowerCase(), link: (r) => open(r.payee),
    columns: [
      { key: 'merchant', label: type === 'expense' ? 'Merchant' : 'Source', value: (r) => r.payee, cell: (r) => <span className="row"><MerchantAvatar name={r.payee} size="sm" /><span className="truncate">{r.payee}</span></span> },
      { key: 'amount', label: 'Amount', kind: 'money', value: (r) => r.amount },
      { key: 'share', label: 'Share', kind: 'percent', value: (r) => r.share, muted: true },
      { key: 'count', label: 'Transactions', kind: 'number', value: (r) => r.count, muted: true },
      { key: 'average', label: 'Average', kind: 'money', value: (r) => Math.round(r.amount / r.count), muted: true },
      { key: 'last', label: 'Last seen', kind: 'date', value: (r) => r.lastDate, muted: true },
      ...(prev ? [{ key: 'change', label: 'Change', kind: 'money' as const, sign: 'always' as const, muted: true, value: (r: (typeof rows)[number]) => r.amount - (prev.get(r.payee.toLowerCase()) ?? 0) }] : []),
    ],
  })
  const top = rows.filter((r) => r.amount > 0).slice(0, 10)
  return (
    <Report
      ctx={ctx} id="by-merchant" title={type === 'expense' ? 'Spending by merchant' : 'Income by source'} note={<CompareNote compare={ctx.compare} />} tables={rows.length ? [table] : []}
      empty={data.transactions.length ? undefined : <NoActivity />}
    >
      <Card>
        <div className="rp-chart-head"><TypeSwitch value={type} onChange={setType} /></div>
        {rows.length ? (
          <>
            <Figures>
              <Figure label={type === 'expense' ? 'Spent' : 'Received'} value={total} sub={<Delta now={total} before={prev && [...prev.values()].reduce((s, v) => s + v, 0)} good={type === 'expense' ? 'down' : 'up'} />} />
              <Figure label={type === 'expense' ? 'Merchants' : 'Sources'} value={String(rows.length)} />
              {top.length > 0 && <Figure label="Top three" value={pct(top.slice(0, 3).reduce((s, r) => s + r.share, 0))} sub="of the total" />}
            </Figures>
            <RankedBars label="Largest merchants" rows={top.map((r) => ({ key: r.payee, label: r.payee, value: r.amount, share: r.share, color: type === 'expense' ? EXPENSES.color : INCOME.color, icon: <MerchantAvatar name={r.payee} />, href: open(r.payee) }))} />
          </>
        ) : <NoActivity />}
      </Card>
    </Report>
  )
}

export function SpendingHeatmap({ ctx }: { ctx: ReportContext }) {
  const { data, filter, before, span, today } = ctx
  const hide = usePrivacy()
  const weekStart = data.settings.weekStart
  const r = useMemo(() => {
    const days = byDay(data, filter)
    const counts = new Map<string, Set<string>>()
    for (const l of lines(data, filter)) if (l.type === 'expense') counts.set(l.date, (counts.get(l.date) ?? new Set()).add(l.tx.id))
    const elapsed = elapsedDays(span, today, ctx.compare.first)
    const past = days.filter((d) => d.date <= today && (!ctx.compare.first || d.date >= ctx.compare.first))
    const spent = days.reduce((s, d) => s + d.expenses, 0)
    return {
      spent, elapsed, average: elapsed ? Math.round(spent / elapsed) : 0, quiet: past.filter((d) => !counts.has(d.date)).length,
      values: Object.fromEntries(days.filter((d) => d.expenses > 0).map((d) => [d.date, d.expenses])),
      top: days.filter((d) => d.expenses > 0).sort((a, b) => b.expenses - a.expenses).slice(0, 10).map((d) => ({ ...d, count: counts.get(d.date)?.size ?? 0 })),
      week: weekdayPattern(past, weekStart), prev: before && summary(data, before).expenses,
    }
  }, [data, filter, before, span, today, weekStart, ctx.compare.first])
  const open = (date: string) => ctx.drill({ from: date, to: date, type: 'expense' })
  const heat = { values: r.values, today, weekStart, hideValues: hide, onSelect: (d: string) => navigate(open(d)) }
  return (
    <Report
      ctx={ctx} id="heatmap" title="Spending heatmap" note={<CompareNote compare={ctx.compare} />} empty={r.top.length ? undefined : <NoActivity />}
      tables={[
        defineTable<(typeof r.top)[number]>({
          id: 'highest-days', title: 'Highest spending days', rows: r.top, rowKey: (d) => d.date, link: (d) => open(d.date),
          columns: [
            { key: 'date', label: 'Date', kind: 'date', value: (d) => d.date },
            { key: 'count', label: 'Transactions', kind: 'number', value: (d) => d.count, muted: true },
            { key: 'spent', label: 'Spent', kind: 'money', value: (d) => d.expenses },
          ],
        }),
        defineTable<(typeof r.week)[number]>({
          id: 'weekdays', title: 'By day of the week', rows: r.week, rowKey: (d) => d.name,
          columns: [
            { key: 'day', label: 'Day', value: (d) => d.name },
            { key: 'days', label: 'Days counted', kind: 'number', value: (d) => d.days, muted: true },
            { key: 'average', label: 'Average per day', kind: 'money', value: (d) => d.average },
            { key: 'total', label: 'Total', kind: 'money', value: (d) => d.amount },
          ],
        }),
      ]}
    >
      <Card>
        <Figures>
          <Figure label="Spent" value={r.spent} sub={<Delta now={r.spent} before={r.prev} good="down" />} />
          <Figure label="Average per day" value={r.average} sub={`over ${r.elapsed} days`} />
          <Figure label="Days with no spending" value={String(r.quiet)} sub={r.elapsed ? `${pct(r.quiet / r.elapsed)} of days` : undefined} />
        </Figures>
        {diffDays(span.from, span.to) > 92
          ? <YearHeatmap {...heat} start={span.from} end={span.to} label="Spending by day" />
          : (
            <div className="rp-heatmonths">
              {monthRange(monthOf(span.from), monthOf(span.to)).map((m) => (
                <div key={m}><h3>{fmtMonth(m)}</h3><DayHeatmap {...heat} month={m} /></div>
              ))}
            </div>
          )}
      </Card>
    </Report>
  )
}

const FREQUENCY = { weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' }
export function Subscriptions({ ctx }: { ctx: ReportContext }) {
  const { data, accountId, span, before } = ctx
  const hide = usePrivacy()
  const r = useMemo(() => {
    const charges = subscriptionCharges(data, span, accountId)
    const paid = new Map<string, { amount: number; count: number; payee: string }>()
    for (const c of charges) {
      const p = paid.get(c.recurringId)
      paid.set(c.recurringId, { amount: (p?.amount ?? 0) + c.amount, count: (p?.count ?? 0) + 1, payee: c.payee })
    }
    const subs = data.recurring.filter((x) => x.isSubscription && x.type === 'expense' && (!accountId || x.accountId === accountId || paid.has(x.id)))
    const rows = subs.map((s) => {
      const state = s.paused ? 'Paused' : isFinished(s) ? 'Ended' : 'Active'
      return { sub: s, state, monthly: state === 'Active' ? monthlyEquivalent(s) : 0, paid: paid.get(s.id)?.amount ?? 0, count: paid.get(s.id)?.count ?? 0, payee: paid.get(s.id)?.payee ?? s.name }
    }).sort((a, b) => b.monthly - a.monthly || b.paid - a.paid)
    const list = buckets(span, data.settings.weekStart, 'Month').list.map((b) => ({ ...b, values: { paid: charges.reduce((s, c) => s + (c.date >= b.from && c.date <= b.to ? c.amount : 0), 0) } }))
    return {
      rows, list, total: charges.reduce((s, c) => s + c.amount, 0), prev: before && subscriptionCharges(data, { from: before.from!, to: before.to! }, accountId).reduce((s, c) => s + c.amount, 0),
      monthly: recurringTotals({ ...data, recurring: subs.filter((s) => !accountId || s.accountId === accountId) }).subscriptions,
    }
  }, [data, accountId, span, before])
  const active = r.rows.filter((x) => x.state === 'Active').length
  return (
    <Report
      ctx={ctx} id="subscriptions" title="Subscriptions" note={<><CompareNote compare={ctx.compare} /> The monthly cost spreads yearly and weekly plans evenly.</>}
      empty={r.rows.length ? undefined : (
        <EmptyState title="No subscriptions here" action={<Button onClick={() => navigate(href('recurring'))}>Open recurring payments</Button>}>
          Mark a recurring payment as a subscription to follow what it costs you.
        </EmptyState>
      )}
      tables={[defineTable<(typeof r.rows)[number]>({
        id: 'list', title: 'Subscriptions', rows: r.rows, rowKey: (x) => x.sub.id, link: (x) => (x.count ? ctx.drill({ payee: x.payee, type: 'expense' }) : null),
        columns: [
          { key: 'name', label: 'Subscription', value: (x) => x.sub.name, cell: (x) => <span className="row"><MerchantAvatar name={x.sub.name} size="sm" /><span className="truncate">{x.sub.name}</span></span> },
          { key: 'monthly', label: 'Per month', kind: 'money', value: (x) => x.monthly },
          { key: 'paid', label: 'Paid in period', kind: 'money', value: (x) => x.paid },
          { key: 'price', label: 'Price', kind: 'money', value: (x) => x.sub.amount, muted: true },
          { key: 'every', label: 'Billed', value: (x) => FREQUENCY[x.sub.frequency], muted: true },
          { key: 'next', label: 'Next payment', kind: 'date', value: (x) => (x.state === 'Active' ? x.sub.nextDate : null), muted: true },
          { key: 'status', label: 'Status', value: (x) => x.state, cell: (x) => <Badge tone={x.state === 'Active' ? 'positive' : 'neutral'}>{x.state}</Badge> },
        ],
        total: ['Total', r.rows.reduce((s, x) => s + x.monthly, 0), r.rows.reduce((s, x) => s + x.paid, 0)],
      })]}
    >
      <Card>
        <Figures>
          <Figure label="Monthly cost now" value={r.monthly} sub={`${active} active`} />
          <Figure label="Yearly cost now" value={r.monthly * 12} />
          <Figure label="Paid in this period" value={r.total} sub={<Delta now={r.total} before={r.prev} good="down" />} />
        </Figures>
        <BarChart label="Subscription payments by month" height={260} hideValues={hide} data={r.list} series={[{ key: 'paid', name: 'Paid', color: 'var(--accent)' }]} />
      </Card>
    </Report>
  )
}
