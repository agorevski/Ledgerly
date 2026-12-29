import { addDays, addMonths, addMonthsToMonth, diffDays, monthEnd, monthOf, monthStart, monthsBetween, parts, toDate } from '@/core/dates'
import type { Cents, Frequency, ISODate, LedgerData, Recurring, Transaction } from '@/core/types'
import { classifyFlow, kindLookup } from './flows'
import { isDebt } from './ledger'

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

/** Scheduled date of the occurrence a recurring transaction pays. A late payment keeps its scheduled date. */
export const occurrenceDate = (t: Pick<Transaction, 'id' | 'date' | 'recurringId'>): ISODate => {
  const prefix = `rec:${t.recurringId}:`
  return t.recurringId && t.id.startsWith(prefix) ? t.id.slice(prefix.length) : t.date
}

/** `recurringId|date` of every occurrence that already has a transaction. */
const postedKeys = (data: Pick<LedgerData, 'transactions'>) => {
  const keys = new Set<string>()
  for (const t of data.transactions) if (t.recurringId) keys.add(`${t.recurringId}|${occurrenceDate(t)}`)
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

/** First scheduled date on or after `from`, ignoring endDate. */
export const firstScheduled = (r: Recurring, from: ISODate): ISODate => schedule(r, from).next().value as ISODate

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

/** Occurrence dates of a series that already have a transaction. */
export const postedDates = (data: Pick<LedgerData, 'transactions'>, id: string): Set<ISODate> =>
  new Set(data.transactions.filter((t) => t.recurringId === id).map(occurrenceDate))

/** The item with nextDate moved to its first scheduled, unposted date on or after `from`. */
export const realign = (data: Pick<LedgerData, 'transactions'>, r: Recurring, from: ISODate): Recurring =>
  skipPosted({ ...r, nextDate: firstScheduled(r, from) }, postedKeys(data))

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

/** A date before any ledger entry, for ranges that include everything still outstanding. */
export const EARLIEST: ISODate = '0001-01-01'

/** Every unposted occurrence up to and including `to`, however late. */
export const outstanding = (data: LedgerData, to: ISODate): Occurrence[] => occurrences(data, EARLIEST, to)

/** Unposted occurrences dated before today. */
export const overdue = (data: LedgerData, today: ISODate): Occurrence[] => outstanding(data, addDays(today, -1))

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

export interface RecurringBalance {
  /** Monthly payments to credit cards and loans. */
  debtPayments: Cents
  /**
   * Income − expenses − transfers a month, before other spending. A card or loan payment first repays the recurring
   * charges on that account, such as subscriptions on a card or interest on a loan, which already count as expenses.
   * Only the rest of it is subtracted, as in the forecast.
   */
  leftOver: Cents
}
export const recurringBalance = (data: LedgerData): RecurringBalance => {
  const kindOf = kindLookup(data.accounts)
  const totals = recurringTotals(data)
  const charges = new Map<string, Cents>()
  const payments = new Map<string, Cents>()
  const add = (map: Map<string, Cents>, id: string, v: Cents) => map.set(id, (map.get(id) ?? 0) + v)
  for (const r of data.recurring) {
    if (r.paused || isFinished(r)) continue
    if (r.type === 'expense' && isDebt(kindOf(r.accountId))) add(charges, r.accountId, monthlyEquivalent(r))
    else if (classifyFlow(kindOf, r) === 'debtPayment') add(payments, r.toAccountId!, monthlyEquivalent(r))
  }
  let debtPayments = 0
  let repaid = 0
  for (const [id, paid] of payments) {
    debtPayments += paid
    repaid += Math.min(paid, charges.get(id) ?? 0)
  }
  return { debtPayments, leftOver: totals.income - totals.expenses - (totals.transfers - repaid) }
}
