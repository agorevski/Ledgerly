import { addDays } from '@/core/dates'
import type { Activity, Cents, ISODate, LedgerData, Trade, Transaction } from '@/core/types'
import { Dec, dec, txEffect } from '@/engine'
import { same } from './equal'
import { push, type KnownRows } from './known'
import { exactText, similarText } from './text'
import type { AppliedActivity, AppliedTransaction } from './types'

/* Which entries of two accounts are the same event, and what one entry made of the two contains. */

/** 'terms' are the date, price, fee and cash of an investment entry, which only make sense together. */
export type MergeField = 'payee' | 'notes' | 'category' | 'terms' | 'cost' | 'description' | 'contribution' | 'lots' | 'recurring' | 'checkNumber'
export type MergeSide = 'from' | 'into'
/** 'both' is for notes only. */
export type MergeChoice = MergeSide | 'both'
export type MergeValues = Partial<Transaction> & Partial<Activity>
export interface MergeDifference {
  field: MergeField
  from: MergeValues
  into: MergeValues
  /** Undefined until the user chooses: both values were entered by hand. */
  choice?: MergeChoice
}
export interface MergePair {
  kind: 'transaction' | 'investment'
  /** Entry of the account that goes away, and its counterpart in the one that stays. */
  fromId: string
  intoId: string
  /** 'exact' pairs are combined unless the user says otherwise; 'likely' ones stay apart until the user confirms. */
  match: 'exact' | 'likely'
  combine: boolean
  /** Both entries as they are now. A trade is shown as the activity it stands for. */
  from: Transaction | Activity
  into: Transaction | Activity
  /** Where both have a value. Empty for pairs that stay apart. */
  differences: MergeDifference[]
  /** Values that the combined entry has no room for. */
  lost: { field: MergeField; value: MergeValues }[]
}
export type MergeValueChoices = Partial<Record<MergeField, MergeChoice>>

/** Rows of one day and amount that are looked at for a similar name. */
const NEARBY = 200
const WINDOW = 5
const DAYS = Array.from({ length: WINDOW + 1 }, (_, gap) => (gap ? [-gap, gap] : [0])).flat()

/** Rows by what must agree. Rows already used are dropped from the front, so equal rows stay quick. */
class Slots<T extends { id: string }> {
  private readonly map = new Map<string, T[]>()
  readonly taken = new Set<string>()
  add(key: string, row: T) { push(this.map, key, row) }
  find(key: string, fits: (row: T) => boolean = () => true): T | undefined {
    const list = this.map.get(key)
    if (!list) return undefined
    let gone = 0
    while (gone < list.length && this.taken.has(list[gone].id)) gone++
    if (gone) list.splice(0, gone)
    return list.slice(0, NEARBY).find((o) => !this.taken.has(o.id) && fits(o))
  }
}
interface Found<T> { from: T; into: T; match: 'exact' | 'likely' }

/** Goes through the rows once per test, strictest first. */
const pairUp = <T extends { id: string }>(rows: T[], slots: Slots<T>, passes: { match: 'exact' | 'likely'; find: (row: T) => T | undefined }[]): Found<T>[] => {
  const paired = new Set<string>()
  const out: Found<T>[] = []
  for (const { match, find } of passes) for (const from of rows) {
    if (paired.has(from.id)) continue
    const into = find(from)
    if (!into) continue
    slots.taken.add(into.id)
    paired.add(from.id)
    out.push({ from, into, match })
  }
  return out
}
const near = <R>(date: ISODate, look: (day: ISODate, gap: number) => R | undefined): R | undefined => {
  for (const d of DAYS) { const hit = look(addDays(date, d), Math.abs(d)); if (hit) return hit }
  return undefined
}

/**
 * Transactions of both accounts that look the same. Two transfers with a third account are never combined, because
 * that account counts each of them: they are returned separately.
 */
