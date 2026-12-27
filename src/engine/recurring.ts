import { addDays, addMonths, addMonthsToMonth, diffDays, monthEnd, monthOf, monthsBetween, parts, toDate } from '@/core/dates'
import type { Cents, Frequency, ISODate, LedgerData, Recurring, Transaction } from '@/core/types'

const PER_YEAR: Record<Frequency, number> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12, quarterly: 4, yearly: 1 }

/** Scheduled dates on or after `from`, without end. Always measured from startDate so month ends never drift. */
function* schedule(r: Recurring, from: ISODate): Generator<ISODate> {
  const start = r.startDate
  if (r.frequency === 'weekly' || r.frequency === 'biweekly') {
    const step = r.frequency === 'weekly' ? 7 : 14
    for (let k = Math.max(0, Math.ceil(diffDays(start, from) / step)); ; k++) yield addDays(start, k * step)
  }
  if (r.frequency === 'semimonthly') {
    const first = parts(start).d
    const second = r.secondDay ?? (first <= 15 ? first + 15 : first - 15)
    const days = [...new Set([Math.min(first, second), Math.max(first, second)])]
    for (let m = monthOf(from > start ? from : start); ; m = addMonthsToMonth(m, 1)) {
      const end = monthEnd(m)
      const dates = new Set(days.map((d) => addMonths(`${m}-01`, 0, d)))
      for (const d of dates) if (d >= start && d >= from && d <= end) yield d
    }
  }
  const every = r.frequency === 'monthly' ? 1 : r.frequency === 'quarterly' ? 3 : 12
  for (let k = Math.max(0, Math.floor(monthsBetween(monthOf(start), monthOf(from)) / every)); ; k++) {
    const d = addMonths(start, k * every)
    if (!(d < from)) yield d
  }
}

/** Every scheduled date in a range, posted or not. Respects startDate and endDate, ignores paused. */
export const scheduleDates = (r: Recurring, from: ISODate, to: ISODate): ISODate[] => {
  const last = r.endDate && r.endDate < to ? r.endDate : to
  const out: ISODate[] = []
  for (const d of schedule(r, from)) {
    if (d > last) break
    out.push(d)
  }
  return out
}

/** Scheduled dates in a range from nextDate on. None while paused. nextDate is a lower bound, not an extra date. */
export const occurrenceDates = (r: Recurring, from: ISODate, to: ISODate): ISODate[] =>
  r.paused ? [] : scheduleDates(r, from > r.nextDate ? from : r.nextDate, to)

/** Fixed id for the transaction of one occurrence, so posting twice can only overwrite. */
export const occurrenceId = (recurringId: string, date: ISODate) => `rec:${recurringId}:${date}`

/** `recurringId|date` of every occurrence that already has a transaction. */
const postedKeys = (data: LedgerData) => {
  const keys = new Set<string>()
  for (const t of data.transactions) {
    if (!t.recurringId) continue
    const prefix = `rec:${t.recurringId}:`
    keys.add(`${t.recurringId}|${t.id.startsWith(prefix) ? t.id.slice(prefix.length) : t.date}`)
  }
  return keys
}

export interface Occurrence { recurring: Recurring; date: ISODate }

