import { addDays, addMonths, diffDays, monthOf, monthStart, parts } from '@/core/dates'
import type { Cents, Frequency, ISODate, LedgerData, Recurring, Transaction } from '@/core/types'
import { firstScheduled, isFinished, monthlyEquivalent, outstanding } from '@/engine'

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', quarterly: 'Every 3 months', yearly: 'Yearly',
}

export type Group = 'subscription' | 'bill' | 'income' | 'transfer'
export const groupOf = (r: Recurring): Group =>
  r.type === 'income' ? 'income' : r.type === 'transfer' ? 'transfer' : r.isSubscription ? 'subscription' : 'bill'

/** A cost over a year. Rounded from the exact yearly amount, not from the rounded month. */
export const yearlyCost = (r: Pick<Recurring, 'amount' | 'frequency'>): Cents => Math.round(monthlyEquivalent({ ...r, amount: r.amount * 12 }))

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
  for (const o of outstanding(data, addDays(today, 370))) {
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