export const pairTransactions = (from: Transaction[], into: Transaction[], a: string, b: string): { pairs: Found<Transaction>[]; transfers: Found<Transaction>[] } => {
  const other = (t: Transaction, id: string) => (t.type === 'transfer' ? (t.accountId === id ? t.toAccountId : t.accountId) : undefined)
  const slots = new Slots<Transaction>()
  const exact = (t: Transaction, id: string) => JSON.stringify([txEffect(t, id), t.date, exactText(t.payee), other(t, id)])
  const whole = (t: Transaction, id: string) => JSON.stringify([exact(t, id), t.notes, t.categoryId, t.splits?.map((s) => [s.categoryId, s.amount, s.note]), t.tags])
  const day = (amount: Cents, date: ISODate) => `${amount}|${date}`
  for (const t of into) {
    slots.add(whole(t, b), t)
    slots.add(exact(t, b), t)
    slots.add(day(txEffect(t, b), t.date), t)
  }
  const likely = (t: Transaction, fits: (o: Transaction, gap: number) => boolean) => near(t.date, (d, gap) => slots.find(day(txEffect(t, a), d), (o) => fits(o, gap)))
  const found = pairUp(from, slots, [
    { match: 'exact', find: (t) => slots.find(whole(t, a)) },
    { match: 'exact', find: (t) => slots.find(exact(t, a)) },
    { match: 'likely', find: (t) => (t.type === 'transfer' ? likely(t, (o) => o.type === 'transfer' && other(o, b) === other(t, a)) : undefined) },
    { match: 'likely', find: (t) => likely(t, (o, gap) => !(t.type === 'transfer' && o.type === 'transfer') && (gap <= 1 || similarText(o.payee, t.payee))) },
  ])
  const both = (p: Found<Transaction>) => p.from.type === 'transfer' && p.into.type === 'transfer'
  return { pairs: found.filter((p) => !both(p)), transfers: found.filter(both) }
}

/** An investment entry whichever table it is in. */
export interface Held { id: string; row: Activity; trade?: Trade }
export const tradeAsActivity = (t: Trade, accountId: string): Activity => {
  const gross = Math.round(t.shares * t.price)
  return {
    id: t.id, accountId, holdingId: t.holdingId, date: t.date, kind: t.kind, quantity: new Dec(t.shares).toFixed(), price: new Dec(t.price).div(100).toFixed(), fee: t.fee,
    cash: t.kind === 'sell' ? gross - t.fee : t.alreadyOwned ? 0 : -(gross + t.fee), ...(t.alreadyOwned ? { costBasis: gross + t.fee } : {}), createdAt: 0,
  }
}
const num = (d: string | undefined) => dec(d)?.toFixed()
const FAMILY: Partial<Record<Activity['kind'], string>> = { buy: 'in', reinvest: 'in', 'transfer-in': 'in', contribution: 'in', sell: 'out', 'transfer-out': 'out', distribution: 'out', fee: 'out' }
const agree = <T>(x: T | undefined, y: T | undefined) => x === undefined || y === undefined || same(x, y)
/** Everything two rows of one event cannot disagree about. */
const compatible = (x: Activity, y: Activity) => agree(num(x.ratio), num(y.ratio)) && agree(x.direction, y.direction)

export const pairInvestments = (from: Held[], into: Held[]): Found<Held>[] => {
  const slots = new Slots<Held>()
  const exact = ({ row: r }: Held) => JSON.stringify([r.date, r.kind, r.cash, r.holdingId, r.kind === 'split' && r.ratio ? '' : num(r.quantity)])
  const whole = (h: Held) => JSON.stringify([exact(h), exactText(h.row.description ?? ''), h.row.contribution, h.row.fee])
  /** The same shares of the same thing moving the same way, or for rows without shares the same cash. */
  const loose = ({ row: r }: Held, date: ISODate) => {
    const what = r.kind === 'split' && r.holdingId ? 'split' : r.quantity && r.holdingId ? `${FAMILY[r.kind] ?? r.kind}|${num(r.quantity)}` : r.cash ? `${r.kind}|cash|${r.cash}` : undefined
    return what && `${date}|${r.holdingId}|${what}`
  }
  for (const h of into) {
    slots.add(whole(h), h)
    slots.add(exact(h), h)
    const key = loose(h, h.row.date)
    if (key) slots.add(key, h)
  }
  return pairUp(from, slots, [
    { match: 'exact', find: (h) => slots.find(whole(h), (o) => compatible(h.row, o.row)) },
    { match: 'exact', find: (h) => slots.find(exact(h), (o) => compatible(h.row, o.row) && agree(h.row.contribution, o.row.contribution)) },
    { match: 'likely', find: (h) => near(h.row.date, (d) => { const key = loose(h, d); return key ? slots.find(key, (o) => compatible(h.row, o.row)) : undefined }) },
  ])
}

