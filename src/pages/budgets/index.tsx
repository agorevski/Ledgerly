import { useMemo, useState } from 'react'
import { LayoutTemplate, PiggyBank, Plus, TriangleAlert } from 'lucide-react'
import { fmtDay, fmtMonth, monthEnd, monthOf, monthStart, addMonthsToMonth } from '@/core/dates'
import { pct } from '@/core/money'
import { snapshot, useLedger } from '@/core/store'
import type { Budget, Category, Cents, ISODate, ISOMonth } from '@/core/types'
import { HeaderControls, href, MonthSwitcher, setQuery, useMedia, useMonth, useRoute, useToday } from '@/app'
import { DayHeatmap, Gauge, Legend, LineChart } from '@/charts'
import { budgetOverview, budgetPace, byCategory, byDay, type BudgetStatus, type BudgetTotal, type CategoryGroup } from '@/engine'
import { Badge, Button, Card, CategoryIcon, EmptyState, LinkButton, Masked, Money, ProgressBar, Segmented, useMoneyText, usePrivacy } from '@/ui'
import { BudgetDialog } from './BudgetDialog'
import { DayDialog } from './DayDialog'
import { TemplatesDialog } from './TemplatesDialog'
import { cardWords, gaugeText, lastMonthSpending, monthName } from './logic'
import './budgets.css'

const PERIOD = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }
const STATE_ORDER = { over: 0, close: 1, 'on-track': 2 }

