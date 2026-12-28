import { X } from 'lucide-react'
import { useMemo } from 'react'
import { href, navigate } from '@/app'
import { BarChart, Legend, LineChart } from '@/charts'
import { fmtDate, fmtMonth, monthEnd, monthStart } from '@/core/dates'
import { pct } from '@/core/money'
import { put, useLedger } from '@/core/store'
import { byCategory, byDay, byMerchant, insights, summary, type Insight } from '@/engine'
import { Card, CategoryIcon, EmptyState, Icon, IconButton, Masked, MerchantAvatar, Money, toastUndo, useMoneyText, usePrivacy } from '@/ui'
import { annualReview, categoryChanges, elapsedDays, fmtSpan, type CategoryChange } from './logic'
import { categoryParam, CompareNote, defineTable, Delta, drillTo as drill, NoActivity, RankedBars, Report, type ReportContext } from './parts'
import { EstimateNote } from '../accounts/shared'
import { EXPENSES, INCOME } from './spending'

const TONE: Record<Insight['tone'], { tile: string; icon: string }> = {
  positive: { tile: 'positive', icon: 'trending-up' }, neutral: { tile: 'info', icon: 'lightbulb' },
  warning: { tile: 'warning', icon: 'circle-alert' }, critical: { tile: 'negative', icon: 'triangle-alert' },
}

