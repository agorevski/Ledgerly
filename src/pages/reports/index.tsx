import { ArrowUpDown, BookOpen, CalendarRange, ChartColumn, ChartPie, Coins, Flame, Lightbulb, PiggyBank, Repeat, Scale, Store, TrendingUp } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { HeaderControls, href, RangePicker, setQuery, useLedgerData, useRange, useRoute, useToday } from '@/app'
import type { Account } from '@/core/types'
import { isLiquid, trackedFrom } from '@/engine'
import { AccountIcon, Select } from '@/ui'
import { AnnualReview, Insights } from './highlights'
import { comparison, firstActivity, reviewYears } from '@/engine'
import { drillTo, usePrintLayout, type ReportContext } from './parts'
import { Gains } from './gains'
import { CashFlow, Investments, NetWorthGrowth, SavingsTrend, YearOverYear } from './progress'
import { ByCategory, ByMerchant, IncomeExpenses, SpendingHeatmap, Subscriptions } from './spending'
import { SubNav } from './SubNav'
import './reports.css'

const GROUPS = [
  { label: 'Spending', items: [
    { id: 'income-expenses', label: 'Income and expenses', icon: ChartColumn, Page: IncomeExpenses },
    { id: 'by-category', label: 'By category', icon: ChartPie, Page: ByCategory },
    { id: 'by-merchant', label: 'By merchant', icon: Store, Page: ByMerchant },
    { id: 'heatmap', label: 'Spending heatmap', icon: Flame, Page: SpendingHeatmap },
    { id: 'subscriptions', label: 'Subscriptions', icon: Repeat, Page: Subscriptions },
  ] },
  { label: 'Progress', items: [
    { id: 'savings', label: 'Savings trend', icon: PiggyBank, Page: SavingsTrend },
    { id: 'year-over-year', label: 'Year over year', icon: CalendarRange, Page: YearOverYear },
    { id: 'cash-flow', label: 'Cash flow', icon: ArrowUpDown, Page: CashFlow },
    { id: 'net-worth', label: 'Net worth growth', icon: Scale, Page: NetWorthGrowth },
    { id: 'investments', label: 'Investments', icon: TrendingUp, Page: Investments },
    { id: 'gains', label: 'Gains and income', icon: Coins, Page: Gains },
  ] },
  { label: 'Highlights', items: [
    { id: 'insights', label: 'Insights', icon: Lightbulb, Page: Insights },
    { id: 'annual-review', label: 'Annual review', icon: BookOpen, Page: AnnualReview },
  ] },
]
const ALL = GROUPS.flatMap((g) => g.items)

/** Accounts a report can be narrowed to, and the wording for no filter. */
const SCOPE: Record<string, { test: (a: Account) => boolean; all: string }> = {
  'cash-flow': { test: (a) => isLiquid(a.kind), all: 'All cash accounts' },
  investments: { test: (a) => a.kind === 'investment', all: 'All investment accounts' },
  gains: { test: (a) => a.kind === 'investment', all: 'All investment accounts' },
}

export default function ReportsPage() {
  const { path, query } = useRoute()
  const data = useLedgerData()
  const today = useToday()
  const [range, setRange] = useRange('reports', 'last-12-months')
  usePrintLayout()
  const current = ALL.find((r) => r.id === path[0]) ?? ALL[0]
  const annual = current.id === 'annual-review'
  const years = useMemo(() => reviewYears(data, today), [data, today])
  const year = years.find((y) => String(y) === query.get('year')) ?? years[0]
  const scope = SCOPE[current.id] ?? { test: () => true, all: 'All accounts' }
  const options = data.accounts.filter(scope.test).sort((a, b) => Number(a.archived) - Number(b.archived) || a.order - b.order)
  const account = annual ? undefined : options.find((a) => a.id === query.get('account'))
  const accountId = account?.id

  useEffect(() => { window.scrollTo(0, 0) }, [current.id])

  const { start, end } = range
  const base = useMemo(() => {
    const span = annual ? { from: `${year}-01-01`, to: `${year}-12-31` < today ? `${year}-12-31` : today } : { from: start, to: end }
    const valued = current.id === 'net-worth' || current.id === 'investments' || current.id === 'gains'
    const opened = trackedFrom(data, (a) => (accountId ? a.id === accountId : valued && (current.id === 'net-worth' || a.kind === 'investment')))
    const compare = comparison(span, valued ? opened : firstActivity(data, accountId))
    const accountIds = accountId ? [accountId] : undefined
    return {
      span, compare, filter: { ...span, accountIds }, before: compare.status === 'full' ? { from: compare.from, to: compare.to, accountIds } : null,
      drill: (q: Parameters<typeof drillTo>[0] = {}) => drillTo({ ...span, account: accountId, ...q }),
    }
  }, [annual, year, today, start, end, data, accountId, current.id])

  const ctx: ReportContext = {
    ...base, data, today, account, accountId,
    controls: !annual && options.length > 1 && (
      <Select
        label="Account" hideLabel value={accountId ?? 'all'} onChange={(id) => setQuery({ account: id === 'all' ? null : id })}
        options={[{ value: 'all', label: scope.all }, ...options.map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" />, group: a.archived ? 'Archived' : undefined }))]}
      />
    ),
  }
  const keep = Object.fromEntries(query)
  return (
    <div className="page rp-page">
      <HeaderControls>
        {annual
          ? <Select className="rp-year" label="Year" hideLabel value={String(year)} searchable={false} onChange={(y) => setQuery({ year: y })} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
          : <RangePicker value={range} onChange={setRange} />}
      </HeaderControls>
      <div className="with-subnav">
        <SubNav label="Reports" current={current.id} groups={GROUPS.map((g) => ({ label: g.label, items: g.items.map((i) => ({ id: i.id, label: i.label, icon: i.icon, href: href('reports', [i.id], keep) })) }))} />
        <current.Page key={current.id} ctx={ctx} year={year} />
      </div>
    </div>
  )
}
