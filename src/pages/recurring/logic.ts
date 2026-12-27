import { addDays, addMonths, diffDays, monthEnd, monthOf, monthStart, parts } from '@/core/dates'
import type { Cents, Frequency, ISODate, LedgerData, Recurring, Transaction } from '@/core/types'
import { advance, isDebt, isFinished, isLiquid, monthlyEquivalent, occurrences, payeeKey } from '@/engine'

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', quarterly: 'Every 3 months', yearly: 'Yearly',
}

export type Group = 'subscription' | 'bill' | 'income' | 'transfer'
export const groupOf = (r: Recurring): Group =>
  r.type === 'income' ? 'income' : r.type === 'transfer' ? 'transfer' : r.isSubscription ? 'subscription' : 'bill'

/** A cost over a year. Rounded from the exact yearly amount, not from the rounded month. */
export const yearlyCost = (r: Pick<Recurring, 'amount' | 'frequency'>): Cents => Math.round(monthlyEquivalent({ ...r, amount: r.amount * 12 }))

/** First scheduled date on or after `from`, ignoring endDate. */
export const firstScheduled = (r: Recurring, from: ISODate): ISODate => advance(r, addDays(from, -1)).nextDate

/** Occurrence dates of a series that already have a transaction. */
export const postedDates = (transactions: Transaction[], id: string): Set<ISODate> => {
  const prefix = `rec:${id}:`
  return new Set(transactions.filter((t) => t.recurringId === id).map((t) => (t.id.startsWith(prefix) ? t.id.slice(prefix.length) : t.date)))
}

/** The item with nextDate moved to its first scheduled, unposted date on or after `from`. */
export const realign = (transactions: Transaction[], r: Recurring, from: ISODate): Recurring => {
  const posted = postedDates(transactions, r.id)
  let next = firstScheduled(r, from)
  while (posted.has(next)) next = firstScheduled(r, addDays(next, 1))
  return { ...r, nextDate: next }
}

export interface ScheduleInput { frequency: Frequency; nextDate: ISODate; /** Twice a month only: the day other than nextDate's. */ otherDay: number }

/** What the form shows for the second day: whichever scheduled day nextDate is not. */
export const otherDayOf = (r: Recurring): number => {
  const first = parts(r.startDate).d
  if (r.frequency !== 'semimonthly') return first <= 15 ? Math.min(first + 15, 31) : first - 15
  const second = r.secondDay ?? (first <= 15 ? first + 15 : first - 15)
  const onFirst = addMonths(monthStart(monthOf(r.nextDate)), 0, first) === r.nextDate
  return onFirst ? second : first
}

/**
 * Start and next dates for a schedule entered as "the next one is on this date".
 * The original anchor is kept while it still produces that date, so a series on the 31st stays on the 31st.
 */
export const resolveSchedule = (input: ScheduleInput, original?: Recurring): Pick<Recurring, 'frequency' | 'startDate' | 'nextDate' | 'secondDay'> => {
  const { frequency, nextDate, otherDay } = input
  if (original && original.frequency === frequency && firstScheduled(original, nextDate) === nextDate
    && (frequency !== 'semimonthly' || otherDayOf({ ...original, nextDate }) === otherDay))
    return { frequency, startDate: original.startDate, nextDate, secondDay: original.secondDay }
  return { frequency, startDate: nextDate, nextDate, secondDay: frequency === 'semimonthly' ? otherDay : undefined }
}

/** The next few dates of a schedule, for a preview. */
export const previewDates = (r: Recurring, count = 3): ISODate[] => {
  const out: ISODate[] = []
  for (let d = firstScheduled(r, r.nextDate); out.length < count && !(r.endDate && d > r.endDate); d = firstScheduled(r, addDays(d, 1))) out.push(d)
  return out
}

export type StatusKind = 'paused' | 'ended' | 'overdue' | 'today' | 'soon' | 'scheduled'
export interface SeriesStatus {
  kind: StatusKind
  /** First outstanding occurrence; null when paused or ended. */
  next: ISODate | null
  overdue: number
}

/** Status of every series, from the same outstanding occurrences the calendar shows. */
export const statuses = (data: LedgerData, today: ISODate): Map<string, SeriesStatus> => {
  const first = new Map<string, { next: ISODate; overdue: number }>()
  for (const o of occurrences(data, '0001-01-01', addDays(today, 370))) {
    const s = first.get(o.recurring.id)
    if (!s) first.set(o.recurring.id, { next: o.date, overdue: o.date < today ? 1 : 0 })
    else if (o.date < today) s.overdue++
  }
  return new Map(data.recurring.map((r): [string, SeriesStatus] => {
    if (r.paused) return [r.id, { kind: 'paused', next: null, overdue: 0 }]
    const s = first.get(r.id)
    if (isFinished(r)) return [r.id, { kind: 'ended', next: null, overdue: 0 }]
    // Nothing within a year still has a date to show, for example a yearly item paid far ahead.
    const next = s?.next ?? r.nextDate
    const kind = s?.overdue ? 'overdue' : next === today ? 'today' : diffDays(today, next) <= 7 ? 'soon' : 'scheduled'
    return [r.id, { kind, next, overdue: s?.overdue ?? 0 }]
  }))
}

