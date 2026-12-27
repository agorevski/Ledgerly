import type { Account, BalanceSnapshot, Cents, ContributionSource, Decimal, ISODate, LedgerData, RetirementDetail } from '@/core/types'
import { addMonths } from '@/core/dates'
import { Dec, dec, investmentBook, type Entry } from './accounting'
import { feeAmount } from './investments'
import { balances, bookRows, txEffect } from './ledger'

/** The holding that is the employer's own stock, as chosen by the user. Waiting to become a field of RetirementDetail. */
export type EmployerStock = RetirementDetail
export const employerStockId = (data: LedgerData, accountId: string): string | undefined =>
  data.retirementDetails.find((r) => r.accountId === accountId && data.holdings.some((h) => h.id === r.employerStockId))?.employerStockId

/** Whether an investment account shows retirement details: it has some, or its tax treatment says so. */
export const isRetirement = (data: LedgerData, account: Account): boolean =>
  account.kind === 'investment' && (account.taxTreatment === 'tax-deferred' || account.taxTreatment === 'tax-free'
    || data.institutions.some((i) => i.id === account.institutionId && i.kind === 'retirement')
    || data.retirementDetails.some((r) => r.accountId === account.id) || data.activities.some((a) => a.accountId === account.id && a.contribution))

export interface ContributionYear {
  year: number
  /** 'unspecified' is a contribution whose source is not stated. */
  bySource: Partial<Record<ContributionSource | 'unspecified', Cents>>
  total: Cents
  employer: Cents
  /** What is compared with the limit: traditional, Roth and unspecified. Never employer money, after-tax money or rollovers. */
  counted: Cents
  /** As entered by the user. Undefined when none was entered. */
  limit?: Cents
}
/** Money in, plus the cost of shares in. */
const contributionAmount = (e: Entry): Cents => e.cash + (e.quantity ? e.cost ?? 0 : 0)

/** Contributions per calendar year, newest first, by the date they arrived. Transfers count once they are marked as contributions. */
export const contributionYears = (data: LedgerData, accountId: string): ContributionYear[] => {
  const years = new Map<number, ContributionYear>()
  const of = (year: number) => {
    let y = years.get(year)
    if (!y) years.set(year, (y = { year, bySource: {}, total: 0, employer: 0, counted: 0 }))
    return y
  }
  const add = (date: ISODate, source: ContributionSource | 'unspecified', amount: Cents) => {
    const y = of(Number(date.slice(0, 4)))
    y.bySource[source] = (y.bySource[source] ?? 0) + amount
    y.total += amount
    if (source === 'employer-match' || source === 'employer-other') y.employer += amount
    if (source === 'employee-traditional' || source === 'employee-roth' || source === 'unspecified') y.counted += amount
  }
  for (const e of bookRows(investmentBook(data))) if (e.accountId === accountId && e.kind === 'contribution') add(e.date, e.activity?.contribution ?? 'unspecified', contributionAmount(e))
  for (const t of data.transactions) {
    const amount = t.classification === 'contribution' && t.type !== 'expense' ? txEffect(t, accountId) : 0
    if (amount > 0) add(t.date, 'unspecified', amount)
  }
  for (const r of [...data.retirementDetails].sort((a, b) => (a.asOf < b.asOf ? -1 : 1))) {
    if (r.accountId === accountId && r.contributionLimit) of(r.contributionLimit.year).limit = r.contributionLimit.amount
  }
  return [...years.values()].sort((a, b) => b.year - a.year)
}

/** Transfers into the account that nobody has marked as a contribution. */
export const unmarkedTransfers = (data: LedgerData, accountId: string) =>
  data.transactions.filter((t) => t.type === 'transfer' && t.toAccountId === accountId && !t.classification)

