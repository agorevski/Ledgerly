import { addDays, addMonths, diffDays, fmtDay, monthEnd, monthOf } from '@/core/dates'
import type { AccountKind, Cents, ISODate, ISOMonth, LedgerData, Recurring, ScenarioItem, Transaction } from '@/core/types'
import { plural } from '@/core/text'
import { payeeKey, savingsRate } from './aggregate'
import { amortize, loanPayment } from './debt'
import { goalSaved, MAX_GOAL_MONTHS } from './goals'
import { balances, isDebt, isLiquid } from './ledger'
import { isFinished, monthlyEquivalent, occurrences } from './recurring'
import { moneyText } from './text'

export interface ForecastPoint {
  date: ISODate
  /** Liquid cash: spendable + savings. */
  balance: Cents
  /** Checking and cash accounts. */
  spendable: Cents
  savings: Cents
}
export interface CashFlowMonth {
  month: ISOMonth
  /** True when the forecast covers only part of the month. */
  partial: boolean
  income: Cents
  /** Everyday, recurring and one-off spending, including purchases put on cards. */
  expenses: Cents
  /** Loan payments and card payments beyond new purchases. */
  debt: Cents
  /** Net moved to investments and other non-liquid accounts; negative when money comes back. */
  transfers: Cents
  /** income − expenses − debt − transfers = change in liquid cash. */
  net: Cents
  endBalance: Cents
}
export interface TypicalSpending {
  /** Median 30-day non-recurring spending, scaled to an average month. */
  monthly: Cents
  /** Part of it that goes on credit cards. */
  onCards: Cents
  /** Days of history it is based on. */
  days: number
}
export interface Forecast {
  /** Today's actual balance is the first point. */
  points: ForecastPoint[]
  start: ISODate
  end: ISODate
  /** Earliest day with the lowest liquid balance. */
  lowest: { date: ISODate; balance: Cents }
  /** Lowest checking-and-cash balance, which can be negative while savings are not. */
  lowestSpendable: { date: ISODate; balance: Cents }
  firstNegative: ISODate | null
  months: CashFlowMonth[]
  /** Average change in liquid cash per month over the whole forecast, one-off purchases included. */
  monthlyCashFlow: Cents
  /** (income − expenses) ÷ income over the forecast; null without income. Debt principal is not an expense. */
  savingsRate: number | null
  /** Months the final liquid balance would cover average expenses and debt payments, excluding one-offs. Null when there are none. */
  coverMonths: number | null
  /** The same measure for today's balance. */
  coverMonthsNow: number | null
  /** Card and loan debt left at the end. Assumes card purchases are paid off as they are made. */
  debtAtEnd: Cents
  typical: TypicalSpending
  /** Sentences to show beside the chart. */
  assumptions: string[]
}

type Kind = 'income' | 'expense' | 'oneoff' | 'debt' | 'transfer' | 'internal'
interface Flow {
  kind: Kind
  /** Signed change in liquid cash. */
  amount: Cents
  /** Signed part of the change that happens in savings. */
  savings: Cents
  /** Payment is limited to what this account still owes. */
  debtId?: string
  /** A chosen saving, not a loss of money available for goals. */
  chosen?: boolean
}
type Money = Pick<Recurring, 'type' | 'amount' | 'accountId' | 'toAccountId'>
interface Context {
  data: LedgerData
  today: ISODate
  end: ISODate
  months: number
  kind: Map<string, AccountKind>
  start: { spendable: Cents; savings: Cents }
  /** Amount owed today per credit card or loan. */
  owed: Map<string, number>
  apr: Map<string, number>
  thirtyDays: number
  typical: TypicalSpending
  cards: Map<string, { charges: Cents; payments: Cents }>
  due: { recurring: Recurring; date: ISODate }[]
  planned: Transaction[]
  /** Days on which each month of the forecast ends. */
  periodEnds: ISODate[]
}

const HISTORY_BUCKETS = 6
const cashLike = (k: AccountKind | undefined) => isLiquid(k) || k === 'credit'
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0
}

