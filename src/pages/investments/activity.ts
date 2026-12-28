import { decimalOf } from '@/core/number'
import { newId, put, del, useLedger, type Change } from '@/core/store'
import type { Activity, ActivityKind, Cents, ContributionSource, Decimal, Holding, ISODate, LedgerData, Trade } from '@/core/types'
import type { EntryChange } from '@/data/opening'
import { Dec, dec, investmentBook, toCents, type CostMethod, type Disposal, type Entry } from '@/engine'
import { parseNumber } from '../accounts/logic'

/** Typed text as an exact decimal, however many digits it has. Null when it is not a number. */
export const toDecimal = (input: string): Decimal | null => {
  const n = parseNumber(input)
  if (n === null) return null
  const digits = input.replace(/\D/g, '') || '0'
  const after = /[.,](\d*)\D*$/.exec(input)?.[1].length ?? 0
  for (const places of [after, 0]) {
    const exact = new Dec(digits).div(new Dec(10).pow(places))
    if (exact.toNumber() === Math.abs(n)) return exact.times(n < 0 ? -1 : 1).toString()
  }
  return new Dec(n).toString()
}
/** A decimal as text that toDecimal reads back unchanged. */
export const decimalText = (d: Decimal | undefined): string => (d === undefined ? '' : d.replace('.', decimalOf(useLedger.getState().settings.locale)))

export interface ActivityForm {
  kind: ActivityKind
  accountId: string
  holdingId: string
  date: ISODate
  shares: string
  /** Currency units per share. */
  price: string
  fee: Cents | null
  /** Money in or out for kinds without shares, and cash received in splits and mergers. */
  amount: Cents | null
  /** Buys: the shares were owned before tracking began. */
  owned: boolean
  /** What arriving shares cost in total, when known. */
  cost: Cents | null
  /** Split: `ratioNew` new shares for every `ratioOld` old ones. */
  ratioNew: string
  ratioOld: string
  method: CostMethod
  /** Shares to use from each lot, by the activity that brought it in. */
  picks: Record<string, string>
  source: ContributionSource | ''
  /** Contributions, distributions and fees: whether money or shares moved. */
  inShares: boolean
  /** Merger and spin-off: the holding that receives shares. */
  otherId: string
  note: string
}

export type Original = Activity | Trade
const isTrade = (o: Original | undefined): o is Trade => !!o && 'holdingId' in o && 'shares' in o

/** Whether an edited trade can stay in the older format, which has no room for a note. */
export const staysTrade = (f: Pick<ActivityForm, 'kind' | 'method'>, original: Original | undefined) => isTrade(original) && (f.kind === 'buy' || (f.kind === 'sell' && f.method === 'average'))

/** The other row of a merger or spin-off, when it is clear which one it is. */
export const partnerOf = (data: Pick<LedgerData, 'activities'>, a: Activity): Activity | undefined => {
  if (a.kind !== 'merger' && a.kind !== 'spin-off') return undefined
  const others = data.activities.filter((x) => x.id !== a.id && x.kind === a.kind && x.date === a.date && x.accountId === a.accountId)
  return others.length === 1 ? others[0] : undefined
}
/** Whether a merger or spin-off row is the one that receives shares. */
const receives = (a: Activity) => (a.direction ? a.direction === 'in' : a.kind === 'spin-off' ? !!a.quantity : !!a.ratio || a.costBasis !== undefined)

export const emptyForm = (kind: ActivityKind, accountId: string, holdingId: string, date: ISODate): ActivityForm => ({
  kind, accountId, holdingId, date, shares: '', price: '', fee: null, amount: null, owned: false, cost: null, ratioNew: '', ratioOld: '1',
  method: 'fifo', picks: {}, source: '', inShares: false, otherId: '', note: '',
})

