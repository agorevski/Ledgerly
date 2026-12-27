import type { Cents, ISODate, LedgerData } from '@/core/types'
import { amortize, sampleDates, simulatePayoff, valuesAt, type Debt, type PayoffPlan, type Strategy } from '@/engine'

/** The most each debt has ever been, as a positive amount, sampled at month ends. Progress is measured from here. */
export const peaks = (data: LedgerData, debts: Debt[], today: ISODate): Record<string, Cents> => {
  const ids = new Set(debts.map((d) => d.id))
  const start = data.accounts.reduce((m, a) => (ids.has(a.id) && a.openingDate < m ? a.openingDate : m), today)
  const values = valuesAt(data, sampleDates(start, today, 'month'))
  return Object.fromEntries(data.accounts.flatMap((a, i) =>
    ids.has(a.id) ? [[a.id, values.reduce((m, v) => Math.max(m, -v[i]), Math.max(0, -a.openingBalance))]] : []))
}

export interface Shortfall { debt: Debt; interest: Cents }
/** Debts whose minimum does not even cover this month's interest, so they grow. */
export const shortfalls = (debts: Debt[]): Shortfall[] =>
  debts.map((debt) => ({ debt, interest: amortize(debt.balance, debt.apr, debt.minPayment).firstInterest })).filter((s) => s.interest > 0 && s.debt.minPayment <= s.interest)

export interface Comparison {
  plans: Record<Strategy, PayoffPlan>
  /** Null when paying only minimums never clears the debts, so there is nothing to subtract from. */
  saved: (s: Strategy) => { interest: Cents; months: number } | null
}
export const compare = (debts: Debt[], extra: Cents, lumpSum: Cents, today: ISODate): Comparison => {
  const run = (strategy: Strategy) => simulatePayoff(debts, { strategy, extra, lumpSum, today })
  const plans = { snowball: run('snowball'), avalanche: run('avalanche'), minimum: run('minimum') }
  return {
    plans,
    saved: (s) => {
      const [a, b] = [plans.minimum, plans[s]]
      return a.totalInterest === null || b.totalInterest === null ? null : { interest: a.totalInterest - b.totalInterest, months: a.months! - b.months! }
    },
  }
}

/** Trims a plan that runs far past the other, so that a stuck debt does not flatten the chart. */
export const chartMonths = (a: PayoffPlan, b: PayoffPlan): number => {
  const longest = Math.max(a.series.length, b.series.length) - 1
  const done = [a, b].filter((p) => p.paidOff).map((p) => p.months!)
  if (done.length === 2) return longest
  return Math.min(Math.max(longest, 12), done.length ? Math.max(12, Math.ceil(done[0] * 1.25)) : 120)
}

/** The plan's points up to a month. */
export const chartPoints = (p: PayoffPlan, months: number) => p.series.filter((x) => x.month <= months).map((x) => ({ date: x.date, value: x.total }))

export const duration = (months: number): string => {
  const y = Math.floor(months / 12)
  const m = months % 12
  return [y && `${y} yr`, (m || !y) && `${m} mo`].filter(Boolean).join(' ')
}