const history = (data: LedgerData, today: ISODate, kind: Context['kind']) => {
  const recurringNames = new Set(data.recurring.filter((r) => r.type === 'expense').map((r) => payeeKey(r.name)))
  let first = today
  for (const t of data.transactions) if (t.type !== 'transfer' && t.date < first) first = t.date
  const span = Math.min(HISTORY_BUCKETS * 30, diffDays(first, today) + 1)
  const buckets = Math.floor(span / 30)
  const days = buckets ? buckets * 30 : span
  const totals = Array(Math.max(1, buckets)).fill(0) as number[]
  const perCard = new Map<string, number>()
  let all = 0
  for (const t of data.transactions) {
    const age = diffDays(t.date, today)
    if (t.type !== 'expense' || age < 0 || age >= days || !cashLike(kind.get(t.accountId))) continue
    if (t.recurringId || recurringNames.has(payeeKey(t.payee))) continue
    totals[Math.floor(age / 30)] += t.amount
    all += t.amount
    if (kind.get(t.accountId) === 'credit') perCard.set(t.accountId, (perCard.get(t.accountId) ?? 0) + t.amount)
  }
  // Under 30 days of history: scale up, but treat it as a week at least so one shop does not dominate.
  const thirtyDays = Math.round(Math.max(0, buckets ? median(totals) : (all * 30) / Math.max(7, days)))
  const monthly = Math.round((thirtyDays * 365.25) / 360)
  const share = (v: number) => (all > 0 ? Math.round(monthly * Math.min(1, Math.max(0, v / all))) : 0)
  const cards = new Map([...perCard].map(([id, v]) => [id, share(v)]))
  return { thirtyDays, cards, typical: { monthly, onCards: Math.min(monthly, [...cards.values()].reduce((s, v) => s + v, 0)), days } }
}

const context = (data: LedgerData, today: ISODate, months: number): Context => {
  const kind = new Map(data.accounts.map((a) => [a.id, a.kind]))
  const b = balances(data, today)
  const sum = (test: (k: AccountKind) => boolean) => data.accounts.reduce((s, a) => s + (test(a.kind) ? b[a.id] : 0), 0)
  const h = history(data, today, kind)
  const cards: Context['cards'] = new Map()
  for (const a of data.accounts) {
    if (a.kind !== 'credit') continue
    const c = { charges: h.cards.get(a.id) ?? 0, payments: 0 }
    for (const r of data.recurring) {
      if (r.paused || isFinished(r)) continue
      if (r.type === 'expense' && r.accountId === a.id) c.charges += monthlyEquivalent(r)
      if (r.type === 'transfer' && r.toAccountId === a.id && isLiquid(kind.get(r.accountId))) c.payments += monthlyEquivalent(r)
    }
    cards.set(a.id, c)
  }
  const end = addMonths(today, months)
  return {
    data, today, end, months, kind,
    start: { spendable: sum((k) => k === 'checking' || k === 'cash'), savings: sum((k) => k === 'savings') },
    owed: new Map(data.accounts.filter((a) => isDebt(a.kind) && b[a.id] < 0).map((a) => [a.id, -b[a.id]])),
    apr: new Map(data.accounts.filter((a) => a.kind === 'loan').map((a) => [a.id, a.apr ?? 0])),
    thirtyDays: h.thirtyDays, typical: h.typical, cards,
    due: occurrences(data, '0001-01-01', end),
    planned: data.transactions.filter((t) => t.date > today && t.date <= end),
    periodEnds: Array.from({ length: months }, (_, i) => addMonths(today, i + 1)),
  }
}

/** How a recurring item or future transaction moves liquid cash. */
const toFlow = (ctx: Context, m: Money, recurring: boolean): Flow | null => {
  const from = ctx.kind.get(m.accountId)
  if (m.type !== 'transfer') {
    if (!cashLike(from)) return null
    const amount = m.type === 'income' ? m.amount : -m.amount
    return { kind: m.type, amount, savings: from === 'savings' ? amount : 0 }
  }
  const to = m.toAccountId ? ctx.kind.get(m.toAccountId) : undefined
  if (!from || !to || m.accountId === m.toAccountId) return null
  const savings = (to === 'savings' ? m.amount : 0) - (from === 'savings' ? m.amount : 0)
  if (isLiquid(from) && isLiquid(to)) return { kind: 'internal', amount: 0, savings }
  if (isLiquid(from) && to === 'credit') {
    // New card purchases already left cash on the day they were made, so only the excess is a real outflow.
    const c = ctx.cards.get(m.toAccountId!) ?? { charges: 0, payments: 0 }
    const excess = recurring
      ? c.payments > 0 ? m.amount * Math.max(0, 1 - c.charges / c.payments) : 0
      : Math.max(0, m.amount - c.charges)
    const amount = -Math.round(excess)
    return { kind: 'debt', amount, savings: from === 'savings' ? amount : 0, debtId: m.toAccountId }
  }
  if (cashLike(from) && to === 'loan')
    return { kind: 'debt', amount: -m.amount, savings, debtId: ctx.owed.has(m.toAccountId!) ? m.toAccountId : undefined }
  if (cashLike(from) && !cashLike(to)) return { kind: 'transfer', amount: -m.amount, savings }
  if (isLiquid(to)) return { kind: 'transfer', amount: m.amount, savings }
  return null
}