export const toForm = (data: LedgerData, original: Original): ActivityForm => {
  if (isTrade(original)) {
    const accountId = data.holdings.find((h) => h.id === original.holdingId)?.accountId ?? ''
    return {
      ...emptyForm(original.kind, accountId, original.holdingId, original.date), shares: decimalText(new Dec(original.shares).toString()), price: decimalText(new Dec(original.price).div(100).toString()),
      fee: original.fee || null, owned: !!original.alreadyOwned, method: 'average',
    }
  }
  const pair = partnerOf(data, original)
  const main = receives(original) && (original.kind === 'merger' || original.kind === 'spin-off') ? pair : original
  const other = main === original ? pair : original
  const paired = original.kind === 'merger' || original.kind === 'spin-off'
  const ratio = dec(original.ratio)
  const inverse = ratio && ratio.gt(0) ? new Dec(1).div(ratio).toDecimalPlaces(12) : undefined
  const cash = original.cash + (pair?.cash ?? 0)
  return {
    ...emptyForm(original.kind, original.accountId, (paired ? main?.holdingId : original.holdingId) ?? '', original.date),
    shares: decimalText(paired ? other?.quantity : original.quantity), price: decimalText(original.price), fee: original.fee || null,
    amount: (original.kind === 'distribution' || original.kind === 'fee' ? -cash : cash) || null,
    owned: original.kind === 'buy' && !original.cash, cost: (paired ? other?.costBasis ?? main?.costBasis : original.costBasis) ?? null,
    // A reverse split reads better as "1 for 10" than as "0.1 for 1".
    ratioNew: !ratio ? '' : ratio.lt(1) && inverse?.isInteger() ? '1' : decimalText(ratio.toString()), ratioOld: ratio?.lt(1) && inverse?.isInteger() ? inverse.toString() : '1',
    method: original.lots?.length ? 'specific' : 'fifo', picks: Object.fromEntries((original.lots ?? []).map((l) => [l.activityId, decimalText(l.quantity)])),
    source: original.contribution ?? '', inShares: !!original.quantity && ['contribution', 'distribution', 'fee'].includes(original.kind),
    otherId: (paired ? other?.holdingId : undefined) ?? '', note: original.description ?? '',
  }
}

/** Which parts of the form a kind uses. */
export const uses = (f: Pick<ActivityForm, 'kind' | 'inShares'>) => {
  const k = f.kind
  const choice = k === 'contribution' || k === 'distribution' || k === 'fee'
  const pair = k === 'merger' || k === 'spin-off'
  const shares = ['buy', 'sell', 'reinvest', 'transfer-in', 'transfer-out'].includes(k) || pair || (choice && f.inShares)
  return {
    choice, pair, shares,
    holding: shares || k === 'split' || k === 'return-of-capital' ? 'required' as const : k === 'dividend' || k === 'interest' ? 'optional' as const : null,
    price: shares && !pair, priceRequired: k === 'buy' || k === 'sell' || k === 'reinvest' || (choice && f.inShares),
    fee: k === 'buy' || k === 'sell' || k === 'reinvest',
    amount: ['dividend', 'interest', 'return-of-capital', 'other'].includes(k) || (choice && !f.inShares) ? 'required' as const : k === 'split' || k === 'merger' ? 'optional' as const : null,
    cost: k === 'transfer-in' || pair, lots: k === 'sell' || k === 'transfer-out', source: k === 'contribution',
  }
}

export type FormErrors = Partial<Record<'account' | 'holding' | 'other' | 'shares' | 'price' | 'amount' | 'fee' | 'ratio' | 'lots', string>>
const positive = (s: string) => { const d = toDecimal(s); return d !== null && new Dec(d).gt(0) }

