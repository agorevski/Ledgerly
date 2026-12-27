import { diffDays } from '@/core/dates'
import { del, newId, put, type Change } from '@/core/store'
import type { Account, Cents, Holding, ISODate, LedgerData, Trade } from '@/core/types'
import type { Position } from '@/engine'

const EPS = 1e-9
/** Same order as the engine: by date, and buys before sells on one day. */
const inOrder = (trades: Trade[]) => {
  const rank = (t: Trade) => t.date + (t.kind === 'buy' ? '0' : '1')
  return [...trades].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))
}

/** The first sale of more shares than were held, among one holding's trades. */
export const oversold = (trades: Trade[]): { trade: Trade; held: number } | null => {
  let held = 0
  for (const trade of inOrder(trades)) {
    if (trade.kind === 'sell' && trade.shares > held + EPS) return { trade, held }
    held += trade.kind === 'buy' ? trade.shares : -trade.shares
    if (Math.abs(held) < EPS) held = 0
  }
  return null
}

/** Shares held at the end of a date. */
export const sharesOn = (trades: Trade[], date: ISODate): number => {
  const n = trades.reduce((s, t) => (t.date <= date ? s + (t.kind === 'buy' ? t.shares : -t.shares) : s), 0)
  return Math.abs(n) < EPS ? 0 : Number(n.toFixed(8))
}

/** One price per date, ascending. */
export const withPrice = (h: Holding, date: ISODate, price: number): Holding =>
  ({ ...h, prices: [...h.prices.filter((p) => p.date !== date), { date, price }].sort((a, b) => (a.date < b.date ? -1 : 1)) })

export const STALE_DAYS = 7
/** Days since the last price of something still held, once that is long enough to matter. Infinity when it never had one. */
export const staleFor = (p: Pick<Position, 'shares' | 'priceDate'>, today: ISODate): number | null => {
  if (!p.shares) return null
  if (!p.priceDate) return Infinity
  const days = diffDays(p.priceDate, today)
  return days > STALE_DAYS ? days : null
}

export interface FirstPurchase { shares: number; price: number; date: ISODate; fee: Cents }
/**
 * A new holding with an optional first purchase. A purchase takes cash out of the account, so shares that were
 * already owned (`alreadyOwned`) add their cost to the account's opening balance and leave its cash as it was.
 */
export const addHolding = (account: Account, holding: Holding, first: FirstPurchase | null, alreadyOwned: boolean): Change[] => {
  const changes: Change[] = [put('holdings', holding)]
  if (!first) return changes
  changes.push(put('trades', { id: newId(), holdingId: holding.id, kind: 'buy', ...first }))
  if (alreadyOwned) {
    changes.push(put('accounts', {
      ...account, openingBalance: account.openingBalance + Math.round(first.shares * first.price) + first.fee,
      openingDate: first.date < account.openingDate ? first.date : account.openingDate,
    }))
  }
  return changes
}

export const removeHolding = (data: LedgerData, id: string): Change[] =>
  [...data.trades.filter((t) => t.holdingId === id).map((t) => del('trades', t.id)), del('holdings', id)]