interface Result { forecast: Forecast; /** Liquid change per forecast month, ignoring chosen savings. */ periodNet: number[] }

const simulate = (ctx: Context, items: ScenarioItem[]): Result => {
  const { data, today, end } = ctx
  const first = addDays(today, 1)
  const flows = new Map<ISODate, Flow[]>()
  const add = (date: ISODate, flow: Flow | null) => {
    if (!flow || date > end) return
    const d = date < first ? first : date
    const list = flows.get(d)
    if (list) list.push(flow)
    else flows.set(d, [flow])
  }
  const monthly = (from: ISODate, make: () => Flow) => {
    for (let k = 0, d = from; d <= end; d = addMonths(from, ++k)) add(d, make())
  }
  const spend = (kind: Kind, amount: Cents): Flow => ({ kind, amount: -amount, savings: 0 })
  const financed = (principal: Cents, apr: number, months: number, from: ISODate) => {
    for (const row of amortize(principal, apr, loanPayment(principal, apr, months)).rows) add(addMonths(from, row.month), spend('expense', row.payment))
  }

  const cancelled = items.flatMap((i) => (i.kind === 'cancel-subscriptions' ? [{ ids: new Set(i.recurringIds), date: i.date }] : []))
  for (const o of ctx.due)
    if (!cancelled.some((c) => c.ids.has(o.recurring.id) && o.date >= c.date)) add(o.date, toFlow(ctx, o.recurring, true))
  for (const t of ctx.planned) add(t.date, toFlow(ctx, t, !!t.recurringId))
  for (const i of items) {
    const from = i.date < first ? first : i.date
    if (i.kind === 'purchase') {
      if (i.installments > 1) financed(i.price, i.apr, i.installments, from)
      else add(from, spend('oneoff', i.price))
    } else if (i.kind === 'car') {
      const loan = Math.max(0, i.price - i.down)
      add(from, spend('oneoff', i.termMonths > 0 ? i.price - loan : i.price))
      if (i.termMonths > 0) financed(loan, i.apr, i.termMonths, from)
      if (i.upkeep) monthly(addMonths(from, 1), () => spend('expense', i.upkeep))
    } else if (i.kind === 'save-more') {
      const goal = data.goals.find((g) => g.id === i.goalId)
      const k = goal?.accountId ? ctx.kind.get(goal.accountId) : undefined
      const leaves = !!k && !isLiquid(k)
      monthly(from, () => (leaves
        ? { kind: 'transfer', amount: -i.monthly, savings: 0, chosen: true }
        : { kind: 'internal', amount: 0, savings: i.monthly, chosen: true }))
    } else if (i.kind === 'extra-debt') {
      if (!ctx.owed.has(i.accountId)) continue
      if (i.lumpSum) add(from, { ...spend('debt', i.lumpSum), debtId: i.accountId })
      if (i.monthly) monthly(from, () => ({ ...spend('debt', i.monthly), debtId: i.accountId }))
    } else if (i.kind === 'income-change') monthly(from, () => ({ kind: 'income', amount: i.monthly, savings: 0 }))
    else if (i.kind === 'expense-change') monthly(from, () => spend('expense', i.monthly))
  }

  const owed = new Map(ctx.owed)
  let { spendable, savings } = ctx.start
  const points: ForecastPoint[] = [{ date: today, balance: spendable + savings, spendable, savings }]
  const months: CashFlowMonth[] = []
  const periodNet = ctx.periodEnds.map(() => 0)
  let period = 0
  let oneoff = 0
  let spent = 0
  const book = (m: CashFlowMonth, f: Flow, amount: Cents, saved: Cents) => {
    spendable += amount - saved
    savings += saved
    if (f.kind === 'income') m.income += amount
    else if (f.kind === 'debt') m.debt -= amount
    else if (f.kind === 'transfer') m.transfers -= amount
    else m.expenses -= amount
    if (f.kind === 'oneoff') oneoff -= amount
    if (!f.chosen) periodNet[period] += amount
  }
  const total = diffDays(today, end)
  for (let n = 1; n <= total; n++) {
    const date = addDays(today, n)
    while (date > ctx.periodEnds[period]) period++
    const month = monthOf(date)
    let m = months[months.length - 1]
    if (m?.month !== month) {
      m = { month, partial: (n === 1 && date.slice(8) !== '01') || monthEnd(month) > end, income: 0, expenses: 0, debt: 0, transfers: 0, net: 0, endBalance: 0 }
      months.push(m)
    }
    for (const [id, apr] of ctx.apr) if (owed.get(id)) owed.set(id, owed.get(id)! * (1 + apr / 36500))
    const everyday = Math.round((ctx.thirtyDays * n) / 30)
    if (everyday !== spent) book(m, { kind: 'expense', amount: 0, savings: 0 }, spent - everyday, 0)
    spent = everyday
    for (const f of flows.get(date) ?? []) {
      let { amount, savings: saved } = f
      if (f.debtId) {
        const due = owed.get(f.debtId) ?? 0
        const pay = Math.min(-amount, Math.ceil(due - 1e-6))
        owed.set(f.debtId, Math.max(0, due - pay))
        amount = -pay
        if (saved) saved = amount
      }
      book(m, f, amount, saved)
    }
    m.endBalance = spendable + savings
    points.push({ date, balance: spendable + savings, spendable, savings })
  }
  for (const m of months) m.net = m.income - m.expenses - m.debt - m.transfers

  const low = (f: (p: ForecastPoint) => Cents) => {
    const p = points.reduce((a, b) => (f(b) < f(a) ? b : a))
    return { date: p.date, balance: f(p) }
  }
  const sum = (f: (m: CashFlowMonth) => Cents) => months.reduce((s, m) => s + f(m), 0)
  const outgoings = (sum((m) => m.expenses + m.debt) - oneoff) / ctx.months
  const cover = (balance: Cents) => (outgoings > 0 ? Math.max(0, balance) / outgoings : null)
  const last = points[points.length - 1].balance
  return {
    periodNet,
    forecast: {
      points, start: today, end, lowest: low((p) => p.balance), lowestSpendable: low((p) => p.spendable),
      firstNegative: points.find((p) => p.balance < 0)?.date ?? null, months,
      monthlyCashFlow: Math.round((last - points[0].balance) / ctx.months),
      savingsRate: savingsRate(sum((m) => m.income), sum((m) => m.expenses)),
      coverMonths: cover(last), coverMonthsNow: cover(points[0].balance),
      debtAtEnd: Math.round([...owed.values()].reduce((s, v) => s + v, 0)),
      typical: ctx.typical, assumptions: assumptions(ctx),
    },
  }
}