export const validate = (f: ActivityForm): FormErrors => {
  const u = uses(f)
  const e: FormErrors = {}
  if (!f.accountId) e.account = 'Choose an account.'
  if (u.holding === 'required' && !f.holdingId) e.holding = 'Choose a holding.'
  if (u.shares && !positive(f.shares)) e.shares = u.pair ? 'Enter the shares you received.' : 'Enter the number of shares.'
  if (u.price && (f.price.trim() || u.priceRequired)) {
    const p = toDecimal(f.price)
    if (p === null || new Dec(p).lt(0)) e.price = 'Enter the price per share.'
  }
  if (u.amount === 'required' && !f.amount) e.amount = 'Enter an amount.'
  if (f.kind === 'split' && (!positive(f.ratioNew) || !positive(f.ratioOld))) e.ratio = 'Enter both numbers, such as 2 for 1.'
  if (u.pair) {
    if (!f.otherId) e.other = 'Choose the holding you received.'
    else if (f.otherId === f.holdingId) e.other = 'Choose a different holding.'
  }
  if (f.kind === 'sell' && !e.shares && !e.price && (f.fee ?? 0) > grossOf(f)) e.fee = 'The fee is more than the sale.'
  if (u.lots && f.method === 'specific' && !e.shares) {
    const chosen = Object.values(f.picks).filter((p) => p.trim())
    if (chosen.some((p) => { const d = toDecimal(p); return d === null || new Dec(d).lt(0) })) e.lots = 'Enter a number of shares, or leave the field empty.'
    else if (!chosenShares(f).eq(toDecimal(f.shares)!)) e.lots = 'The shares you choose must add up to the shares above.'
  }
  return e
}
export const chosenShares = (f: Pick<ActivityForm, 'picks'>) => Object.values(f.picks).reduce((s, p) => s.plus(toDecimal(p) ?? 0), new Dec(0))
/** Shares times price, in cents. */
export const grossOf = (f: Pick<ActivityForm, 'shares' | 'price'>): Cents => {
  const q = toDecimal(f.shares)
  const p = toDecimal(f.price)
  return q === null || p === null ? 0 : toCents(new Dec(q).times(p).times(100))
}

/** Buys in the older format, so that a sale can name them as lots. All of a holding's buys go together, to keep their order. */
export const convertBuys = (trades: Trade[], accountId: string): Activity[] =>
  trades.filter((t) => t.kind === 'buy').map((t, i) => {
    const cost = Math.round(t.shares * t.price) + t.fee
    return {
      id: t.id, accountId, holdingId: t.holdingId, date: t.date, kind: 'buy', quantity: new Dec(t.shares).toString(), price: new Dec(t.price).div(100).toString(), fee: t.fee,
      cash: t.alreadyOwned ? 0 : -cost, ...(t.alreadyOwned ? { costBasis: cost } : {}), createdAt: i,
    }
  })

const sameNumber = (a: Decimal | undefined, b: Decimal | undefined) => { const x = dec(a); const y = dec(b); return x && y ? x.eq(y) : x === y }
const define = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

/**
 * The rows to write for a valid form. A trade stays a trade while the older format can express it, so that its figures
 * stay the same. Amounts that a source stated are kept unless the shares, price or fee behind them change.
 */