/* Combining */

const filled = (v: unknown) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)
const slice = <T extends object>(row: T, keys: readonly (keyof T)[]): Partial<T> => Object.fromEntries(keys.flatMap((k) => (filled(row[k]) ? [[k, row[k]]] : []))) as Partial<T>
const assign = <T extends object>(row: T, keys: readonly (keyof T)[], values: Partial<T>) => { for (const k of keys) { if (values[k] === undefined) delete row[k]; else row[k] = values[k]! } }

/** Whether the user entered or changed any of these values, as far as is known. What an import wrote is not the user's. */
const entered = (known: KnownRows, row: { id: string; batchId?: string }, keys: readonly string[]): boolean => {
  if (!row.batchId) return true
  const applied = known.applied<AppliedTransaction | AppliedActivity>(row.id)
  if (!applied?.row) return false
  const chosen = 'chosen' in applied ? applied.chosen : undefined
  return keys.some((k) => chosen?.includes(k) || !same((applied.row as unknown as Record<string, unknown>)[k], (row as Record<string, unknown>)[k]))
}
/** The user's value wins over one that was worked out. Undefined when both are the user's. */
const suggest = (known: KnownRows, from: { id: string; batchId?: string }, into: { id: string; batchId?: string }, keys: readonly string[]): MergeSide | undefined => {
  const [mine, theirs] = [entered(known, from, keys), entered(known, into, keys)]
  return mine && theirs ? undefined : mine ? 'from' : 'into'
}

interface Combined<T> { row: T; differences: MergeDifference[]; lost: MergePair['lost'] }
const CATEGORY = ['type', 'amount', 'categoryId', 'splits', 'classification'] as const

/** One entry made of two. `from` already belongs to the account that stays. A transfer is what remains when one of the two is one. */
export const combineTransactions = (from: Transaction, into: Transaction, choices: MergeValueChoices, known: KnownRows): Combined<Transaction> => {
  const [stays, goes, side] = from.type === 'transfer' ? [from, into, 'from' as const] : [into, from, 'into' as const]
  const row: Transaction = { ...stays }
  const differences: MergeDifference[] = []
  const lost: MergePair['lost'] = []
  const differ = (field: MergeField, keys: readonly (keyof Transaction)[], fallback?: MergeSide) => {
    const choice = choices[field] ?? suggest(known, from, into, keys) ?? fallback
    differences.push({ field, from: slice(from, keys), into: slice(into, keys), ...(choice ? { choice } : {}) })
    return choice
  }
  if (exactText(from.payee) !== exactText(into.payee)) row.payee = differ('payee', ['payee'], side) === 'from' ? from.payee : into.payee
  const [mine, theirs] = [from.notes?.trim(), into.notes?.trim()]
  if (mine && theirs && mine !== theirs) {
    const choice = differ('notes', ['notes'])
    row.notes = choice === 'both' ? `${theirs}\n${mine}` : choice === 'from' ? from.notes : into.notes
  } else if (mine || theirs) row.notes = theirs ? into.notes : from.notes

  const sorted = (t: Transaction) => filled(t.categoryId) || filled(t.splits)
  const plain = (t: Transaction) => [t.categoryId, t.splits?.length ? t.splits.map((s) => [s.categoryId, s.amount, s.note || undefined]) : undefined]
  if (stays.type === 'transfer') {
    if (sorted(goes) || goes.classification) lost.push({ field: 'category', value: slice(goes, ['categoryId', 'splits', 'classification']) })
  } else {
    let source = sorted(into) || !sorted(from) ? into : from
    if ((sorted(from) && sorted(into) && !same(plain(from), plain(into))) || (from.classification && into.classification && from.classification !== into.classification)) source = differ('category', CATEGORY) === 'from' ? from : into
    assign(row, CATEGORY, source)
    row.classification ??= (source === from ? into : from).classification
    if (!row.classification) delete row.classification
  }
  const tags = [...new Set([...into.tags, ...from.tags])]
  row.tags = tags
  for (const [field, key] of [['recurring', 'recurringId'], ['checkNumber', 'checkNumber']] as const) {
    if (goes[key] && stays[key] && goes[key] !== stays[key]) lost.push({ field, value: slice(goes, [key]) })
    else if (goes[key] && !stays[key]) row[key] = goes[key]
  }
  if (goes.authorizedDate && !row.authorizedDate) row.authorizedDate = goes.authorizedDate
  if (goes.importId && !row.importId) row.importId = goes.importId
  // Raising a pending transfer would settle it in the third account as well.
  if (row.status !== 'reconciled' && goes.status === 'reconciled' && !(stays.type === 'transfer' && row.status === 'pending')) row.status = 'reconciled'
  else if (row.status === 'pending' && stays.type !== 'transfer') row.status = goes.status
  return { row, differences, lost }
}