const assumptions = (ctx: Context): string[] => {
  const { data, typical, today } = ctx
  const { whole } = moneyText(data)
  const late = ctx.due.filter((o) => o.date <= today).length
  const out = [
    'Balances cover checking, savings and cash accounts.',
    typical.days >= 30
      ? `Everyday spending of about ${whole(typical.monthly)} a month, the median 30 days over the last ${typical.days} days, leaving out recurring items.`
      : typical.monthly > 0
        ? `Everyday spending of about ${whole(typical.monthly)} a month, scaled up from only ${plural(typical.days, 'day')} of history.`
        : 'No everyday spending is included yet because there is too little history.',
    'Budgets and savings goals are not subtracted, because that spending is already counted and goal money stays in your accounts.',
    'No interest, investment growth or price changes are included.',
  ]
  if (ctx.cards.size)
    out.push('Card purchases reduce cash on the day they are made. Card payments only reduce it by the part above your usual card spending, until today’s card balance is cleared.')
  if (late) out.push(`${plural(late, 'unposted item')} due by ${fmtDay(today)} ${late === 1 ? 'is' : 'are'} assumed to go through tomorrow.`)
  if (!data.recurring.some((r) => r.type === 'income' && !r.paused && !isFinished(r)))
    out.push('No recurring income is set up, so none is included.')
  return out
}

export interface ForecastOptions { /** Whole months ahead, default 12. */ months?: number }
const monthsOf = (o: ForecastOptions) => Math.max(1, Math.round(o.months ?? 12))

/** Daily projection of liquid cash from recurring items, entered future transactions and typical everyday spending. */
export const forecast = (data: LedgerData, today: ISODate, options: ForecastOptions = {}): Forecast =>
  simulate(context(data, today, monthsOf(options)), []).forecast