/** Unposted occurrences of every active item in a range, by date. */
export const occurrences = (data: LedgerData, from: ISODate, to: ISODate): Occurrence[] => {
  const posted = postedKeys(data)
  return data.recurring
    .flatMap((r) => occurrenceDates(r, from, to).filter((d) => !posted.has(`${r.id}|${d}`)).map((date) => ({ recurring: r, date })))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

/** The item moved past `after` (default: its nextDate). May land after endDate, which means it has finished. */
export const advance = (r: Recurring, after: ISODate = r.nextDate): Recurring => ({
  ...r, nextDate: schedule(r, addDays(after, 1)).next().value as ISODate,
})

/** True when no occurrence is left before endDate. */
export const isFinished = (r: Recurring): boolean =>
  !!r.endDate && !((schedule(r, r.nextDate).next().value as ISODate) <= r.endDate)

const skipPosted = (r: Recurring, posted: Set<string>): Recurring => {
  for (const d of schedule(r, r.nextDate)) if (!posted.has(`${r.id}|${d}`)) return d === r.nextDate ? r : { ...r, nextDate: d }
  return r
}

/** Transaction for one occurrence. Pending until the user clears it; pass overrides to adjust amount, date or status. */
export const buildTransaction = (r: Recurring, date: ISODate, overrides: Partial<Omit<Transaction, 'id' | 'recurringId'>> = {}): Transaction => ({
  date, type: r.type, amount: r.amount, accountId: r.accountId,
  ...(r.type === 'transfer' ? { toAccountId: r.toAccountId } : { categoryId: r.categoryId }),
  payee: r.name, tags: [], status: 'pending', createdAt: toDate(date).getTime(),
  ...overrides, id: occurrenceId(r.id, date), recurringId: r.id,
})

/**
 * Rows to save when the user pays an occurrence, or null if it was already posted.
 * Paying a later one first leaves earlier ones outstanding.
 */
export const postOccurrence = (
  data: LedgerData, r: Recurring, date: ISODate, overrides?: Parameters<typeof buildTransaction>[2],
): { transaction: Transaction; recurring: Recurring } | null => {
  const posted = postedKeys(data)
  if (posted.has(`${r.id}|${date}`)) return null
  posted.add(`${r.id}|${date}`)
  return { transaction: buildTransaction(r, date, overrides), recurring: skipPosted(r, posted) }
}

/** The item with its first outstanding occurrence skipped. */
export const skipNext = (data: LedgerData, r: Recurring): Recurring => {
  const posted = postedKeys(data)
  return skipPosted(advance(skipPosted(r, posted)), posted)
}

/**
 * Everything autopay should post by today: new transactions plus the advanced items. Save both in one commit.
 * Running it again after saving returns nothing.
 */
export const autopayDue = (data: LedgerData, today: ISODate): { transactions: Transaction[]; recurring: Recurring[] } => {
  const posted = postedKeys(data)
  const transactions: Transaction[] = []
  const recurring: Recurring[] = []
  for (const r of data.recurring) {
    if (!r.autopay) continue
    const due = occurrenceDates(r, r.nextDate, today)
    if (!due.length) continue
    for (const d of due) if (!posted.has(`${r.id}|${d}`)) transactions.push(buildTransaction(r, d))
    recurring.push(advance(r, today))
  }
  return { transactions, recurring }
}

/** Unposted occurrences dated before today. */
export const overdue = (data: LedgerData, today: ISODate): Occurrence[] => occurrences(data, '0001-01-01', addDays(today, -1))

/** Unposted occurrences from today through today + days. */
export const upcoming = (data: LedgerData, today: ISODate, days = 30): Occurrence[] => occurrences(data, today, addDays(today, days))

/** Average monthly amount, e.g. weekly × 52 ÷ 12. */
export const monthlyEquivalent = (r: Pick<Recurring, 'amount' | 'frequency'>): Cents => Math.round((r.amount * PER_YEAR[r.frequency]) / 12)

/** Monthly equivalents of active items by type. Subscriptions are also included in expenses. */
export const recurringTotals = (data: LedgerData): { income: Cents; expenses: Cents; transfers: Cents; subscriptions: Cents } => {
  const t = { income: 0, expenses: 0, transfers: 0, subscriptions: 0 }
  for (const r of data.recurring) {
    if (r.paused || isFinished(r)) continue
    const m = monthlyEquivalent(r)
    t[r.type === 'income' ? 'income' : r.type === 'expense' ? 'expenses' : 'transfers'] += m
    if (r.isSubscription && r.type === 'expense') t.subscriptions += m
  }
  return t
}