export function Insights({ ctx }: { ctx: ReportContext }) {
  const { data, today, filter, before, span } = ctx
  const list = useMemo(() => insights(data, today), [data, today])
  const r = useMemo(() => {
    const now = summary(data, filter)
    const cats = byCategory(data, filter)
    const days = byDay(data, filter)
    const elapsed = elapsedDays(span, today, ctx.compare.first)
    return {
      now, category: cats[0], merchant: byMerchant(data, filter)[0], perDay: elapsed ? Math.round(now.expenses / elapsed) : 0,
      day: days.reduce<(typeof days)[number] | undefined>((m, d) => (d.expenses > (m?.expenses ?? 0) ? d : m), undefined),
      purchase: data.transactions.filter((t) => t.type === 'expense' && !t.recurringId && t.date >= span.from && t.date <= span.to && (!ctx.accountId || t.accountId === ctx.accountId))
        .reduce<(typeof data.transactions)[number] | undefined>((m, t) => (t.amount > (m?.amount ?? 0) ? t : m), undefined),
      changes: before ? categoryChanges(cats, byCategory(data, before)).filter((c) => c.change) : [],
    }
  }, [data, filter, before, span, today, ctx.accountId, ctx.compare.first])
  const icons = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories])
  const dismiss = (i: Insight) => {
    const { settings, commit } = useLedger.getState()
    void commit('Dismiss insight', [put('settings', { ...settings, dismissed: [...settings.dismissed, i.id].slice(-500) })]).catch(() => undefined)
    toastUndo('Insight dismissed')
  }
  return (
    <Report
      ctx={ctx} id="insights" title="Insights" note={<CompareNote compare={ctx.compare} />} empty={data.transactions.length ? undefined : <NoActivity />}
      tables={before ? [defineTable<CategoryChange>({
        id: 'changes', title: 'Biggest changes in spending', heading: true, rows: r.changes, rowKey: (c) => categoryParam(c.categoryId), link: (c) => ctx.drill({ category: categoryParam(c.categoryId), type: 'expense' }), empty: 'Spending matched the earlier period',
        columns: [
          { key: 'category', label: 'Category', value: (c) => c.name, cell: (c) => <span className="row"><CategoryIcon category={icons.get(c.categoryId ?? '')} size="sm" />{c.name}</span> },
          { key: 'now', label: 'This period', kind: 'money', value: (c) => c.now },
          { key: 'before', label: 'Earlier period', kind: 'money', value: (c) => c.before, muted: true },
          { key: 'change', label: 'Change', kind: 'money', sign: 'always', value: (c) => c.change },
        ],
      })] : []}
    >
      <Card title="Worth knowing now" aside={<span className="text-sm">All accounts, today</span>}>
        {list.length ? list.map((i) => (
          <div key={i.id} className="rp-insight">
            <span className={`tile tile-md tone-${TONE[i.tone].tile}`}><Icon name={TONE[i.tone].icon} size={17} /></span>
            <div className="grow"><h3><a href={i.route}><Masked>{i.title}</Masked></a></h3><p className="text-2"><Masked>{i.body}</Masked></p></div>
            <span className="no-print"><IconButton size="sm" label={`Dismiss: ${i.title}`} icon={<X size={16} />} onClick={() => dismiss(i)} /></span>
          </div>
        )) : <EmptyState compact title="Nothing stands out">New observations appear here as your spending changes.</EmptyState>}
      </Card>
      <Card title="In this period" aside={<span className="text-sm">{ctx.account?.name ?? 'All accounts'}</span>}>
        {r.now.income || r.now.expenses ? (
          <dl className="rp-facts">
            <div><dt>Average spending per day</dt><dd><Money value={r.perDay} precision="whole" /></dd></div>
            <div><dt>Kept</dt><dd><Money value={r.now.net} precision="whole" tone="auto" /></dd>{r.now.savingsRate !== null && <dd>{pct(r.now.savingsRate, 1)} of income</dd>}</div>
            {r.category && <div><dt>Largest category</dt><dd><a href={ctx.drill({ category: categoryParam(r.category.categoryId), type: 'expense' })}>{r.category.name}</a></dd><dd><Money value={r.category.amount} precision="whole" />, {pct(r.category.share)} of spending</dd></div>}
            {r.merchant && <div><dt>Largest merchant</dt><dd>{r.merchant.payee === 'No merchant' ? r.merchant.payee : <a href={ctx.drill({ payee: r.merchant.payee, type: 'expense' })}>{r.merchant.payee}</a>}</dd><dd><Money value={r.merchant.amount} precision="whole" /> over {r.merchant.count} {r.merchant.count === 1 ? 'transaction' : 'transactions'}</dd></div>}
            {r.purchase && <div><dt>Largest one-off purchase</dt><dd><a href={ctx.drill({ from: r.purchase.date, to: r.purchase.date, type: 'expense' })}>{r.purchase.payee || 'No merchant'}</a></dd><dd><Money value={r.purchase.amount} precision="whole" /> on {fmtDate(r.purchase.date)}</dd></div>}
            {r.day && <div><dt>Highest spending day</dt><dd><a href={ctx.drill({ from: r.day.date, to: r.day.date, type: 'expense' })}>{fmtDate(r.day.date)}</a></dd><dd><Money value={r.day.expenses} precision="whole" /></dd></div>}
          </dl>
        ) : <NoActivity />}
      </Card>
    </Report>
  )
}

