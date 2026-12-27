import { addDays, diffDays } from '@/core/dates'
import type { AssetClass, Cents, Holding, ISODate, LedgerData } from '@/core/types'
import { effectiveTrades, sampleDates, txEffect, valuesAt, type Step } from './ledger'

export interface Position {
  holding: Holding
  shares: number
  /** Cents per share including buy fees; may be fractional. 0 when nothing is held. */
  averageCost: number
  costBasis: Cents
  /** Latest price on or before the date, else the last trade price. */
  price: number
  /** Undefined when no price has been entered yet. */
  priceDate?: ISODate
  value: Cents
  unrealised: Cents
  /** unrealised ÷ cost basis; null when nothing is held. */
  unrealisedRatio: number | null
  /** Gains from sells so far, after fees, using average cost. */
  realised: Cents
}

/** Shares, average cost, value and gains per holding at a date. Includes sold-out holdings. */
export const positions = (data: LedgerData, date: ISODate, accountId?: string): Position[] => {
  const trades = effectiveTrades(data)
  return data.holdings.filter((h) => !accountId || h.accountId === accountId).map((h) => {
    let shares = 0
    let cost = 0
    let realised = 0
    let price = 0
    for (const t of trades.get(h.id) ?? []) {
      if (t.date > date) break
      if (t.shares > 0) cost += t.cost
      else {
        const sold = (cost * -t.shares) / shares
        realised += t.cash - sold
        cost -= sold
      }
      shares += t.shares
      if (Math.abs(shares) < 1e-9) shares = cost = 0
      price = t.trade.price
    }
    let priceDate: ISODate | undefined
    for (const p of h.prices) if (p.date <= date && (!priceDate || p.date >= priceDate)) {
      priceDate = p.date
      price = p.price
    }
    const costBasis = Math.round(cost)
    const value = Math.round(shares * price)
    return {
      holding: h, shares, averageCost: shares ? cost / shares : 0, costBasis, price, priceDate, value,
      unrealised: value - costBasis, unrealisedRatio: costBasis > 0 ? (value - costBasis) / costBasis : null, realised: Math.round(realised),
    }
  })
}

export interface Slice { key: string; label: string; value: Cents; share: number }
const CLASS_LABEL: Record<AssetClass, string> = {
  'us-stock': 'US stocks', 'intl-stock': 'International stocks', bond: 'Bonds', crypto: 'Crypto', cash: 'Cash', 'real-estate': 'Real estate', other: 'Other',
}

export interface Portfolio {
  positions: Position[]
  /** Holdings only. */
  holdingsValue: Cents
  /** Uninvested cash in investment accounts. */
  cash: Cents
  /** Holdings + cash; equals the investment accounts' part of net worth. */
  total: Cents
  costBasis: Cents
  unrealised: Cents
  realised: Cents
  allocation: { byClass: Slice[]; byHolding: Slice[]; byAccount: Slice[] }
}

const slices = (rows: { key: string; label: string; value: Cents }[]): Slice[] => {
  const map = new Map<string, { key: string; label: string; value: Cents }>()
  for (const r of rows) {
    const s = map.get(r.key)
    if (s) s.value += r.value
    else map.set(r.key, { ...r })
  }
  const list = [...map.values()].filter((s) => s.value > 0).sort((a, b) => b.value - a.value)
  const total = list.reduce((s, x) => s + x.value, 0)
  return list.map((s) => ({ ...s, share: s.value / total }))
}

/** Whole portfolio, or one investment account, at a date. Allocation includes uninvested cash. */
export const portfolio = (data: LedgerData, date: ISODate, accountId?: string): Portfolio => {
  const values = valuesAt(data, [date])[0]
  const accounts = data.accounts.map((a, i) => ({ a, value: values[i] })).filter(({ a }) => (accountId ? a.id === accountId : a.kind === 'investment'))
  const ids = new Set(accounts.map(({ a }) => a.id))
  const list = positions(data, date).filter((p) => ids.has(p.holding.accountId))
  const sum = (f: (p: Position) => Cents) => list.reduce((s, p) => s + f(p), 0)
  const total = accounts.reduce((s, x) => s + x.value, 0)
  const holdingsValue = sum((p) => p.value)
  const cash = total - holdingsValue
  const cashRow = { key: 'cash', label: 'Cash', value: cash }
  return {
    positions: list, holdingsValue, cash, total, costBasis: sum((p) => p.costBasis), unrealised: sum((p) => p.unrealised), realised: sum((p) => p.realised),
    allocation: {
      byClass: slices([...list.map((p) => ({ key: p.holding.assetClass as string, label: CLASS_LABEL[p.holding.assetClass], value: p.value })), cashRow]),
      byHolding: slices([...list.map((p) => ({ key: p.holding.id, label: p.holding.symbol || p.holding.name, value: p.value })), cashRow]),
      byAccount: slices(accounts.map(({ a, value }) => ({ key: a.id, label: a.name, value }))),
    },
  }
}

