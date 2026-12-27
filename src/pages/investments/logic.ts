import { diffDays } from '@/core/dates'
import { del, newId, put, type Change } from '@/core/store'
import type { Cents, Decimal, Holding, ISODate, LedgerData } from '@/core/types'
import { Dec, dec, toCents, type EmployerStock, type Entry, type Position } from '@/engine'
import { pricedRows, removalChanges } from './activity'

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

export interface FirstPurchase { quantity: Decimal; /** Currency units per share, or null when what was paid is not known. */ price: Decimal | null; date: ISODate; fee: Cents }
/**
 * A new holding with an optional first purchase. The purchase takes cash out of the account unless the shares were already owned.
 * An unknown price leaves the cost unknown.
 */
export const addHolding = (holding: Holding, first: FirstPurchase | null, alreadyOwned: boolean): Change[] => {
  if (!first) return [put('holdings', holding)]
  const { quantity, price, date, fee } = first
  const cost = price === null ? undefined : toCents(new Dec(quantity).times(price).times(100)) + fee
  const base = { id: newId(), accountId: holding.accountId, holdingId: holding.id, date, quantity, fee, createdAt: Date.now() }
  return [put('holdings', holding), put('activities', cost === undefined
    ? { ...base, kind: 'transfer-in', cash: 0 }
    : { ...base, kind: 'buy', price: price!, cash: alreadyOwned ? 0 : -cost, ...(alreadyOwned ? { costBasis: cost } : {}) })]
}

/** A date and a price in cents per share, from a trade or an activity. */
export interface Priced { date: ISODate; price: number }
const samePrice = (a: number, b: number) => Math.abs(a - b) < 1e-6
/**
 * Whether the price saved for a trade's date came from that trade. Prices do not record where they came from, so
 * this means it equals the trade's price and no other trade that day accounts for it.
 */
const isOwnQuote = (h: Holding, trade: Priced, others: Priced[]) =>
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
/** `others` are the holding's other activity, and `before` is this one as it was when editing. */
export const quotePlan = (h: Holding, others: Priced[], before: Priced | undefined, next: Priced): QuotePlan => {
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

/** Deletes an activity or trade along with the price it saved. */
export const removeEntry = (data: LedgerData, entry: Pick<Entry, 'id' | 'trade' | 'activity'>): Change[] => {
  const holdingId = entry.trade?.holdingId ?? entry.activity?.holdingId
  const h = data.holdings.find((x) => x.id === holdingId)
  const price = entry.trade ? entry.trade.price : dec(entry.activity?.price)?.times(100).toNumber()
  const own = price === undefined ? null : { date: (entry.trade ?? entry.activity)!.date, price }
  return [...removalChanges(data, entry), ...(h && own && isOwnQuote(h, own, pricedRows(data, h.id, entry.id)) ? [put('holdings', withoutPrice(h, own.date))] : [])]
}

export const removeHolding = (data: LedgerData, id: string): Change[] => [
  ...data.trades.filter((t) => t.holdingId === id).map((t) => del('trades', t.id)),
  ...data.activities.filter((a) => a.holdingId === id).map((a) => del('activities', a.id)),
  ...data.retirementDetails.filter((r: EmployerStock) => r.employerStockId === id).map((r) => {
    const { employerStockId: _, ...rest } = r as EmployerStock
    return put('retirementDetails', rest)
  }),
  del('holdings', id),
]