export const formChanges = (data: LedgerData, f: ActivityForm, original: Original | undefined, now: number): Change[] => {
  const u = uses(f)
  const quantity = u.shares ? toDecimal(f.shares) ?? undefined : undefined
  const price = u.price && f.price.trim() ? toDecimal(f.price) ?? undefined : undefined
  const fee = u.fee ? f.fee ?? 0 : 0
  if (isTrade(original) && staysTrade(f, original)) {
    const row: Trade = { id: original.id, holdingId: f.holdingId, date: f.date, kind: f.kind === 'buy' ? 'buy' : 'sell', shares: Number(quantity), price: new Dec(price!).times(100).toNumber(), fee, ...(f.kind === 'buy' && f.owned ? { alreadyOwned: true } : {}) }
    return [put('trades', row)]
  }
  const before = original && !isTrade(original) ? original : undefined
  const id = original?.id ?? newId()
  const gross = grossOf(f)
  const amount = f.amount ?? 0
  const same = before && before.kind === f.kind && sameNumber(before.quantity, quantity) && sameNumber(before.price, price) && before.fee === fee && (f.kind !== 'buy' || !before.cash === f.owned)
  const cash: Cents = f.kind === 'buy' ? (f.owned ? 0 : -(gross + fee)) : f.kind === 'sell' ? gross - fee
    : u.shares && !u.pair ? 0 : f.kind === 'distribution' || f.kind === 'fee' ? -amount : amount
  const kept = same && (f.kind === 'buy' || f.kind === 'sell' || f.kind === 'reinvest' || u.shares) && !u.pair
  const lots = u.lots && f.method === 'specific'
    ? Object.entries(f.picks).flatMap(([activityId, p]) => { const n = toDecimal(p); return n !== null && new Dec(n).gt(0) ? [{ activityId, quantity: n }] : [] }) : undefined
  const { quantity: _q, price: _p, ratio: _r, costBasis: _c, lots: _l, direction: _w, contribution: _s, holdingId: _h, description: _d, ...rest } = before ?? ({} as Partial<Activity>)
  const base = { ...rest, accountId: f.accountId, date: f.date, kind: f.kind, fee, description: f.note.trim() || undefined, createdAt: before?.createdAt ?? now } as Omit<Activity, 'id'>
  const changes: Change[] = isTrade(original) ? [del('trades', original.id)] : []

  if (lots?.length) {
    const trades = data.trades.filter((t) => t.holdingId === f.holdingId && t.id !== original?.id)
    if (trades.some((t) => lots.some((l) => l.activityId === t.id))) {
      for (const a of convertBuys(trades, f.accountId)) changes.push(del('trades', a.id), put('activities', a))
    }
  }
  if (u.pair) {
    const pair = before && partnerOf(data, before)
    const incoming = before && receives(before) ? before : pair
    const outgoing = before && incoming !== before ? before : pair
    const outShares = investmentBook({ ...data, activities: data.activities.filter((a) => a.id !== before?.id && a.id !== pair?.id) }, f.date).holdings.get(f.holdingId)?.held
    const ratio = outgoing?.quantity ? new Dec(quantity!).div(outgoing.quantity) : outShares?.gt(0) ? new Dec(quantity!).div(outShares) : undefined
    const keep = (row: Activity | undefined) => ({ ...base, createdAt: row?.createdAt ?? base.createdAt, ...(row?.batchId ? { batchId: row.batchId } : {}) })
    changes.push(
      put('activities', define({ ...keep(outgoing), id: outgoing?.id ?? newId(), holdingId: f.holdingId, quantity: f.kind === 'merger' ? outgoing?.quantity : undefined, direction: f.kind === 'merger' ? 'out' : undefined, cash: amount })),
      put('activities', define({
        ...keep(incoming), id: incoming?.id ?? newId(), holdingId: f.otherId, quantity, direction: 'in', cash: 0, costBasis: f.cost ?? undefined, ratio: f.kind === 'merger' ? (incoming && incoming.quantity === quantity ? incoming.ratio : undefined) ?? (ratio ?? new Dec(1)).toString() : undefined,
      })),
    )
    return changes
  }
  changes.push(put('activities', define({
    ...base, id, holdingId: u.holding && f.holdingId ? f.holdingId : undefined, quantity, price, cash: kept ? before!.cash : cash,
    ratio: f.kind === 'split' ? new Dec(toDecimal(f.ratioNew)!).div(toDecimal(f.ratioOld)!).toString() : undefined,
    costBasis: f.kind === 'transfer-in' ? f.cost ?? undefined : f.kind === 'buy' && f.owned ? (kept ? before!.costBasis : undefined) ?? gross + fee : kept ? before!.costBasis : undefined,
    lots: lots?.length ? lots : undefined, contribution: f.kind === 'contribution' && f.source ? f.source : undefined,
  })))
  return changes
}

/** The ledger as it would be after the changes. Only the tables investments use. */
export const preview = (data: LedgerData, changes: Change[]): LedgerData => {
  const next = { ...data }
  for (const table of ['trades', 'activities', 'holdings', 'accounts'] as const) {
    const mine = changes.filter((c) => c.table === table)
    if (!mine.length) continue
    const rows = new Map((data[table] as { id: string }[]).map((r) => [r.id, r]))
    for (const c of mine) c.row ? rows.set(c.id, c.row as { id: string }) : rows.delete(c.id)
    ;(next[table] as { id: string }[]) = [...rows.values()]
  }
  return next
}

