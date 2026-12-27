import { addDays } from '@/core/dates'
import type { AccountKind, Cents, ISODate, ISOMonth, LedgerData, TxType } from '@/core/types'
import { isLiquid, LOW_BALANCE, occurrences, sampleDates, valuesAt, type Forecast, type ForecastPoint } from '@/engine'

/** 'all' is checking, savings and cash. 'spendable' leaves out savings. */
export type Measure = 'all' | 'spendable'
export const valueOf = (p: ForecastPoint, m: Measure): Cents => (m === 'all' ? p.balance : p.spendable)
const isSpendable = (k: AccountKind | undefined) => k === 'checking' || k === 'cash'

/** Actual balances for up to `days` before today, ending with today. */
export const pastBalances = (data: LedgerData, today: ISODate, days: number): ForecastPoint[] => {
  let first = today
  for (const a of data.accounts) if (isLiquid(a.kind) && a.openingDate < first) first = a.openingDate
  const from = addDays(today, -days)
  const dates = sampleDates(from > first ? from : first, today)
  const total = (row: Cents[], test: (k: AccountKind) => boolean) => data.accounts.reduce((s, a, i) => s + (test(a.kind) ? row[i] : 0), 0)
  return valuesAt(data, dates).map((row, i) => {
    const spendable = total(row, isSpendable)
    const savings = total(row, (k) => k === 'savings')
    return { date: dates[i], balance: spendable + savings, spendable, savings }
  })
}

export interface MonthRow { month: ISOMonth; partial: boolean; moneyIn: Cents; spending: Cents; debt: Cents; moved: Cents; moneyOut: Cents; net: Cents; end: Cents }

/** Monthly totals where in − out = net. Money coming back from investments counts as money in. */
export const monthRows = (f: Forecast): MonthRow[] =>
  f.months.map((m) => {
    const moneyIn = m.income + Math.max(0, -m.transfers)
    const moved = Math.max(0, m.transfers)
    return { month: m.month, partial: m.partial, moneyIn, spending: m.expenses, debt: m.debt, moved, moneyOut: m.expenses + m.debt + moved, net: m.net, end: m.endBalance }
  })

/** When checking and cash first drop below the low mark, and how far they fall. Null when they stay above it. */
export const lowCash = (f: Forecast): { state: 'low' | 'out'; from: ISODate; lowest: Forecast['lowestSpendable'] } | null => {
  const lowest = f.lowestSpendable
  if (lowest.balance >= LOW_BALANCE) return null
  const out = lowest.balance < 0
  return { state: out ? 'out' : 'low', from: f.points.find((p) => p.spendable < (out ? 0 : LOW_BALANCE))!.date, lowest }
}

export interface CashEvent {
  id: string
  /** Day the forecast counts it. Late items count tomorrow. */
  date: ISODate
  /** Scheduled date, when it is today or earlier. */
  late?: ISODate
  name: string
  type: TxType
  /** Signed change in the chosen balance. For card payments, the full payment. */
  amount: Cents
  accountId: string
  toAccountId?: string
  /** Mostly pays for card spending that already lowered the balance when it happened. */
  cardPayment: boolean
}

/** Scheduled and future-dated items that move the chosen balance, by date. Everyday spending is not listed. */
export const cashEvents = (data: LedgerData, today: ISODate, end: ISODate, measure: Measure): CashEvent[] => {
  const kind = new Map(data.accounts.map((a) => [a.id, a.kind]))
  const inside = (k: AccountKind | undefined) => (measure === 'all' ? isLiquid(k) : isSpendable(k))
  const rows = [
    ...occurrences(data, '0001-01-01', end).map((o) => ({ ...o.recurring, id: `${o.recurring.id}|${o.date}`, date: o.date })),
    ...data.transactions.filter((t) => t.date > today && t.date <= end).map((t) => ({ ...t, name: t.payee })),
  ]
  return rows.flatMap((r): CashEvent[] => {
    const from = kind.get(r.accountId)
    const to = r.toAccountId ? kind.get(r.toAccountId) : undefined
    const cardPayment = r.type === 'transfer' && isLiquid(from) && to === 'credit'
    let amount = 0
    // Card purchases lower the balance on the day, as in the forecast.
    if (r.type !== 'transfer') amount = inside(from) || from === 'credit' ? (r.type === 'income' ? r.amount : -r.amount) : 0
    else if (from && to && r.accountId !== r.toAccountId) {
      if (from === 'credit') amount = isLiquid(to) ? (inside(to) ? r.amount : 0) : to === 'credit' ? 0 : -r.amount
      else amount = (inside(to) ? r.amount : 0) - (inside(from) ? r.amount : 0)
    }
    if (!amount) return []
    return [{
      id: r.id, date: r.date > today ? r.date : addDays(today, 1), ...(r.date <= today ? { late: r.date } : {}),
      name: r.name || 'Unnamed', type: r.type, amount, accountId: r.accountId, toAccountId: r.toAccountId, cardPayment,
    }]
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount))
}
