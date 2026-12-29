import type { Cents } from '@/core/types'

export interface BalanceStep<R> {
  /** The rows since the previous printed balance, ending with the one that prints this balance. */
  rows: R[]
  at: R
  /** The previous balance plus the amounts since. Undefined before the first balance unless a start is given, NaN when an amount is unknown. */
  expected?: Cents
}

/** Walks rows oldest first and stops at each printed balance. Lists that are newest first are reversed by the caller. */
export const balanceSteps = <R extends { amount?: Cents; balance?: Cents }>(rows: readonly R[], start?: Cents): BalanceStep<R>[] => {
  const steps: BalanceStep<R>[] = []
  let previous = start
  let since: R[] = []
  for (const r of rows) {
    since.push(r)
    if (r.balance === undefined) continue
    steps.push({ rows: since, at: r, ...(previous === undefined ? {} : { expected: since.reduce((n, x) => n + (x.amount ?? NaN), previous) }) })
    previous = r.balance
    since = []
  }
  return steps
}

/** Whether every row prints a balance that follows from the one before it, counting the amounts `way`. */
export const balancesFollow = (rows: readonly { amount: Cents; balance?: Cents }[], way: 1 | -1, newestFirst: boolean): boolean => {
  if (rows.some((r) => r.balance === undefined)) return false
  const list = (newestFirst ? [...rows].reverse() : rows).map((r) => ({ amount: way * r.amount, balance: r.balance }))
  return balanceSteps(list).every((s) => s.expected === undefined || s.expected === s.at.balance)
}