export interface VestingFact { asOf: ISODate; balance?: Cents; ratio?: number }
export interface Vesting {
  /** Stated by the plan. Undefined when no source has stated it. */
  imported?: VestingFact
  /** Entered by the user. */
  estimate?: VestingFact
  /** Worked out from a schedule and a start date, so also an estimate. */
  scheduled?: { ratio: number; years: number; next?: { date: ISODate; ratio: number } }
}
/** Facts and estimates stay apart. The ratio is the vested share of the employer's money, so it is never turned into an amount here. */
export const vesting = (data: LedgerData, accountId: string, today: ISODate): Vesting => {
  const rows = data.retirementDetails.filter((r) => r.accountId === accountId && r.asOf <= today).sort((a, b) => (a.asOf < b.asOf ? 1 : -1))
  const fact = (origin: RetirementDetail['origin']): VestingFact | undefined => {
    const r = rows.find((x) => x.origin === origin && (x.vestedBalance !== undefined || x.vestedRatio !== undefined))
    const ratio = dec(r?.vestedRatio)?.toNumber()
    return r && { asOf: r.asOf, ...(r.vestedBalance !== undefined ? { balance: r.vestedBalance } : {}), ...(ratio !== undefined ? { ratio } : {}) }
  }
  const imported = fact('imported')
  const estimate = fact('user-estimate')
  const schedule = rows.find((r) => r.vestingSchedule?.length)?.vestingSchedule
  const start = rows.find((r) => r.serviceStart)?.serviceStart
  let scheduled: Vesting['scheduled']
  if (schedule && start) {
    const steps = schedule.map((s) => ({ ...s, ratio: dec(s.ratio)?.toNumber() ?? 0, date: addMonths(start, Math.round(s.years * 12)) })).sort((a, b) => a.years - b.years)
    const next = steps.find((s) => s.date > today)
    let years = 0
    while (addMonths(start, (years + 1) * 12) <= today) years++
    scheduled = { ratio: steps.filter((s) => s.date <= today).at(-1)?.ratio ?? 0, years, ...(next ? { next: { date: next.date, ratio: next.ratio } } : {}) }
  }
  return { ...(imported ? { imported } : {}), ...(estimate ? { estimate } : {}), ...(scheduled ? { scheduled } : {}) }
}

/** Plan and account charges per calendar year, in cash or in shares given up. */
export const planFees = (data: LedgerData, accountId: string): { year: number; amount: Cents }[] => {
  const years = new Map<number, Cents>()
  const add = (date: ISODate, amount: Cents) => { if (amount) years.set(Number(date.slice(0, 4)), (years.get(Number(date.slice(0, 4))) ?? 0) + amount) }
  for (const e of bookRows(investmentBook(data))) if (e.accountId === accountId) add(e.date, e.kind === 'fee' ? feeAmount(e) : e.fee)
  for (const t of data.transactions) if (t.accountId === accountId && t.type === 'expense' && t.classification === 'fee') add(t.date, t.amount)
  return [...years].map(([year, amount]) => ({ year, amount })).sort((a, b) => b.year - a.year)
}

/* Statements compared with the ledger. A difference is reported and never corrected here. */

export interface BalanceCheck { snapshot: BalanceSnapshot; calculated: Cents; /** Stated minus calculated. */ difference: Cents }
/** Balances stated by a statement, a provider or the user, newest first. For investments a balance is the whole value of the account. */
export const balanceChecks = (data: LedgerData, accountId: string): BalanceCheck[] => {
  // Rows named "opening-" remember a starting balance and are not statements.
  const rows = data.balanceSnapshots.filter((s) => s.accountId === accountId && !s.id.startsWith('opening-')).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  const at = new Map<ISODate, Cents>()
  return rows.map((snapshot) => {
    let calculated = at.get(snapshot.date)
    if (calculated === undefined) at.set(snapshot.date, (calculated = balances(data, snapshot.date)[accountId] ?? 0))
    return { snapshot, calculated, difference: snapshot.balance - calculated }
  })
}

/** A holding as a source stated it on a date. Imports keep it in `applied` of a source record of kind 'holding'. */
export interface HoldingFact { holdingId: string; date: ISODate; quantity: Decimal; value?: Cents; costBasis?: Cents }
export interface QuantityCheck {
  fact: HoldingFact
  calculated: Decimal
  /** Stated minus calculated shares. */
  difference: Decimal
  matches: boolean
}
export const quantityChecks = (data: LedgerData, facts: HoldingFact[]): QuantityCheck[] =>
  facts.flatMap((fact) => {
    const stated = dec(fact.quantity)
    const s = investmentBook(data, fact.date).holdings.get(fact.holdingId)
    if (!stated || !s) return []
    const calculated = s.held
    const difference = new Dec(stated).minus(calculated)
    return [{ fact, calculated: calculated.toString(), difference: difference.toString(), matches: difference.isZero() }]
  })