export default function BudgetsPage() {
  const transactions = useLedger((s) => s.transactions)
  const budgets = useLedger((s) => s.budgets)
  const categories = useLedger((s) => s.categories)
  const weekStart = useLedger((s) => s.settings.weekStart)
  const [month] = useMonth()
  const today = useToday()
  const hidden = usePrivacy()
  const view = useRoute().query.get('view') === 'compare' ? 'compare' : 'cards'
  const [day, setDay] = useState<ISODate | null>(null)
  const [form, setForm] = useState<{ item?: Budget; categoryId?: string } | null>(null)
  const [templates, setTemplates] = useState(false)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const data = useMemo(() => snapshot(), [transactions, budgets, categories, weekStart])
  const last = today < monthEnd(month) ? today : monthEnd(month)
  const { budgets: list, total } = useMemo(() => budgetOverview(data, month, today), [data, month, today])
  const pace = useMemo(() => budgetPace(data, month, today), [data, month, today])
  const days = useMemo(() => Object.fromEntries(byDay(data, { from: monthStart(month), to: last }).map((d) => [d.date, d.expenses])), [data, month, last])
  const before = useMemo(() => lastMonthSpending(data, month, today), [data, month, today])
  const unbudgeted = useMemo(() => {
    const has = new Set<string | null>(list.map((b) => b.budget.categoryId))
    return byCategory(data, { from: monthStart(month), to: last }).filter((c) => !has.has(c.categoryId) && c.amount !== 0)
  }, [data, list, month, last])
  const sorted = useMemo(
    () => [...list].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.used - a.used || a.categoryName.localeCompare(b.categoryName)), [list])

  const past = month < monthOf(today)
  const over = list.filter((b) => b.state === 'over').length
  const name = monthName(month)
  const previous = monthName(addMonthsToMonth(month, -1))
  const byId = new Map(categories.map((c) => [c.id, c]))
  const buttons = (
    <>
      <Button icon={<LayoutTemplate size={17} strokeWidth={1.75} />} onClick={() => setTemplates(true)}>Templates</Button>
      <Button icon={<Plus size={17} />} onClick={() => setForm({})}>New budget</Button>
    </>
  )
  return (
    <div className="page bud-page">
      <HeaderControls><MonthSwitcher /></HeaderControls>
      <Card padded={false} className="bud-hero" aria-label={`${name} overview`}>
        <GaugePanel total={total} count={list.length} today={today} />
        <section className="bud-pace">
          <header className="card-head">
            <h2 className="card-title">Pace</h2>
            {list.length > 0 && <Legend items={[{ key: 'now', label: name, color: 'var(--accent)', shape: 'line' }, { key: 'before', label: previous, color: 'var(--text-3)', shape: 'line' }]} />}
          </header>
          {list.length ? (
            <LineChart
              label={`Budgeted spending in ${fmtMonth(month)} against ${previous}`} height={262} hideValues={hidden} zero formatDate={(d) => `By ${fmtDay(d)}`}
              reference={total.limit > 0 ? { value: total.limit, label: 'Budget' } : undefined}
              series={[
                { key: 'now', name, color: 'var(--accent)', area: true, points: pace.flatMap((p) => (p.actual === null ? [] : [{ date: p.date, value: p.actual }])) },
                { key: 'before', name: previous, color: 'var(--text-3)', points: pace.map((p) => ({ date: p.date, value: p.lastMonth })) },
              ]}
            />
          ) : <EmptyState compact title="Nothing to compare yet">Set a budget to follow your spending day by day.</EmptyState>}
        </section>
        <section className="bud-days">
          <header className="card-head"><h2 className="card-title">Daily spending</h2></header>
          <DayHeatmap month={month} values={days} today={today} weekStart={weekStart} hideValues={hidden} selected={day} onSelect={setDay} />
        </section>
      </Card>

      <div className="bud-bar">
        <div className="row"><h2 className="section-title">Categories</h2>{over > 0 && <Badge tone="negative" icon={<TriangleAlert aria-hidden />}>{over} {past ? 'went over' : 'over budget'}</Badge>}</div>
        <div className="row-wrap">
          {list.length > 0 && <Segmented label="View" value={view} onChange={(v) => setQuery({ view: v === 'cards' ? null : v })} options={[{ value: 'cards', label: 'Cards' }, { value: 'compare', label: 'Planned vs actual' }]} />}
          {buttons}
        </div>
      </div>

      {!list.length ? (
        <Card>
          <EmptyState
            icon={<PiggyBank size={22} />} title={budgets.length ? `No budgets in ${fmtMonth(month)}` : 'No budgets yet'}
            action={<><Button variant="primary" onClick={() => setTemplates(true)}>Start from a template</Button><Button onClick={() => setForm({})}>New budget</Button></>}
          >
            {budgets.length ? `Your budgets begin in ${fmtMonth(budgets.reduce((m, b) => (b.startMonth < m ? b.startMonth : m), budgets[0].startMonth))}.` : 'Set a limit for a category to see what is safe to spend each day.'}
          </EmptyState>
        </Card>
      ) : view === 'cards' ? (
        <div className="grid grid-3">
          {sorted.map((b) => (
            <BudgetCard key={b.budget.id} b={b} category={byId.get(b.budget.categoryId)} month={month} today={today} before={before.amounts.get(b.budget.categoryId) ?? 0} compareTo={before.to} onEdit={() => setForm({ item: b.budget })} />
          ))}
        </div>
      ) : <Compare rows={sorted} total={total} unbudgeted={unbudgeted} categories={byId} onEdit={(item) => setForm({ item })} />}

      {unbudgeted.length > 0 && <Unbudgeted rows={unbudgeted} total={total.unbudgeted} categories={byId} past={past} onSet={(categoryId) => setForm({ categoryId })} />}

      {day && <DayDialog date={day} data={data} onClose={() => setDay(null)} />}
      {form && <BudgetDialog {...form} month={month} data={data} onClose={() => setForm(null)} />}
      {templates && <TemplatesDialog data={data} month={month} onClose={() => setTemplates(false)} />}
    </div>
  )
}