export function AnnualReview({ ctx, year }: { ctx: ReportContext; year: number }) {
  const { data, today } = ctx
  const hide = usePrivacy()
  const text = useMoneyText()
  const r = useMemo(() => annualReview(data, year, today), [data, year, today])
  const cats = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories])
  const { totals, previous, soFar, span } = r
  const spentChange = previous && previous.totals.expenses ? (totals.expenses - previous.totals.expenses) / previous.totals.expenses : null
  const { change: worth, tracked, estimated } = r.netWorth.change
  const paidDown = r.debt.start + r.debt.tracked - r.debt.end
  const top = r.categories.filter((c) => c.amount > 0).slice(0, 6)
  const merchants = r.merchants.filter((m) => m.amount > 0).slice(0, 6)
  type Month = (typeof r.months)[number]
  return (
    <Report
      ctx={ctx} id="annual-review" title="Annual review" subtitle={fmtSpan(span)}
      note={previous ? `Compared with ${fmtSpan(previous.span)}.` : `There is not enough history to compare with ${year - 1}.`}
      empty={r.transactions ? undefined : <NoActivity title={`Nothing recorded in ${year}`}>Choose another year.</NoActivity>}
      tables={[
        defineTable<Month>({
          id: 'months', title: `${year} by month`, rows: r.months, rowKey: (m) => m.month, link: (m) => drill({ from: monthStart(m.month), to: monthEnd(m.month) < span.to ? monthEnd(m.month) : span.to }),
          columns: [
            { key: 'month', label: 'Month', value: (m) => fmtMonth(m.month) },
            { key: 'income', label: 'Income', kind: 'money', value: (m) => m.income },
            { key: 'expenses', label: 'Expenses', kind: 'money', value: (m) => m.expenses },
            { key: 'kept', label: 'Kept', kind: 'money', tone: 'auto', value: (m) => m.net },
            { key: 'rate', label: 'Savings rate', kind: 'percent', value: (m) => m.savingsRate },
          ],
          total: ['Total', totals.income, totals.expenses, totals.net, totals.savingsRate],
        }),
        defineTable<(typeof r.categories)[number]>({
          id: 'categories', title: 'All spending categories', rows: r.categories, rowKey: (c) => categoryParam(c.categoryId), link: (c) => drill({ ...span, category: categoryParam(c.categoryId), type: 'expense' }),
          columns: [
            { key: 'category', label: 'Category', value: (c) => c.name, cell: (c) => <span className="row"><CategoryIcon category={cats.get(c.categoryId ?? '')} size="sm" />{c.name}</span> },
            { key: 'count', label: 'Transactions', kind: 'number', value: (c) => c.count, muted: true },
            { key: 'share', label: 'Share', kind: 'percent', value: (c) => c.share, muted: true },
            { key: 'amount', label: 'Amount', kind: 'money', value: (c) => c.amount },
          ],
          total: ['Total', null, null, totals.expenses],
        }),
      ]}
    >
      <section className="rp-hero" aria-label={`${year} in short`}>
        <div>
          <div className="rp-hero-year">{year}</div>
          <p>
            <Masked>
            {soFar ? 'So far this year you' : 'You'} earned <b>{text.money0(totals.income)}</b> and spent <b>{text.money0(totals.expenses)}</b>
            {totals.net >= 0 ? <>, keeping <b>{text.money0(totals.net)}</b>.</> : <>, which is <b>{text.money0(-totals.net)}</b> more than came in.</>}
            {spentChange !== null && Math.abs(spentChange) >= 0.005 && <> Spending was {pct(Math.abs(spentChange))} {spentChange > 0 ? 'higher' : 'lower'} than {soFar ? 'at this point last year' : 'the year before'}.</>}
            {' '}Your net worth {worth >= 0 ? 'grew' : 'fell'} by {estimated && 'an estimated '}<b>{text.money0(Math.abs(worth))}</b>{tracked !== 0 && <>, not counting <b>{text.money0(tracked)}</b> that was newly tracked</>}.
            </Masked>
          </p>
        </div>
        <dl>
          <div><dt>Earned</dt><dd><Money value={totals.income} precision="whole" /></dd><dd><Delta now={totals.income} before={previous?.totals.income} text="" /></dd></div>
          <div><dt>Spent</dt><dd><Money value={totals.expenses} precision="whole" /></dd><dd><Delta now={totals.expenses} before={previous?.totals.expenses} good="down" text="" /></dd></div>
          <div><dt>Savings rate</dt><dd>{totals.savingsRate === null ? 'No income' : pct(totals.savingsRate, 1)}</dd><dd><Delta unit="points" now={totals.savingsRate} before={previous?.totals.savingsRate} text="" /></dd></div>
          <div><dt>Net worth</dt><dd><Money value={r.netWorth.end.net} precision="whole" /></dd><dd><Money value={worth} precision="whole" tone="auto" sign="always" /> since {fmtDate(r.netWorth.start.date)}</dd></div>
        </dl>
      </section>
      <div className="grid grid-2">
        <Card title="Month by month" aside={<Legend items={[INCOME, EXPENSES]} />}>
          <BarChart
            label={`Income and expenses in ${year}`} height={250} hideValues={hide}
            onSelect={(d) => navigate(drill({ from: monthStart(d.key), to: monthEnd(d.key) < span.to ? monthEnd(d.key) : span.to }))}
            data={r.months.map((m) => ({ key: m.month, label: fmtMonth(m.month).slice(0, 3), title: fmtMonth(m.month), values: { income: m.income, expenses: m.expenses } }))}
            series={[{ key: 'income', name: 'Income', color: INCOME.color }, { key: 'expenses', name: 'Expenses', color: EXPENSES.color }]}
          />
        </Card>
        <Card title="Net worth" href={href('net-worth')}>
          <LineChart label={`Net worth in ${year}`} height={250} hideValues={hide} series={[{ key: 'net', name: 'Net worth', color: 'var(--accent)', area: true, endDot: true, points: r.netWorth.points.map((p) => ({ date: p.date, value: p.net, estimated: p.estimated })) }]} />
          {r.netWorth.points.some((p) => p.estimated) && <EstimateNote />}
        </Card>
        <Card title="Where it went">
          <RankedBars label="Largest categories" rows={top.map((c) => ({ key: categoryParam(c.categoryId), label: c.name, value: c.amount, share: c.share, color: cats.get(c.categoryId ?? '')?.color, icon: <CategoryIcon category={cats.get(c.categoryId ?? '')} />, href: drill({ ...span, category: categoryParam(c.categoryId), type: 'expense' }) }))} />
        </Card>
        <Card title="Who got it">
          <RankedBars label="Largest merchants" rows={merchants.map((m) => ({ key: m.payee, label: m.payee, value: m.amount, share: m.share, color: EXPENSES.color, icon: <MerchantAvatar name={m.payee} />, href: m.payee === 'No merchant' ? null : drill({ ...span, payee: m.payee, type: 'expense' }) }))} />
        </Card>
      </div>
      <Card title="Moments and milestones">
        <dl className="rp-facts">
          {r.bestMonth && <div><dt>Best month</dt><dd>{fmtMonth(r.bestMonth.month)}</dd><dd>Kept <Money value={r.bestMonth.net} precision="whole" /></dd></div>}
          {r.costliestMonth && <div><dt>Most expensive month</dt><dd>{fmtMonth(r.costliestMonth.month)}</dd><dd>Spent <Money value={r.costliestMonth.expenses} precision="whole" /></dd></div>}
          {r.busiestDay && <div><dt>Highest spending day</dt><dd><a href={drill({ from: r.busiestDay.date, to: r.busiestDay.date, type: 'expense' })}>{fmtDate(r.busiestDay.date)}</a></dd><dd><Money value={r.busiestDay.amount} precision="whole" /></dd></div>}
          <div><dt>Days with no spending</dt><dd>{r.quietDays}</dd><dd>of {r.daysCounted} days</dd></div>
          {(r.debt.start > 0 || r.debt.end > 0) && <div><dt>{paidDown >= 0 ? 'Debt paid down' : 'Debt added'}</dt><dd><Money value={Math.abs(paidDown)} precision="whole" /></dd><dd><Money value={r.debt.end} precision="whole" /> still owed</dd></div>}
          {r.goals > 0 && <div><dt>Put towards goals</dt><dd><Money value={r.goals} precision="whole" /></dd></div>}
          {r.subscriptions > 0 && <div><dt>Spent on subscriptions</dt><dd><a href={href('reports', ['subscriptions'])}><Money value={r.subscriptions} precision="whole" /></a></dd></div>}
          <div><dt>Transactions recorded</dt><dd>{r.transactions.toLocaleString('en-US')}</dd></div>
        </dl>
      </Card>
      {r.purchases.length > 0 && (
        <Card title="Largest one-off purchases">
          <RankedBars label="Largest one-off purchases" rows={r.purchases.map((t) => ({ key: t.id, label: `${t.payee || 'No merchant'}, ${fmtDate(t.date)}`, value: t.amount, color: EXPENSES.color, icon: <MerchantAvatar name={t.payee} />, href: drill({ from: t.date, to: t.date, type: 'expense' }) }))} />
        </Card>
      )}
    </Report>
  )
}
