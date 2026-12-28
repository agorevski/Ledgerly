import { Download, LayoutDashboard, NotebookPen } from 'lucide-react'
import { useMemo, useState, type ComponentType, type CSSProperties } from 'react'
import { HeaderControls, href, MonthSwitcher, navigate, openImport, useMonth, useToday } from '@/app'
import { monthEnd, monthOf, monthStart } from '@/core/dates'
import { defaultSettings, snapshot, useLedger } from '@/core/store'
import type { WidgetId } from '@/core/types'
import { budgetOverview, forecast, summary } from '@/engine'
import { Button, EmptyState, Masked, useMoneyText } from '@/ui'
import { billsDue } from './bills'
import { Customize } from './Customize'
import { layoutSpans, normaliseWidgets } from './layout'
import { greetingSentence, monthName } from './review'
import {
  AccountsWidget, BillsWidget, BudgetWidget, CashFlowWidget, GoalsWidget, InsightsWidget, InvestmentsWidget,
  MonthWidget, NetWorthWidget, RecentWidget, SpendingWidget, type View,
} from './widgets'
import './dashboard.css'

const WIDGETS: Record<WidgetId, ComponentType<{ view: View }>> = {
  'net-worth': NetWorthWidget, 'month-summary': MonthWidget, spending: SpendingWidget, budget: BudgetWidget,
  'upcoming-bills': BillsWidget, 'recent-transactions': RecentWidget, insights: InsightsWidget, goals: GoalsWidget,
  accounts: AccountsWidget, 'cash-flow': CashFlowWidget, investments: InvestmentsWidget,
}

const partOfDay = () => {
  const h = new Date().getHours()
  return h < 5 || h >= 18 ? 'evening' : h < 12 ? 'morning' : 'afternoon'
}

/** Changes only when something the calculations use changes, not on every settings change. */
const useData = () => {
  const s = useLedger()
  const { accounts, categories, transactions, recurring, budgets, goals, holdings, trades, activities } = s
  const { privacy, weekStart, dismissed, currency, locale } = s.settings
  return useMemo(
    () => snapshot(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accounts, categories, transactions, recurring, budgets, goals, holdings, trades, activities, privacy, weekStart, dismissed, currency, locale],
  )
}

export default function Dashboard() {
  const data = useData()
  const saved = useLedger((s) => s.settings.widgets)
  const fullName = useLedger((s) => s.settings.name)
  const today = useToday()
  const { money0 } = useMoneyText()
  const [shared, setMonth] = useMonth()
  const [customizing, setCustomizing] = useState(false)

  const thisMonth = monthOf(today)
  // Other pages allow future months; there is nothing to report for those here.
  const month = shared > thisMonth ? thisMonth : shared
  const current = month === thisMonth
  const asOf = current ? today : monthEnd(month)

  const widgets = useMemo(() => normaliseWidgets(saved, defaultSettings().widgets), [saved])
  const shown = widgets.filter((w) => w.visible).map((w) => w.id)
  const wide = layoutSpans(shown, 3)
  const medium = layoutSpans(shown, 2)

  const overview = useMemo(() => budgetOverview(data, month, today), [data, month, today])
  const totals = useMemo(() => summary(data, { from: monthStart(month), to: asOf }), [data, month, asOf])
  const needsForecast = current && (shown.includes('insights') || shown.includes('cash-flow'))
  const outlook = useMemo(() => (needsForecast ? forecast(data, today, { months: 3 }) : null), [data, today, needsForecast])
  const view: View = { data, today, month, asOf, current, overview, totals, outlook }

  const sentence = useMemo(() => {
    const due = billsDue(data, today, 7)
    const overdue = due.filter((b) => b.date < today).length
    return greetingSentence({
      past: current ? null : monthName(month, today),
      budget: overview.budgets.length ? overview.total : null,
      summary: totals,
      bills: data.recurring.length ? { week: due.length - overdue, overdue } : null,
    }, money0)
    // money0 changes identity every render; privacy and currency are part of data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, today, month, current, overview, totals])

  const name = fullName.trim().split(/\s+/)[0] ?? ''
  const empty = !data.accounts.length && !data.transactions.length

  return (
    <div className="page dash">
      <HeaderControls><MonthSwitcher value={month} onChange={setMonth} /></HeaderControls>
      <div className="page-head">
        <h2>Good {partOfDay()}{name && `, ${name}`}</h2>
        <p>{empty ? 'Add an account to start seeing your money here.' : <Masked>{sentence}</Masked>}</p>
        {!empty && <Button variant="ghost" icon={<LayoutDashboard size={17} strokeWidth={1.75} aria-hidden />} onClick={() => setCustomizing(true)}>Customize</Button>}
      </div>

      {empty ? (
        <section className="card">
          <EmptyState
            icon={<NotebookPen size={22} />} title="Set up your ledger"
            action={
              <>
                <Button variant="primary" onClick={() => navigate(href('accounts'))}>Add an account</Button>
                <Button icon={<Download size={16} aria-hidden />} onClick={openImport}>Import transactions</Button>
              </>
            }
          >Start with the accounts you use every day. Charts, budgets and bills fill in as you add to them.</EmptyState>
        </section>
      ) : shown.length ? (
        <div className="dash-grid">
          {shown.map((id, i) => {
            const Widget = WIDGETS[id]
            return <div key={id} className="dash-cell" data-widget={id} style={{ '--wide': wide[i], '--medium': medium[i] } as CSSProperties}><Widget view={view} /></div>
          })}
        </div>
      ) : (
        <section className="card">
          <EmptyState icon={<LayoutDashboard size={22} />} title="Every widget is hidden" action={<Button variant="primary" onClick={() => setCustomizing(true)}>Customize</Button>}>
            Turn on the ones you want to see here.
          </EmptyState>
        </section>
      )}
      {customizing && <Customize widgets={widgets} onClose={() => setCustomizing(false)} />}
    </div>
  )
}