function GaugePanel({ total, count, today }: { total: BudgetTotal; count: number; today: ISODate }) {
  const hidden = usePrivacy()
  const { money } = useMoneyText()
  const name = monthName(total.month)
  const text = gaugeText(total, today, money)
  return (
    <section className="bud-gauge">
      <header className="card-head"><h2 className="card-title">{name} budget</h2></header>
      {count ? (
        <>
          <Gauge value={total.spent} max={Math.max(0, total.limit)} label={`${name} budget used`} marker={total.month < monthOf(today) ? undefined : total.elapsed} hideValues={hidden}>
            <div className={`bud-left ${total.left < 0 ? 'text-negative' : ''}`}><Money value={total.left} sign="never" precision="whole" /></div>
            <div className="text-3">{total.left < 0 ? 'over' : 'left of'} <Money value={total.limit} precision="whole" /></div>
          </Gauge>
          <p className="bud-advice text-2"><Masked>{text.before}{text.amount && <b>{text.amount}</b>}{text.after}</Masked></p>
        </>
      ) : <EmptyState compact title="No budget set">{total.month < monthOf(today) ? `Your spending in ${name} had no limit to compare with.` : 'Add one to see what is safe to spend each day.'}</EmptyState>}
    </section>
  )
}

function BudgetCard({ b, category, month, today, before, compareTo, onEdit }: {
  b: BudgetStatus; category?: Category; month: ISOMonth; today: ISODate; before: Cents; compareTo: ISODate; onEdit: () => void
}) {
  const { money, money0 } = useMoneyText()
  const words = cardWords(b, month, today, money)
  const running = month === monthOf(today)
  const previous = addMonthsToMonth(month, -1)
  const diff = b.monthSpent - before
  const color = b.state === 'over' ? 'var(--negative)' : b.state === 'close' ? 'var(--expense)' : category?.color
  const span = running ? 'last month' : monthName(previous)
  const sub = [
    b.budget.period === 'yearly' ? `Yearly, ${fmtDay(b.start)} to ${fmtDay(b.end)}` : PERIOD[b.budget.period],
    b.carried ? `${money0(Math.abs(b.carried))} ${b.carried > 0 ? 'carried over' : 'overspent before'}` : '',
  ].filter(Boolean).join(', ')
  return (
    <article className="card card-pad bud-card">
      <header className="row">
        <CategoryIcon category={category} size="lg" />
        <div className="grow">
          <h3><button type="button" className="bud-open" onClick={onEdit} aria-label={`Edit ${b.categoryName} budget`}>{b.categoryName}</button></h3>
          <div className="hint truncate"><Masked>{sub}</Masked></div>
        </div>
        <Badge tone={words.tone} icon={b.state === 'over' ? <TriangleAlert aria-hidden /> : undefined}>{words.badge}</Badge>
      </header>
      <div className={`bud-amount ${b.left < 0 ? 'text-negative' : ''}`}><Money value={b.left} sign="never" /> <span>{b.left < 0 ? 'over' : 'left'}</span></div>
      <ProgressBar value={b.limit > 0 ? b.used : b.left < 0 ? 1 : 0} pace={month < monthOf(today) && b.elapsed >= 1 ? undefined : b.elapsed} color={color} label={`${b.categoryName} budget used`} />
      <div className="between text-3 text-sm bud-of"><span><Money value={b.spent} /> of <Money value={b.limit} precision={b.limit % 100 ? 'cents' : 'whole'} /></span>{b.limit > 0 && <span className="num">{pct(b.used)}</span>}</div>
      <footer className="between text-sm">
        <span className="text-2"><Masked>{words.note}</Masked></span>
        <span className="text-3 truncate" title={`Compared with ${fmtDay(monthStart(previous))} to ${fmtDay(compareTo)}`}>
          <Masked>{!before ? `Nothing in ${monthName(previous)}` : Math.abs(diff) < 50 ? `Same as ${span}` : `${money0(Math.abs(diff))} ${diff < 0 ? 'below' : 'above'} ${span}`}</Masked>
        </span>
      </footer>
    </article>
  )
}

