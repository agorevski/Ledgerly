import DecimalJs from 'decimal.js'
import type { Activity, Cents, Holding, ISODate } from './types'

/**
 * A purchase or sale as ledgers stored it before activities replaced it, in the table `trades`. Read only to move it
 * into `activities`, once, when such a ledger is opened or restored.
 */
export interface LegacyTrade {
  id: string
  holdingId: string
  date: ISODate
  kind: 'buy' | 'sell'
  shares: number
  /** Cents per share, may be fractional. */
  price: number
  fee: Cents
  /** Buys only: shares held before tracking began. They have a cost but took no cash out of the account. */
  alreadyOwned?: boolean
}

const text = (n: number) => new DecimalJs(n).toFixed()

/**
 * The same event as an activity, with the same id and figures. The amounts are worked out as trades always did: shares
 * times price rounded to the cent, plus the fee for a buy and less it for a sale. A sale keeps average cost.
 */
export const tradeToActivity = (t: LegacyTrade, accountId: string): Activity => {
  const gross = Math.round(t.shares * t.price)
  return {
    id: t.id, accountId, holdingId: t.holdingId, date: t.date, kind: t.kind, quantity: text(t.shares), price: new DecimalJs(t.price).div(100).toFixed(), fee: t.fee,
    cash: t.kind === 'sell' ? gross - t.fee : t.alreadyOwned ? 0 : -(gross + t.fee),
    ...(t.kind === 'buy' && t.alreadyOwned ? { costBasis: gross + t.fee } : {}),
    ...(t.kind === 'sell' ? { method: 'average' as const } : {}),
    // Trades were always counted before activities of the same day.
    createdAt: 0,
  }
}

export interface TradeMigration {
  /** New activities, one for each trade whose holding exists. */
  activities: Activity[]
  /** Trades now in `activities`, or already there under the same id, which then wins as it always did. */
  done: string[]
  /** Trades whose holding is missing. They never counted towards anything, and stay where they are. */
  orphans: LegacyTrade[]
}

/** Pure, and the same however often it runs: a trade already in `activities` is not added again. */
export const migrateTrades = (trades: LegacyTrade[], holdings: Pick<Holding, 'id' | 'accountId'>[], activityIds: Iterable<string>): TradeMigration => {
  const accountOf = new Map(holdings.map((h) => [h.id, h.accountId]))
  const taken = new Set(activityIds)
  const out: TradeMigration = { activities: [], done: [], orphans: [] }
  for (const t of trades) {
    const accountId = accountOf.get(t.holdingId)
    if (accountId === undefined) { out.orphans.push(t); continue }
    out.done.push(t.id)
    if (taken.has(t.id)) continue
    taken.add(t.id)
    out.activities.push(tradeToActivity(t, accountId))
  }
  return out
}
