import { addMonths } from '@/core/dates'
import type { Account, Cents, ISODate, LedgerData } from '@/core/types'
import { balances, isDebt } from './ledger'
import { isFinished, monthlyEquivalent } from './recurring'

const MAX_MONTHS = 1200
const interestOn = (balance: Cents, apr: number) => Math.round((balance * apr) / 1200)

/** Level monthly payment that clears a loan in `months`, rounded up to the cent. */
export const loanPayment = (principal: Cents, apr: number, months: number): Cents => {
  if (principal <= 0 || months <= 0) return 0
  const r = apr / 1200
  const exact = r > 0 ? (principal * r) / (1 - (1 + r) ** -months) : principal / months
  return Math.ceil(exact - 1e-6)
}

export interface AmortRow { month: number; payment: Cents; interest: Cents; principal: Cents; balance: Cents }
export interface Amortization {
  /** False when the payment does not exceed the interest, so the debt never clears. rows is then empty. */
  paidOff: boolean
  rows: AmortRow[]
  months: number | null
  totalInterest: Cents | null
  firstInterest: Cents
}

/** Month-by-month schedule for a fixed payment. `balance` is the amount owed as a positive number. */
export const amortize = (balance: Cents, apr: number, payment: Cents): Amortization => {
  const firstInterest = interestOn(Math.max(0, balance), apr)
  const rows: AmortRow[] = []
  let owed = Math.max(0, balance)
  let total = 0
  while (owed > 0) {
    const interest = interestOn(owed, apr)
    if (payment <= interest || rows.length >= MAX_MONTHS) return { paidOff: false, rows: [], months: null, totalInterest: null, firstInterest }
    const paid = Math.min(payment, owed + interest)
    owed += interest - paid
    total += interest
    rows.push({ month: rows.length + 1, payment: paid, interest, principal: paid - interest, balance: owed })
  }
  return { paidOff: true, rows, months: rows.length, totalInterest: total, firstInterest }
}

export interface Debt {
  id: string
  name: string
  /** Amount owed, positive. */
  balance: Cents
  apr: number
  minPayment: Cents
  /** True when the account has no minimum set and minPayment was derived. */
  estimatedMinimum?: boolean
}

/**
 * Credit cards and loans with money owed. A missing minimum comes from recurring payments to the account,
 * else 1% of the balance plus a month's interest (at least 25.00).
 */
export const debtsFrom = (data: LedgerData, today: ISODate): Debt[] => {
  const b = balances(data, today)
  const guess = (a: Account, owed: Cents) => {
    const planned = data.recurring
      .filter((r) => r.type === 'transfer' && r.toAccountId === a.id && !r.paused && !isFinished(r)).reduce((s, r) => s + monthlyEquivalent(r), 0)
    return planned || Math.min(owed, Math.max(2500, Math.round(owed / 100) + interestOn(owed, a.apr ?? 0)))
  }
  return data.accounts.filter((a) => isDebt(a.kind) && b[a.id] < 0).map((a) => ({
    id: a.id, name: a.name, balance: -b[a.id], apr: a.apr ?? 0, minPayment: a.minPayment || guess(a, -b[a.id]), estimatedMinimum: !a.minPayment,
  }))
}

/** 'minimum' pays only the minimums: it ignores extra and lumpSum and does not roll payments over. */
export type Strategy = 'snowball' | 'avalanche' | 'minimum'
export interface PayoffOptions { strategy: Strategy; extra?: Cents; lumpSum?: Cents; today: ISODate }
export interface DebtPayoff {
  id: string
  name: string
  paidOff: boolean
  months: number | null
  date: ISODate | null
  /** Null when never paid off. */
  interest: Cents | null
  /** The minimum alone does not cover the first month's interest. */
  belowInterest: boolean
}
export interface PayoffPlan {
  strategy: Strategy
  /** False when at least one debt is never paid off. */
  paidOff: boolean
  months: number | null
  date: ISODate | null
  totalInterest: Cents | null
  totalPaid: Cents | null
  /** In payoff order; debts never cleared come last. */
  debts: DebtPayoff[]
  /** Month 0 is today, before any lump sum. */
  series: { month: number; date: ISODate; total: Cents; balances: Record<string, Cents> }[]
}

/**
 * Simulates paying several debts. Each month interest is added, minimums are paid, then the extra and any
 * payments freed by cleared debts go to the smallest balance (snowball) or highest rate (avalanche).
 */
export const simulatePayoff = (debts: Debt[], { strategy, extra = 0, lumpSum = 0, today }: PayoffOptions): PayoffPlan => {
  const rows = debts.filter((d) => d.balance > 0).map((d) => ({ d, owed: d.balance, interest: 0, months: null as number | null }))
  const rolls = strategy !== 'minimum'
  const start = rows.reduce((s, r) => s + r.owed, 0)
  const pool = rows.reduce((s, r) => s + r.d.minPayment, 0) + Math.max(0, extra)
  let paid = 0
  let month = 0
  const pay = (r: (typeof rows)[number], amount: Cents) => {
    const p = Math.min(r.owed, Math.max(0, amount))
    r.owed -= p
    paid += p
    if (!r.owed && r.months === null) r.months = month
    return p
  }
  const spread = (amount: Cents) => {
    const order = rows.filter((r) => r.owed > 0)
      .sort((a, b) => (strategy === 'snowball' ? a.owed - b.owed || b.d.apr - a.d.apr : b.d.apr - a.d.apr || a.owed - b.owed))
    for (const r of order) amount -= pay(r, amount)
  }
  const total = () => rows.reduce((s, r) => s + r.owed, 0)
  const series: PayoffPlan['series'] = []
  const record = () => series.push({ month, date: addMonths(today, month), total: total(), balances: Object.fromEntries(rows.map((r) => [r.d.id, r.owed])) })
  record()
  if (rolls && lumpSum > 0) spread(lumpSum)
  while (total() > 0 && month < MAX_MONTHS && total() <= start * 10) {
    // With minimums only, debts are independent: stop once every one left is stuck.
    if (!rolls && rows.every((r) => !r.owed || r.d.minPayment <= interestOn(r.owed, r.d.apr))) break
    month++
    let left = pool
    for (const r of rows) {
      if (!r.owed) continue
      const i = interestOn(r.owed, r.d.apr)
      r.owed += i
      r.interest += i
      left -= pay(r, r.d.minPayment)
    }
    if (rolls) spread(left)
    record()
  }
  const paidOff = total() === 0
  return {
    strategy, paidOff, months: paidOff ? month : null, date: paidOff ? addMonths(today, month) : null,
    totalInterest: paidOff ? rows.reduce((s, r) => s + r.interest, 0) : null, totalPaid: paidOff ? paid : null,
    debts: rows.map((r) => ({
      id: r.d.id, name: r.d.name, paidOff: r.months !== null, months: r.months, date: r.months === null ? null : addMonths(today, r.months),
      interest: r.months === null ? null : r.interest, belowInterest: r.d.minPayment <= interestOn(r.d.balance, r.d.apr) && r.d.apr > 0,
    })).sort((a, b) => (a.months ?? Infinity) - (b.months ?? Infinity) || 0),
    series,
  }
}