export interface GoalShift {
  goalId: string
  name: string
  before: ISODate | null
  after: ISODate | null
  /** Positive = finishes sooner, negative = later. Null when either finish is unknown. */
  monthsSooner: number | null
}
export interface WhatIf {
  /** Identical to forecast(data, today, options). */
  baseline: Forecast
  scenario: Forecast
  /** scenario − baseline */
  change: { endBalance: Cents; lowest: Cents; monthlyCashFlow: Cents; savingsRate: number | null; coverMonths: number | null; debtAtEnd: Cents }
  goals: GoalShift[]
  /** How decisions are modelled, in addition to scenario.assumptions. */
  assumptions: string[]
}

const goalShifts = (ctx: Context, items: ScenarioItem[], base: number[], next: number[]): GoalShift[] => {
  const { data, today } = ctx
  const goals = data.goals.filter((g) => !g.archived).map((g) => ({ g, left: g.target - goalSaved(g, today) })).filter((x) => x.left > 0)
  const fromCash = (id: string | undefined) => !id || isLiquid(ctx.kind.get(id))
  const planned = goals.reduce((s, { g }) => s + (fromCash(g.accountId) ? Math.max(0, g.monthly) : 0), 0)
  const slack = Math.max(0, base.reduce((s, v) => s + v, 0) / base.length - planned)
  const delta = next.map((v, i) => v - base[i])
  const later = delta.slice(-3).reduce((s, v) => s + v, 0) / Math.min(3, delta.length)
  const cuts: number[] = []
  let short = 0
  for (let k = 0; k < MAX_GOAL_MONTHS; k++) {
    short = Math.max(0, short - (k < delta.length ? delta[k] : later))
    short -= Math.min(short, slack)
    const cut = Math.min(short, planned)
    short -= cut
    cuts.push(planned ? cut / planned : 0)
  }
  const extras = items.flatMap((i) => (i.kind === 'save-more' && i.goalId ? [i] : []))
  const finish = ({ g, left }: (typeof goals)[number], changed: boolean) => {
    for (let k = 1; k <= MAX_GOAL_MONTHS; k++) {
      const date = addMonths(today, k)
      left -= Math.max(0, g.monthly) * (changed && fromCash(g.accountId) ? 1 - cuts[k - 1] : 1)
      if (changed) for (const i of extras) if (i.goalId === g.id && i.date <= date) left -= i.monthly
      if (left <= 1e-6) return k
    }
    return null
  }
  return goals.map((x) => {
    const a = finish(x, false)
    const b = finish(x, true)
    return {
      goalId: x.g.id, name: x.g.name, before: a === null ? null : addMonths(today, a), after: b === null ? null : addMonths(today, b),
      monthsSooner: a === null || b === null ? null : a - b,
    }
  })
}

/**
 * Applies enabled decisions to the forecast. With none enabled the scenario equals the baseline exactly.
 * Decisions dated in the past start tomorrow.
 */
export const whatIf = (data: LedgerData, items: ScenarioItem[], today: ISODate, options: ForecastOptions = {}): WhatIf => {
  const ctx = context(data, today, monthsOf(options))
  const on = items.filter((i) => i.enabled)
  const a = simulate(ctx, [])
  const b = simulate(ctx, on)
  const minus = (x: number | null, y: number | null) => (x === null || y === null ? null : x - y)
  const end = (f: Forecast) => f.points[f.points.length - 1].balance
  const has = (...kinds: ScenarioItem['kind'][]) => on.some((i) => kinds.includes(i.kind))
  const notes: string[] = []
  if (has('purchase', 'car')) notes.push('Purchases, down payments and installments count as spending. The first installment is due a month after the purchase.')
  if (has('save-more')) notes.push('Saving more moves money from checking to savings, so total cash stays the same.')
  if (has('extra-debt')) notes.push('Extra debt payments stop once the debt is cleared, and so do its regular payments.')
  if (on.length && data.goals.some((g) => !g.archived))
    notes.push('Goals slip only when a decision costs more than the money left over each month. Extra money speeds up a goal only through a save-more decision for that goal.')
  return {
    baseline: a.forecast, scenario: b.forecast,
    change: {
      endBalance: end(b.forecast) - end(a.forecast), lowest: b.forecast.lowest.balance - a.forecast.lowest.balance,
      monthlyCashFlow: b.forecast.monthlyCashFlow - a.forecast.monthlyCashFlow,
      savingsRate: minus(b.forecast.savingsRate, a.forecast.savingsRate), coverMonths: minus(b.forecast.coverMonths, a.forecast.coverMonths),
      debtAtEnd: b.forecast.debtAtEnd - a.forecast.debtAtEnd,
    },
    goals: goalShifts(ctx, on, a.periodNet, b.periodNet), assumptions: notes,
  }
}
