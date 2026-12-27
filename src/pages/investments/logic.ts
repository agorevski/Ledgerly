import { diffDays } from '@/core/dates'
import { del, newId, put, type Change } from '@/core/store'
import type { Cents, Holding, ISODate, LedgerData, Trade } from '@/core/types'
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
/** A new holding with an optional first purchase. The purchase takes cash out of the account unless the shares were already owned. */
export const addHolding = (holding: Holding, first: FirstPurchase | null, alreadyOwned: boolean): Change[] => [
  put('holdings', holding),
  ...(first ? [put('trades', { id: newId(), holdingId: holding.id, kind: 'buy', ...first, ...(alreadyOwned ? { alreadyOwned } : {}) })] : []),
]

const samePrice = (a: number, b: number) => Math.abs(a - b) < 1e-6
/**
 * Whether the price saved for a trade's date came from that trade. Prices do not record where they came from, so
 * this means it equals the trade's price and no other trade that day accounts for it.
 */
const isOwnQuote = (h: Holding, trade: Trade, others: Trade[]) =>
  h.prices.some((p) => p.date === trade.date && samePrice(p.price, trade.price)) && !others.some((t) => t.date === trade.date && samePrice(t.price, trade.price))
const withoutPrice = (h: Holding, date: ISODate): Holding => ({ ...h, prices: h.prices.filter((p) => p.date !== date) })

export interface QuotePlan {
  /**
   * What saving a trade can do to the saved prices: 'add' one for its date, 'update' or 'move' the one that came
   * from this trade, 'replace' one that came from elsewhere, or 'none' when there is nothing to choose.
   */
  kind: 'none' | 'add' | 'update' | 'move' | 'replace'
  /** Answer to start from. */
  suggested: boolean
  /** The price that 'replace' would overwrite. */
  saved?: number
  /** Date of this trade's old price when it is dropped whatever the answer. */
  dropped?: ISODate
  /** The holding for each answer. */
  accept: Holding
  decline: Holding
}
/** `others` are the holding's other trades, and `before` is the trade as it was when editing. */
export const quotePlan = (h: Holding, others: Trade[], before: Trade | undefined, next: Pick<Trade, 'date' | 'price'>): QuotePlan => {
  const own = !!before && isOwnQuote(h, before, others)
  if (own && before.date === next.date && samePrice(before.price, next.price)) return { kind: 'none', suggested: false, accept: h, decline: h }
  const rest = own ? withoutPrice(h, before.date) : h
  const accept = withPrice(rest, next.date, next.price)
  const taken = rest.prices.find((p) => p.date === next.date)
  if (taken) {
    const dropped = own ? before.date : undefined
    return samePrice(taken.price, next.price)
      ? { kind: 'none', suggested: false, dropped, accept: rest, decline: rest }
      : { kind: 'replace', suggested: false, saved: taken.price, dropped, accept, decline: rest }
  }
  return own
    ? { kind: before.date === next.date ? 'update' : 'move', suggested: true, accept, decline: h }
    : { kind: 'add', suggested: !before, accept, decline: h }
}

/** Deletes a trade along with the price it saved. */
export const removeTrade = (data: LedgerData, trade: Trade): Change[] => {
  const h = data.holdings.find((x) => x.id === trade.holdingId)
  const others = data.trades.filter((t) => t.holdingId === trade.holdingId && t.id !== trade.id)
  return [del('trades', trade.id), ...(h && isOwnQuote(h, trade, others) ? [put('holdings', withoutPrice(h, trade.date))] : [])]
}

export const removeHolding = (data: LedgerData, id: string): Change[] =>
  [...data.trades.filter((t) => t.holdingId === id).map((t) => del('trades', t.id)), del('holdings', id)]