export interface PriceChange { date: ISODate; from: Cents; to: Cents }
export interface PriceHistory { payments: Transaction[]; changes: PriceChange[]; total: Cents }

/** Posted transactions of a series, oldest first, and each date the amount changed. */
export const priceHistory = (transactions: Transaction[], id: string, today: ISODate): PriceHistory => {
  const payments = transactions.filter((t) => t.recurringId === id && t.date <= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt))
  const changes = payments.flatMap((t, i) => (i && t.amount !== payments[i - 1].amount ? [{ date: t.date, from: payments[i - 1].amount, to: t.amount }] : []))
  return { payments, changes, total: payments.reduce((s, t) => s + t.amount, 0) }
}

export interface Suggestion {
  /** Stable, so ignoring it lasts. Stored in settings.dismissed. */
  key: string
  recurring: Omit<Recurring, 'id'>
  transactionIds: string[]
  count: number
  lastDate: ISODate
  /** False when the amount varies, as with utilities. */
  steady: boolean
}

export const suggestionKey = (t: Pick<Transaction, 'type' | 'payee' | 'accountId' | 'toAccountId'>) =>
  `recurring-suggestion:${t.type}:${payeeKey(t.payee)}${t.type === 'transfer' ? `:${t.accountId}:${t.toAccountId}` : ''}`

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
const mode = (v: number[]) => {
  const n = new Map<number, number>()
  for (const x of v) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n].reduce((a, b) => (b[1] >= a[1] ? b : a))[0]
}

const RHYTHMS: { frequency: Frequency; min: number; max: number; days: number; need: number; spread: number }[] = [
  { frequency: 'weekly', min: 6, max: 8, days: 7, need: 4, spread: 0.1 },
  { frequency: 'biweekly', min: 13, max: 15, days: 14, need: 4, spread: 0.1 },
  { frequency: 'monthly', min: 26, max: 35, days: 30, need: 3, spread: 0.25 },
  { frequency: 'quarterly', min: 85, max: 97, days: 91, need: 3, spread: 0.25 },
  { frequency: 'yearly', min: 355, max: 375, days: 365, need: 2, spread: 0.1 },
]

/** Two fixed days a month, about half a month apart. */
const twiceAMonth = (dates: ISODate[]): [number, number] | null => {
  if (dates.length < 4) return null
  const days = dates.map((d) => parts(d).d)
  const early = days.filter((_, i) => i % 2 === 0)
  const late = days.filter((_, i) => i % 2 === 1)
  const [a, b] = [mode(early), mode(late)]
  const near = (list: number[], m: number) => list.every((d) => Math.abs(d - m) <= 3)
  return a !== b && near(early, a) && near(late, b) && dates.slice(1).every((d, i) => { const n = diffDays(dates[i], d); return n >= 11 && n <= 19 }) ? [a, b] : null
}

const rhythmOf = (rows: Transaction[], today: ISODate) => {
  const dates = rows.map((t) => t.date)
  if (dates.length < 2 || new Set(dates).size !== dates.length) return null
  const gaps = dates.slice(1).map((d, i) => diffDays(dates[i], d))
  const amounts = rows.map((t) => t.amount)
  const middle = median(amounts)
  const spread = middle > 0 ? median(amounts.map((a) => Math.abs(a - middle))) / middle : 1
  const last = dates[dates.length - 1]
  const fresh = (days: number) => diffDays(last, today) <= days * 1.5 + 3
  const typical = median(gaps)
  // A fixed 14-day rhythm also looks like two loose days a month, so exact fortnights are tried first.
  const exact = gaps.every((g) => g === 14)
  const pair = exact ? null : twiceAMonth(dates)
  if (pair && spread <= 0.1 && fresh(16)) return { frequency: 'semimonthly' as const, days: 15, pair, spread }
  const r = RHYTHMS.find((x) => typical >= x.min && typical <= x.max)
  if (!r || rows.length < r.need || spread > r.spread || !fresh(r.days)) return null
  if (gaps.filter((g) => g >= r.min && g <= r.max).length / gaps.length < 0.75) return null
  return { frequency: r.frequency, days: r.days, pair: null, spread }
}

