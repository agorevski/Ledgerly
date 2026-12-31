import { addDays, addMonths, addMonthsToMonth, diffDays, fmtDate, fmtDay, fmtMonth, fromDate, monthEnd, monthOf, monthStart } from '@/core/dates'
import { pct } from '@/core/money'
import type { ISODate, LedgerData } from '@/core/types'
import { merchantKey, plural } from '@/core/text'
import { byCategory, byMonth, changeRatio, firstTransactionDate, monthToDate } from './aggregate'
import { budgetOverview } from './budgets'
import { forecast, type Forecast } from './forecast'
import { goalStatus } from './goals'
import { balances } from './ledger'
import { overdue, upcoming } from './recurring'
import { moneyText } from './text'

export type Tone = 'positive' | 'neutral' | 'warning' | 'critical'
export interface Insight {
  /** Stable for the same finding, so it can be dismissed. */
  id: string
  tone: Tone
  title: string
  body: string
  /** Hash such as '#/budgets'. */
  route: string
  /** Higher is more important. The list is already sorted. */
  score: number
}
export interface InsightOptions { /** Reuse a forecast the page already has. */ forecast?: Forecast; limit?: number }

/** A checking balance below this many cents counts as low. */
export const LOW_BALANCE = 10000

/** Specific observations about recent activity, most important first. Dismissed ids are left out. Amounts are masked in privacy mode. */
export const insights = (data: LedgerData, today: ISODate, options: InsightOptions = {}): Insight[] => {
  if (!data.transactions.length) return []
  const { whole, exact } = moneyText(data)
  const month = monthOf(today)
  const out: Insight[] = []
  const add = (score: number, id: string, tone: Tone, title: string, body: string, route: string) => out.push({ id, tone, title, body, route, score })

  for (const b of budgetOverview(data, month, today).budgets) {
    if (b.state === 'over')
      add(80 + Math.min(10, b.used * 2), `budget-over:${b.budget.id}:${b.start}`, 'warning', `${b.categoryName} is over budget`,
        `You have spent ${whole(b.spent)} of ${whole(b.limit)}, which is ${whole(-b.left)} over with ${plural(b.daysLeft, 'day')} left.`, '#/budgets')
    else if (b.state === 'close' && b.elapsed < 0.8 && b.left > 0)
      add(60, `budget-close:${b.budget.id}:${b.start}`, 'warning', `${b.categoryName} is close to its limit`,
        `${pct(b.used)} is used and ${plural(b.daysLeft, 'day')} remain. Keeping to ${whole(b.safeDaily)} a day stays within budget.`, '#/budgets')
  }

  const first = firstTransactionDate(data, today)
  const past = [1, 2, 3].map((n) => addMonths(today, -n)).filter((d) => monthStart(monthOf(d)) >= first)
  // A few days of spending is too little to call a trend.
  if (past.length >= 2 && today.slice(8) >= '07') {
    const now = byCategory(data, { from: monthStart(month), to: today })
    const before = past.map((d) => new Map(byCategory(data, { from: monthStart(monthOf(d)), to: d }).map((c) => [c.categoryId, c.amount])))
    const spikes = now.map((c) => ({ c, usual: before.reduce((s, m) => s + (m.get(c.categoryId) ?? 0), 0) / before.length }))
      .filter(({ c, usual }) => c.categoryId && usual > 0 && c.amount > usual * 1.4 && c.amount - usual >= 5000)
      .sort((a, b) => b.c.amount - b.usual - (a.c.amount - a.usual)).slice(0, 3)
    for (const { c, usual } of spikes)
      add(65 + Math.min(5, (c.amount - usual) / 20000), `spike:${c.categoryId}:${month}`, 'warning', `${c.name} spending is up ${pct(c.amount / usual - 1)}`,
        `${whole(c.amount)} so far this month. By this day you had usually spent ${whole(usual)}.`, `#/transactions?category=${encodeURIComponent(c.categoryId!)}`)
    const mtd = monthToDate(data, today)
    if (mtd.expensesChange !== null && mtd.expensesChange <= -0.1 && mtd.previous.expenses - mtd.current.expenses >= 5000)
      add(35, `spending-down:${month}`, 'positive', `Spending is down ${pct(-mtd.expensesChange)}`,
        `You have spent ${whole(mtd.current.expenses)} this month, against ${whole(mtd.previous.expenses)} by the same day last month.`, '#/reports')
  }

  const last = addMonthsToMonth(month, -1)
  const [older, newer] = byMonth(data, { from: monthStart(addMonthsToMonth(last, -1)), to: monthEnd(last) })
  if (older.savingsRate !== null && newer.savingsRate !== null && monthStart(older.month) >= first && Math.abs(newer.savingsRate - older.savingsRate) >= 0.05) {
    const up = newer.savingsRate > older.savingsRate
    add(up ? 45 : 58, `savings-rate:${last}`, up ? 'positive' : 'warning', `Your savings rate ${up ? 'rose' : 'fell'} to ${pct(newer.savingsRate)}`,
      `It was ${pct(older.savingsRate)} in ${fmtMonth(older.month)}. In ${fmtMonth(last)} you kept ${whole(newer.net)} of ${whole(newer.income)} income.`, '#/reports')
  }

  for (const r of data.recurring) {
    if (!r.isSubscription || r.paused) continue
    const key = merchantKey(r.name)
    const paid = data.transactions
      .filter((t) => t.type === 'expense' && t.amount > 0 && t.date <= today && (t.recurringId === r.id || (!t.recurringId && merchantKey(t.payee) === key)))
      .sort((a, b) => (a.date < b.date ? -1 : 1))
    const now = paid[paid.length - 1]
    const i = paid.findLastIndex((t) => t.amount !== now?.amount)
    if (i < 0) continue
    const old = paid[i]
    const since = paid[i + 1]
    if (now.amount > old.amount * 1.01 && diffDays(since.date, today) <= 60)
      add(70, `price-rise:${r.id}:${since.date}`, 'warning', `${r.name} went up in price`,
        `It rose from ${exact(old.amount)} to ${exact(now.amount)} on ${fmtDay(since.date)}, an increase of ${pct(changeRatio(now.amount, old.amount)!)}.`, '#/recurring')
  }

  const halfYearAgo = addDays(today, -180)
  const twoWeeksAgo = addDays(today, -14)
  const recent = data.transactions.filter((t) => t.type === 'expense' && t.amount > 0 && t.date <= today && t.date > halfYearAgo)
  const sizes = recent.map((t) => t.amount).sort((a, b) => a - b)
  const large = Math.max(20000, 4 * (sizes[sizes.length >> 1] ?? 0))
  for (const t of recent.filter((x) => !x.recurringId && x.date > twoWeeksAgo && x.amount >= large).sort((a, b) => b.amount - a.amount).slice(0, 2))
    add(50, `large:${t.id}`, 'neutral', `Large purchase at ${t.payee || 'an unnamed merchant'}`,
      `${whole(t.amount)} on ${fmtDay(t.date)}, well above your usual transaction size.`, `#/transactions?q=${encodeURIComponent(t.payee)}`)

  const f = options.forecast ?? forecast(data, today, { months: 3 })
  const soonEnd = addDays(today, 60)
  const soon = f.points.filter((p) => p.date <= soonEnd).reduce((a, b) => (b.spendable < a.spendable ? b : a))
  if (soon.spendable < LOW_BALANCE && f.points[0].spendable > soon.spendable)
    add(soon.spendable < 0 ? 95 : 85, `low-forecast:${monthOf(soon.date)}`, soon.spendable < 0 ? 'critical' : 'warning',
      soon.spendable < 0 ? 'Checking may run out' : 'Checking may run low',
      `At your usual pace, checking and cash reach ${whole(soon.spendable)} around ${fmtDay(soon.date)}.`, '#/cash-flow')
  const full = f.months.filter((m) => !m.partial)
  const outgoings = full.length ? full.reduce((s, m) => s + m.expenses + m.debt, 0) / full.length : 0
  const idle = f.points[0].spendable - outgoings * 3
  if (outgoings > 0 && idle >= 200000)
    add(30, `idle-cash:${month}`, 'neutral', 'You may have idle cash in checking',
      `${whole(f.points[0].spendable)} covers more than three months of outgoings. About ${whole(idle)} could earn interest or go towards a goal.`, '#/accounts')

  for (const g of data.goals.filter((x) => !x.archived)) {
    const s = goalStatus(g, today)
    if (s.state === 'behind')
      add(40, `goal-behind:${g.id}:${month}`, 'warning', `${g.name} is ${plural(-s.monthsAhead!, 'month')} behind`,
        `Saving ${whole(s.requiredMonthly!)} a month instead of ${whole(g.monthly)} would meet the date you set.`, '#/goals')
  }

  const hidden = new Set(data.settings.dismissed)
  return out.filter((i) => !hidden.has(i.id)).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, options.limit)
}

