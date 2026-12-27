import { addDays, monthEnd, monthOf, monthStart } from '@/core/dates'
import type { Cents, ISODate, ISOMonth, LedgerData, Recurring, Transaction } from '@/core/types'
import { isDebt, occurrences } from '@/engine'

export interface BillRow {
  key: string
  name: string
  amount: Cents
  /** Scheduled date. */
  date: ISODate
  /** Set while the bill is unpaid. */
  recurring?: Recurring
  /** Set once it is paid. */
  transaction?: Transaction
}

/** Expenses and debt payments. Income and moves between your own savings are not bills. */
const billTest = (data: LedgerData) => {
  const debts = new Set(data.accounts.filter((a) => isDebt(a.kind)).map((a) => a.id))
  return (r: Pick<Recurring, 'type' | 'toAccountId'>) => r.type === 'expense' || (r.type === 'transfer' && !!r.toAccountId && debts.has(r.toAccountId))
}

const unpaid = (data: LedgerData, from: ISODate, to: ISODate): BillRow[] => {
  const isBill = billTest(data)
  return occurrences(data, from, to).filter((o) => isBill(o.recurring))
    .map(({ recurring, date }) => ({ key: `${recurring.id}|${date}`, name: recurring.name, amount: recurring.amount, date, recurring }))
}

/** Overdue bills and those due through today + days, by date. */
export const billsDue = (data: LedgerData, today: ISODate, days: number): BillRow[] => unpaid(data, '0001-01-01', addDays(today, days))

/** Every bill scheduled in a month. Unpaid first, then paid by date. A late payment stays in the month it was due. */
export const billsOfMonth = (data: LedgerData, month: ISOMonth): BillRow[] => {
  const isBill = billTest(data)
  const paid = data.transactions.flatMap((t): BillRow[] => {
    if (!t.recurringId || !isBill(t)) return []
    const prefix = `rec:${t.recurringId}:`
    const date = t.id.startsWith(prefix) ? t.id.slice(prefix.length) : t.date
    return monthOf(date) === month ? [{ key: t.id, name: t.payee, amount: t.amount, date, transaction: t }] : []
  })
  return [...unpaid(data, monthStart(month), monthEnd(month)), ...paid.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))]
}

export const totalOf = (rows: BillRow[]): Cents => rows.reduce((s, r) => s + r.amount, 0)