/** Latest date on or near `date` whose month really has `day`, stepping back whole periods so that a series on the 31st keeps its anchor. */
const anchorNear = (date: ISODate, day: number, every: number): ISODate => {
  const first = monthStart(monthOf(date))
  for (let k = 0; k < 12; k++) {
    const d = addMonths(first, -k * every, day)
    if (parts(d).d === day) return d
  }
  return addMonths(first, 0, day)
}

/** Payments that repeat on a regular rhythm but are not linked to a recurring item yet. */
export const detectRecurring = (data: LedgerData, today: ISODate): Suggestion[] => {
  // A renamed item still covers the merchant name on its linked transactions.
  const known = new Set([...data.recurring.map((r) => suggestionKey({ ...r, payee: r.name })), ...data.transactions.filter((t) => t.recurringId).map(suggestionKey)])
  const closed = new Set(data.accounts.filter((a) => a.archived).map((a) => a.id))
  // Loan interest and dividends book themselves against the loan or investment; they are not bills or pay to plan for.
  const everyday = new Set(data.accounts.filter((a) => isLiquid(a.kind) || a.kind === 'credit').map((a) => a.id))
  const from = addDays(today, -800)
  const groups = new Map<string, Transaction[]>()
  for (const t of data.transactions) {
    if (t.recurringId || t.date > today || t.date < from || t.amount <= 0 || !t.payee.trim()) continue
    if (closed.has(t.accountId) || (t.toAccountId && closed.has(t.toAccountId))) continue
    if (t.type !== 'transfer' && !everyday.has(t.accountId)) continue
    const k = suggestionKey(t)
    if (known.has(k)) continue
    const g = groups.get(k)
    if (g) g.push(t)
    else groups.set(k, [t])
  }
  const names = new Map(data.categories.map((c) => [c.id, c.name]))
  const out: Suggestion[] = []
  for (const [key, all] of groups) {
    all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt))
    const recent = all.filter((t) => t.date > addDays(today, -400))
    // A shop can have both a membership and ordinary purchases, so repeated exact amounts are also tried alone.
    const amounts = [...new Set(all.map((t) => t.amount))].map((a) => all.filter((t) => t.amount === a)).filter((g) => g.length >= 3)
    const candidates = [recent, all, ...amounts.sort((a, b) => b.length - a.length)]
    for (const rows of candidates) {
      const r = rhythmOf(rows, today)
      // Transfers of a different size each time are top-ups, not a plan.
      if (!r || (rows[0].type === 'transfer' && !isDebtPayment(data, rows[0]) && r.spread > 0.1)) continue
      const last = rows[rows.length - 1]
      const { type, accountId, toAccountId, categoryId } = last
      const months = r.frequency === 'monthly' || r.frequency === 'quarterly' || r.frequency === 'yearly'
      const monthEnds = rows.every((t) => t.date === monthEnd(monthOf(t.date)))
      const day = r.pair ? r.pair[0] : monthEnds ? 31 : mode(rows.map((t) => parts(t.date).d))
      const startDate = months || r.pair ? anchorNear(last.date, day, r.frequency === 'quarterly' ? 3 : r.frequency === 'yearly' ? 12 : 1) : last.date
      const base: Omit<Recurring, 'id'> = {
        name: last.payee.trim(), type, amount: last.amount, accountId, ...(type === 'transfer' ? { toAccountId } : categoryId ? { categoryId } : {}),
        frequency: r.frequency, startDate, ...(r.pair ? { secondDay: r.pair[1] } : {}), nextDate: startDate, autopay: false,
        isSubscription: type === 'expense' && r.spread < 0.05 && /subscription|streaming/i.test(names.get(categoryId ?? '') ?? ''), paused: false,
      }
      // Half a period on, so that a payment a few days early or late does not count as the next one.
      const nextDate = firstScheduled({ ...base, id: '' }, addDays(last.date, Math.floor(r.days / 2)))
      out.push({ key, recurring: { ...base, nextDate }, transactionIds: rows.map((t) => t.id), count: rows.length, lastDate: last.date, steady: r.spread < 0.02 })
      break
    }
  }
  return out.sort((a, b) => monthlyEquivalent(b.recurring) - monthlyEquivalent(a.recurring))
}

/** Card and loan payments are bills to the user, although they are transfers in the ledger. */
export const isDebtPayment = (data: Pick<LedgerData, 'accounts'>, r: Pick<Recurring, 'type' | 'toAccountId'>) =>
  r.type === 'transfer' && isDebt(data.accounts.find((a) => a.id === r.toAccountId)?.kind)
