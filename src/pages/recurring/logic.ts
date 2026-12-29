import { addDays, diffDays } from '@/core/dates'
import type { Cents, ISODate, LedgerData, Recurring, Transaction } from '@/core/types'
import { isFinished, monthlyEquivalent, outstanding } from '@/engine'

export type Group = 'subscription' | 'bill' | 'income' | 'transfer'
export const groupOf = (r: Recurring): Group =>
  r.type === 'income' ? 'income' : r.type === 'transfer' ? 'transfer' : r.isSubscription ? 'subscription' : 'bill'

/** A cost over a year. Rounded from the exact yearly amount, not from the rounded month. */
export const yearlyCost = (r: Pick<Recurring, 'amount' | 'frequency'>): Cents => Math.round(monthlyEquivalent({ ...r, amount: r.amount * 12 }))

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