function Compare({ rows, total, unbudgeted, categories, onEdit }: {
  rows: BudgetStatus[]; total: BudgetTotal; unbudgeted: CategoryGroup[]; categories: Map<string, Category>; onEdit: (b: Budget) => void
}) {
  const precision = useMedia('(max-width: 720px)') ? 'whole' as const : 'cents' as const
  const top = Math.max(1, ...rows.flatMap((b) => [b.monthLimit, b.monthSpent]))
  const width = (v: Cents) => `${Math.max(0, Math.min(1, v / top)) * 100}%`
  const difference = (planned: Cents, actual: Cents) => planned === actual ? <span className="text-3">On plan</span>
    : <span className={actual > planned ? 'text-negative' : ''}><Money value={planned - actual} sign="never" precision={precision} /> {actual > planned ? 'over' : 'under'}</span>
  return (
    <Card padded={false}>
      <div className="table-wrap">
        <table className="table bud-table">
          <thead><tr><th>Category</th><th className="bud-bars-cell"><span className="row"><span className="legend bud-key-plan">Planned</span><span className="legend">Actual</span></span></th><th className="t-right">Planned</th><th className="t-right">Actual</th><th className="t-right">Difference</th></tr></thead>
          <tbody>
            {rows.map((b) => {
              const c = categories.get(b.budget.categoryId)
              return (
                <tr key={b.budget.id}>
                  <td><button type="button" className="row bud-cat" onClick={() => onEdit(b.budget)} aria-label={`Edit ${b.categoryName} budget`}><CategoryIcon category={c} size="sm" /><span>{b.categoryName}{b.budget.period === 'yearly' && <span className="hint">A twelfth of the year</span>}</span></button></td>
                  <td className="bud-bars-cell" aria-hidden><div className="bud-bars"><i style={{ width: width(b.monthLimit) }} /><i className={b.monthSpent > b.monthLimit ? 'is-over' : ''} style={{ width: width(b.monthSpent) }} /></div></td>
                  <td className="t-right"><Money value={b.monthLimit} precision={precision} /></td><td className="t-right"><Money value={b.monthSpent} precision={precision} /></td><td className="t-right">{difference(b.monthLimit, b.monthSpent)}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr><td>Budgeted</td><td className="bud-bars-cell" /><td className="t-right"><Money value={total.limit} precision={precision} /></td><td className="t-right"><Money value={total.spent} precision={precision} /></td><td className="t-right">{difference(total.limit, total.spent)}</td></tr>
            {unbudgeted.length > 0 && <tr><td>Without a budget</td><td className="bud-bars-cell" /><td className="t-right text-3">None</td><td className="t-right"><Money value={total.unbudgeted} precision={precision} /></td><td /></tr>}
          </tfoot>
        </table>
      </div>
    </Card>
  )
}

function Unbudgeted({ rows, total, categories, past, onSet }: { rows: CategoryGroup[]; total: Cents; categories: Map<string, Category>; past: boolean; onSet: (id: string) => void }) {
  return (
    <Card title="Unbudgeted spending" aside={<Money value={total} className="strong" />}>
      <p className="hint bud-un-note">{past ? 'Spending that had no budget. It is not part of the totals above.' : 'Spending in categories without a budget. It is not part of the totals above.'}</p>
      <ul className="bud-un">
        {rows.map((c) => (
          <li key={c.categoryId ?? 'none'} className="list-row">
            <CategoryIcon category={c.categoryId ? categories.get(c.categoryId) : null} />
            <span className="grow"><span className="strong">{c.name}</span><span className="hint">{c.count} {c.count === 1 ? 'transaction' : 'transactions'}</span></span>
            <Money value={c.amount} />
            {c.categoryId && categories.has(c.categoryId)
              ? <Button size="sm" aria-label={`Set a budget for ${c.name}`} onClick={() => onSet(c.categoryId!)}>Set budget</Button>
              : <LinkButton size="sm" href={href('transactions')}>Review</LinkButton>}
          </li>
        ))}
      </ul>
    </Card>
  )
}
