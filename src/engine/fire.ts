import { addDays, addMonths } from '@/core/dates'
import type { LedgerData, RetirementPlan } from '@/core/types'
import { lines } from './aggregate'
import { balances, isLiquid } from './ledger'
import { positions } from './investments'

/** Monetary inputs are annual amounts in today's cents. Rates are percentage points. */
export type Plan = Record<string, number> & {
  age: number; retire: number; end: number; year: number
  assets: number; taxable: number; deferred: number; free: number; unknown: number
  essential: number; flex: number; legacy: number; wages: number
  mean: number; volatility: number; inflation: number
  policy: number; rate: number; floor: number; ceiling: number
}
export interface YearFlow { income: number; cost: number; benefits?: number }

export function retirementAccounts(data: LedgerData) {
  const accounts = data.accounts.filter((a) => !a.archived && (!a.currency || a.currency === data.settings.currency))
  if (accounts.length === data.accounts.length) return data
  const ids = new Set(accounts.map((a) => a.id))
  return { ...data, accounts, holdings: data.holdings.filter((h) => ids.has(h.accountId)),
    activities: data.activities.filter((a) => ids.has(a.accountId)) }
}

export function retirementSnapshot(data: LedgerData, today: string) {
  const values = balances(data, today)
  const buckets = { taxable: 0, deferred: 0, free: 0, unknown: 0 }
  let cash = 0
  let debt = 0
  const ids = new Set<string>()
  for (const a of data.accounts) {
    if (a.archived || (a.currency && a.currency !== data.settings.currency)) continue
    ids.add(a.id)
    const value = values[a.id]
    if (a.kind === 'asset') continue
    if (value < 0) debt -= value
    else if (isLiquid(a.kind)) {
      cash += value
      buckets.taxable += value
    } else if (a.kind === 'investment') {
      const key = a.taxTreatment === 'tax-free' ? 'free' : a.taxTreatment === 'tax-deferred' ? 'deferred' : a.taxTreatment ?? 'unknown'
      buckets[key] += value
    }
  }
  const from = addDays(addMonths(today, -12), 1)
  const expenses = lines(data, { from, to: today }).filter((l) => l.type === 'expense' && ids.has(l.tx.accountId))
  const actual = expenses.length ? expenses.reduce((s, l) => s + l.amount, 0) : null
  const incomplete = positions(data, today).some((p) => ids.has(p.holding.accountId) && p.shares && (p.estimated || !p.priceDate))
  return { buckets, cash, debt, actual, incomplete, excluded: data.accounts.length - ids.size }
}

export function withEvents(flows: YearFlow[], age: number, events: RetirementPlan['events']): YearFlow[] {
  return flows.map((flow, i) => {
    const row = { ...flow }
    for (const event of events) {
      if (age + i < event.start || age + i > event.end) continue
      if (event.amount > 0) row.income += event.amount
      else row.cost -= event.amount
    }

    return row
  })
}

export function readReturns(text: string) {
  if (!text.trim()) return []
  const tokens = text.trim().split(/[\s,;]+/)
  const values = tokens.map((s) => /^[-+]?(?:\d+\.?\d*|\.\d+)%?$/.test(s) ? Number(s.replace('%', '')) : NaN)
  return values.length <= 500 && values.every((v) => v >= -100 && v <= 1000) ? values : null
}