const TERMS = ['kind', 'date', 'settlementDate', 'price', 'fee', 'cash'] as const
/** Positions worked out from a statement give way to an entry that says what happened. */
const derived = (h: Held) => h.id.startsWith('position-')

export const combineInvestments = (from: Held, into: Held, choices: MergeValueChoices, known: KnownRows): Combined<Held> => {
  const differences: MergeDifference[] = []
  const lost: MergePair['lost'] = []
  // An activity can say everything a trade can, and sales can only name activities as their lots.
  const stays = derived(from) !== derived(into) ? (derived(into) ? from : into) : into.trade && !from.trade ? from : into
  const goes = stays === from ? into : from
  const row: Activity = { ...stays.row, id: stays.id }
  const [x, y] = [from.row, into.row]
  const event = derived(stays) || !derived(goes)
  const differ = (field: MergeField, keys: readonly (keyof Activity)[]) => {
    const choice = choices[field] ?? suggest(known, x, y, keys)
    differences.push({ field, from: slice(x, keys), into: slice(y, keys), ...(choice ? { choice } : {}) })
    return choice === 'from' ? x : y
  }
  let trade = stays.trade
  if (event && (x.date !== y.date || x.cash !== y.cash || x.fee !== y.fee || x.kind !== y.kind || !agree(num(x.price), num(y.price)))) {
    const source = differ('terms', TERMS)
    assign(row, TERMS, source)
    row.price ??= x.price ?? y.price
    if (trade) trade = { ...(source === x ? from.trade! : trade), id: stays.id, holdingId: stays.row.holdingId! }
  } else if (event) for (const k of ['price', 'settlementDate'] as const) row[k] ??= goes.row[k]
  for (const [field, key] of [['cost', 'costBasis'], ['description', 'description'], ['contribution', 'contribution'], ['lots', 'lots']] as const) {
    if (trade) continue
    if (filled(x[key]) && filled(y[key]) && !same(x[key], y[key])) assign(row, [key], differ(field, [key]))
    else if (filled(goes.row[key])) assign(row, [key], goes.row)
  }
  for (const k of ['quantity', 'ratio', 'direction'] as const) if (row[k] === undefined) assign(row, [k], goes.row)
  for (const k of Object.keys(row) as (keyof Activity)[]) if (row[k] === undefined) delete row[k]
  return { row: { id: stays.id, row, ...(trade ? { trade } : {}) }, differences, lost }
}

/** Entries of an account's holdings and cash. A trade with the same id as an activity is the older copy of it. */
export const investmentsOf = (data: LedgerData, accountId: string, holdingOf: (id: string) => string, into: string): Held[] => {
  const mine = new Map(data.holdings.filter((h) => h.accountId === accountId).map((h) => [h.id, h]))
  const newer = new Set(data.activities.map((a) => a.id))
  return [
    ...data.trades.filter((t) => mine.has(t.holdingId) && !newer.has(t.id)).map((t): Held => ({ id: t.id, row: tradeAsActivity({ ...t, holdingId: holdingOf(t.holdingId) }, into), trade: { ...t, holdingId: holdingOf(t.holdingId) } })),
    ...data.activities.filter((a) => a.accountId === accountId).map((a): Held => ({ id: a.id, row: { ...a, accountId: into, ...(a.holdingId ? { holdingId: holdingOf(a.holdingId) } : {}) } })),
  ].sort((p, q) => (p.row.date < q.row.date ? -1 : p.row.date > q.row.date ? 1 : 0))
}