export interface Shortage { id: string; date: ISODate; /** Shares held just before. */ held: number; missing: number }
/** Sales and transfers of more shares than were held. */
const shortages = (data: LedgerData, holdingId: string): Shortage[] => {
  const book = investmentBook(data)
  const rows = new Map(book.holdings.get(holdingId)?.rows.map((r) => [r.id, r]))
  const heldBefore = (id: string) => { const r = rows.get(id); return r ? r.held.minus(r.shares).toNumber() : 0 }
  return [
    ...data.trades.filter((t) => t.holdingId === holdingId && t.kind === 'sell').map((t) => ({ id: t.id, date: t.date, held: heldBefore(t.id), missing: t.shares - (rows.get(t.id)?.shares.abs().toNumber() ?? 0) })),
    ...book.issues.filter((i) => i.code === 'oversold' && i.holdingId === holdingId).map((i) => ({ id: i.entryId, date: i.date, held: heldBefore(i.entryId), missing: i.quantity!.toNumber() })),
  ].filter((x) => x.missing > 1e-9)
}
/** The first one that a change causes or makes worse. Imported history can already be short, and that must not block other edits. */
export const shortage = (before: LedgerData, after: LedgerData, holdingId: string): Shortage | null => {
  const old = new Map(shortages(before, holdingId).map((x) => [x.id, x.missing]))
  return shortages(after, holdingId).filter((x) => x.missing > (old.get(x.id) ?? 0) + 1e-9).sort((a, b) => (a.date < b.date ? -1 : 1))[0] ?? null
}

/** Rows to delete for an activity or trade, with the other half of a merger or spin-off. Sales that had chosen it as a lot go back to the oldest lots. */
export const removalChanges = (data: LedgerData, entry: Pick<Entry, 'id' | 'trade' | 'activity'>): Change[] => {
  if (entry.trade) return [del('trades', entry.id)]
  const partner = entry.activity && partnerOf(data, entry.activity)
  const gone = new Set([entry.id, ...(partner ? [partner.id] : [])])
  return [
    ...[...gone].map((id) => del('activities', id)),
    // The same event may still be there as an older trade, which would start counting again.
    ...data.trades.filter((t) => gone.has(t.id)).map((t) => del('trades', t.id)),
    ...data.activities.filter((a) => !gone.has(a.id) && a.lots?.some((l) => gone.has(l.activityId))).map((a) => {
      const { lots, ...rest } = a
      const left = lots!.filter((l) => !gone.has(l.activityId))
      return put('activities', left.length ? { ...rest, lots: left } : rest)
    }),
  ]
}

export const disposalOf = (data: LedgerData, id: string): Disposal | undefined => investmentBook(data).disposals.find((d) => d.id === id)

/** Prices that trades and activities state for one holding, in cents. */
export const pricedRows = (data: Pick<LedgerData, 'trades' | 'activities'>, holdingId: string, without?: string): { date: ISODate; price: number }[] => [
  ...data.trades.filter((t) => t.holdingId === holdingId && t.id !== without).map((t) => ({ date: t.date, price: t.price })),
  ...data.activities.filter((a) => a.holdingId === holdingId && a.id !== without).flatMap((a) => { const p = dec(a.price); return p ? [{ date: a.date, price: p.times(100).toNumber() }] : [] }),
]

/** Changes to a holding's account also move its activity, because the cash belongs to the same account. */
export const moveHolding = (data: LedgerData, holding: Holding, accountId: string): Change[] =>
  holding.accountId === accountId ? [] : data.activities.filter((a) => a.holdingId === holding.id).map((a) => put('activities', { ...a, accountId }))

/** Activity written by a change, for working out what it does to a known opening balance. Older trades never took part in that. */
export const moved = (data: LedgerData, changes: Change[]): EntryChange[] =>
  changes.filter((c) => c.table === 'activities' && !data.trades.some((t) => t.id === c.id))
    .map((c) => ({ before: data.activities.find((a) => a.id === c.id), after: (c.row as Activity | null) ?? undefined }))
