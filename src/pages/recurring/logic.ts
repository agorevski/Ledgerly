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
export interface PriceHistory { linked: number; payments: Transaction[]; changes: PriceChange[]; total: Cents }

/** All links count for deletion; only posted payments contribute to price history. */
export const priceHistories = (recurring: Recurring[], transactions: Transaction[], today: ISODate) => {
  const histories = new Map<string, PriceHistory>()
  for (const r of recurring) histories.set(r.id, { linked: 0, payments: [], changes: [], total: 0 })
  for (const t of transactions) {
    if (!t.recurringId) continue
    const history = histories.get(t.recurringId)
    if (!history) continue
    history.linked++
    if (t.date > today) continue
    history.payments.push(t)
    history.total += t.amount
  }
  for (const { payments, changes } of histories.values()) {
    payments.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt))
    for (let i = 1; i < payments.length; i++) {
      const from = payments[i - 1].amount
      const { date, amount: to } = payments[i]
      if (from !== to) changes.push({ date, from, to })
    }
  }
  return histories
}