export type NotificationKind = 'overdue' | 'due' | 'reminder' | 'budget' | 'low' | 'backup'
export interface Notification { id: string; kind: NotificationKind; tone: Tone; title: string; body: string; route: string; date?: ISODate }

/** Things needing attention now: overdue, due within 3 days, budgets, low balances and backups. Dismissed ids are left out. */
export const notifications = (data: LedgerData, today: ISODate): Notification[] => {
  const { whole } = moneyText(data)
  const out: Notification[] = []
  const month = monthOf(today)
  const when = (d: ISODate) => (d === today ? 'today' : d === addDays(today, 1) ? 'tomorrow' : `on ${fmtDay(d)}`)
  for (const { recurring: r, date } of overdue(data, today))
    out.push({ id: `overdue:${r.id}:${date}`, kind: 'overdue', tone: 'critical', title: `${r.name} is overdue`, body: `${whole(r.amount)} was ${r.type === 'income' ? 'expected' : 'due'} on ${fmtDate(date)}.`, route: '#/recurring', date })
  for (const { recurring: r, date } of upcoming(data, today, 3)) {
    if (r.type === 'income') continue
    out.push({ id: `due:${r.id}:${date}`, kind: 'due', tone: 'neutral', title: `${r.name} is due ${when(date)}`, body: `${whole(r.amount)}${r.autopay ? ', paid automatically' : ''}.`, route: '#/calendar', date })
  }
  for (const r of data.reminders) {
    if (r.done || r.date > addDays(today, 3)) continue
    out.push({ id: `reminder:${r.id}:${r.date}`, kind: 'reminder', tone: r.date < today ? 'warning' : 'neutral', title: r.title, body: r.date < today ? `Reminder from ${fmtDate(r.date)}.` : `Reminder for ${when(r.date).replace('on ', '')}.`, route: '#/calendar', date: r.date })
  }
  for (const b of budgetOverview(data, month, today).budgets) {
    if (b.state === 'on-track') continue
    const over = b.state === 'over'
    out.push({
      id: `budget-${b.state}:${b.budget.id}:${b.start}`, kind: 'budget', tone: over ? 'warning' : 'neutral', title: `${b.categoryName} is ${over ? 'over budget' : 'close to its limit'}`,
      body: over ? `${whole(-b.left)} over the ${whole(b.limit)} limit.` : `${whole(b.left)} left of ${whole(b.limit)}.`, route: '#/budgets',
    })
  }
  const now = balances(data, today)
  const twoMonthsAgo = addDays(today, -60)
  const active = new Set(data.transactions.filter((t) => t.date > twoMonthsAgo && t.date <= today).flatMap((t) => [t.accountId, t.toAccountId]))
  for (const a of data.accounts) {
    if (a.kind !== 'checking' || a.archived || now[a.id] >= LOW_BALANCE || !active.has(a.id)) continue
    out.push({
      id: `low:${a.id}:${month}`, kind: 'low', tone: now[a.id] < 0 ? 'critical' : 'warning', title: `${a.name} is ${now[a.id] < 0 ? 'overdrawn' : 'running low'}`,
      body: `The balance is ${whole(now[a.id])}.`, route: `#/accounts/${encodeURIComponent(a.id)}`,
    })
  }
  const { lastBackupAt, isSample, dismissed } = data.settings
  const since = lastBackupAt === undefined ? null : diffDays(fromDate(new Date(lastBackupAt)), today)
  if (!isSample && data.transactions.length >= 20 && (since === null || since >= 30))
    out.push({
      id: `backup:${month}`, kind: 'backup', tone: 'warning', title: 'Back up your data',
      body: since === null ? 'Everything is stored only in this browser, and you have no backup yet.' : `Your last backup was ${since} days ago.`, route: '#/settings',
    })
  const rank: Record<Tone, number> = { critical: 0, warning: 1, neutral: 2, positive: 3 }
  const hidden = new Set(dismissed)
  return out.filter((n) => !hidden.has(n.id)).sort((a, b) => rank[a.tone] - rank[b.tone] || ((a.date ?? '9') < (b.date ?? '9') ? -1 : (a.date ?? '9') > (b.date ?? '9') ? 1 : 0))
}
