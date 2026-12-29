import DecimalJs from 'decimal.js'
import { Dec, activityEntry, investmentBook, type Entry } from '@/engine/accounting'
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

const text = (n: number | DecimalJs) => new DecimalJs(n).toFixed()

const toActivity = (t: LegacyTrade, accountId: string, shares: number, quantity: string): Activity => {
  const gross = Math.round(shares * t.price)
  return {
    id: t.id, accountId, holdingId: t.holdingId, date: t.date, kind: t.kind, quantity, price: new DecimalJs(t.price).div(100).toFixed(), fee: t.fee,
    cash: t.kind === 'sell' ? gross - t.fee : t.alreadyOwned ? 0 : -(gross + t.fee),
    ...(t.kind === 'buy' && t.alreadyOwned ? { costBasis: gross + t.fee } : {}),
    ...(t.kind === 'sell' ? { method: 'average' as const } : {}),
    // Trades were always counted before activities of the same day.
    createdAt: 0,
  }
}

/**
 * The same event as an activity, with the same id and figures. The amounts are worked out as trades always did: shares
 * times price rounded to the cent, plus the fee for a buy and less it for a sale. A sale keeps average cost.
 */
export const tradeToActivity = (t: LegacyTrade, accountId: string): Activity => toActivity(t, accountId, t.shares, text(t.shares))

export interface TradeMigration {
  /** New activities, one for each trade whose holding exists and that counted. */
  activities: Activity[]
  /** Trades now in `activities`, or already there under the same id, which then wins as it always did. */
  done: string[]
  /** Trades whose holding is missing. They never counted towards anything, and stay where they are. */
  orphans: LegacyTrade[]
  /** Trades that never counted either: sales while nothing was held, and purchases of no shares. They stay where they are. */
  skipped: LegacyTrade[]
}

/** Activities that leave the shares and their cost as they were, and so kept trades on their own rules. */
const cashOnly = (e: Entry) => e.kind === 'dividend' || e.kind === 'interest' || e.kind === 'other'
  || (!e.quantity && (e.kind === 'fee' || e.kind === 'contribution' || e.kind === 'distribution' || e.kind === 'transfer-in' || e.kind === 'transfer-out'))
const RANK: Partial<Record<Activity['kind'], number>> = { split: 0, merger: 0, 'spin-off': 0, sell: 2, 'transfer-out': 2, distribution: 2, fee: 2 }
const rank = (kind: Activity['kind']) => RANK[kind] ?? 1
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * Pure, and the same however often it runs: a trade already in `activities` is not added again.
 *
 * Trades are replayed as they were always counted: in the order of their ids, among the activities, by date. A sale
 * never took more than was held then: it is cut down to that, with the proceeds of the shares it did sell, and one made
 * while nothing was held, like a purchase of no shares, counted for nothing at all. Shares held were counted in floating
 * point while only trades had changed them, and exactly afterwards.
 */
export const migrateTrades = (trades: LegacyTrade[], holdings: Pick<Holding, 'id' | 'accountId'>[], activities: Activity[]): TradeMigration => {
  const accountOf = new Map(holdings.map((h) => [h.id, h.accountId]))
  const taken = new Set(activities.map((a) => a.id))
  const out: TradeMigration = { activities: [], done: [], orphans: [], skipped: [] }
  const live: LegacyTrade[] = []
  for (const t of trades) {
    if (!accountOf.has(t.holdingId)) out.orphans.push(t)
    else if (taken.has(t.id)) out.done.push(t.id)
    else {
      taken.add(t.id)
      live.push(t)
    }
  }
  if (!live.length) return out

  type Step = { trade: LegacyTrade } | { entry: Entry }
  const steps: (Step & { date: ISODate; rank: number })[] = [
    ...[...live].sort(byId).map((t) => ({ trade: t, date: t.date, rank: rank(t.kind) })),
    ...[...activities].sort((a, b) => a.createdAt - b.createdAt || byId(a, b)).map(activityEntry).map((e) => ({ entry: e, date: e.date, rank: rank(e.kind) })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.rank - b.rank))

  const decided = new Map<string, Activity | null>()
  const converted = () => live.flatMap((t) => {
    const a = decided.get(t.id)
    // Until decided, as recorded: what a sale takes beyond the shares held does not change them.
    return a === null || (a === undefined && t.shares <= 0) ? [] : [a ?? tradeToActivity(t, accountOf.get(t.holdingId)!)]
  })
  let book: ReturnType<typeof investmentBook> | undefined
  /** Exact shares held just before a sale, as the activities count them. */
  const heldBefore = (t: LegacyTrade) => {
    book ??= investmentBook({ activities: [...activities, ...converted()], holdings: holdings as Holding[] })
    const row = book.holdings.get(t.holdingId)?.rows.find((r) => r.id === t.id)
    return row ? row.held.minus(row.shares) : new Dec(0)
  }
  /** Shares held while only trades changed them: in floating point, and exactly. Undefined once anything else did. */
  const floats = new Map<string, { float: number; held: Dec } | undefined>()
  for (const h of accountOf.keys()) floats.set(h, { float: 0, held: new Dec(0) })

  for (const step of steps) {
    if ('entry' in step) {
      const e = step.entry
      if (e.holdingId && accountOf.has(e.holdingId) && !cashOnly(e)) floats.set(e.holdingId, undefined)
      continue
    }
    const t = step.trade
    const accountId = accountOf.get(t.holdingId)!
    const f = floats.get(t.holdingId)
    let activity: Activity | null
    if (t.kind === 'buy') {
      activity = t.shares > 0 ? tradeToActivity(t, accountId) : null
      if (f && activity) { f.float += t.shares; f.held = f.held.plus(activity.quantity!) }
    } else {
      const held = f ? f.held : heldBefore(t)
      const have = f ? f.float : held.toNumber()
      const n = Math.min(t.shares, have)
      const all = n < t.shares || have - n < 1e-9
      const quantity = all ? held : new Dec(n)
      activity = n > 0 ? toActivity(t, accountId, n, text(quantity)) : null
      if (f && activity) {
        f.float -= n
        if (Math.abs(f.float) < 1e-9) f.float = 0
        f.held = f.held.minus(Dec.min(quantity, f.held))
      }
    }
    decided.set(t.id, activity)
    if (activity && activity.quantity !== text(t.shares)) book = undefined
  }

  for (const t of live) {
    const a = decided.get(t.id)
    if (a) { out.activities.push(a); out.done.push(t.id) } else out.skipped.push(t)
  }
  const order = new Map(trades.map((t, i) => [t.id, i]))
  out.done.sort((a, b) => order.get(a)! - order.get(b)!)
  return out
}