/** What moved in or out of the chosen investment accounts from outside: opening balances, transfers, and shares already owned at their cost. */
const externalFlows = (data: LedgerData, ids: string[], trades = effectiveTrades(data)) => [
  ...data.holdings.filter((h) => ids.includes(h.accountId)).flatMap((h) => trades.get(h.id) ?? [])
    .filter((t) => t.trade.alreadyOwned && t.cost).map((t) => ({ date: t.date, amount: t.cost })),
  ...data.accounts.filter((a) => ids.includes(a.id) && a.openingBalance).map((a) => ({ date: a.openingDate, amount: a.openingBalance })),
  ...data.transactions.filter((t) => t.type === 'transfer')
    .map((t) => ({ date: t.date, amount: ids.reduce((s, id) => s + txEffect(t, id), 0) })).filter((f) => f.amount),
]
const investmentIds = (data: LedgerData, accountId?: string) =>
  accountId ? [accountId] : data.accounts.filter((a) => a.kind === 'investment').map((a) => a.id)

export interface InvestmentReturn {
  method: 'modified-dietz'
  /** Text to show beside the figure. */
  label: string
  /** Start used; later than requested when nothing was invested yet. */
  from: ISODate
  to: ISODate
  gain: Cents
  /** Null when no money was invested. */
  ratio: number | null
  /** Only for periods over a year. */
  annualised: number | null
}

/**
 * Day-weighted (Modified Dietz) return. Transfers, opening balances and shares already owned are contributions;
 * income and expenses recorded in the account, such as dividends and fees, are part of the return.
 */
export const investmentReturn = (data: LedgerData, from: ISODate, to: ISODate, accountId?: string): InvestmentReturn => {
  const ids = investmentIds(data, accountId)
  const values = valuesAt(data, [addDays(from, -1), to]).map((v) => v.reduce((s, x, i) => s + (ids.includes(data.accounts[i].id) ? x : 0), 0))
  const flows = externalFlows(data, ids).filter((f) => f.date >= from && f.date <= to)
  const start = values[0] || !flows.length ? from : flows.reduce((m, f) => (f.date < m ? f.date : m), to)
  const days = diffDays(start, to) + 1
  const gain = values[1] - values[0] - flows.reduce((s, f) => s + f.amount, 0)
  const base = values[0] + flows.reduce((s, f) => s + (f.amount * (diffDays(f.date, to) + 1)) / days, 0)
  const ratio = base > 0 ? gain / base : null
  return {
    method: 'modified-dietz', label: 'Day-weighted return (Modified Dietz)', from: start, to, gain, ratio,
    annualised: ratio !== null && ratio > -1 && days > 365 ? (1 + ratio) ** (365 / days) - 1 : null,
  }
}

/** Investment value over time beside the net amount contributed. */
export const investmentSeries = (
  data: LedgerData, from: ISODate, to: ISODate, step: Step = 'day', accountId?: string,
): { date: ISODate; value: Cents; contributed: Cents }[] => {
  const ids = investmentIds(data, accountId)
  const use = data.accounts.map((a) => ids.includes(a.id))
  const flows = externalFlows(data, ids).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const dates = sampleDates(from, to, step)
  let i = 0
  let contributed = 0
  return valuesAt(data, dates).map((v, k) => {
    for (; i < flows.length && flows[i].date <= dates[k]; i++) contributed += flows[i].amount
    return { date: dates[k], value: v.reduce((s, x, j) => s + (use[j] ? x : 0), 0), contributed }
  })
}
