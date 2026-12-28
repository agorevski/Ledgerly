import { addDays, fmtDate } from '@/core/dates'
import { put, type Change } from '@/core/store'
import type { Account, Activity, Cents, Decimal, ISODate, LedgerData, SourceRecord, Trade, Transaction } from '@/core/types'
import { knownBalanceId } from '@/data/opening'
import { balances, compareTx, Dec, investmentBook, txEffect, type Book } from '@/engine'
import { same } from './equal'
import { KnownRows } from './known'
import { combineInvestments, combineTransactions, investmentsOf, pairInvestments, pairTransactions, type Held, type MergePair, type MergeValueChoices } from './pairs'
import { movesMoney } from './plan'
import { pairSides, type Pair } from './transfers'
import type { AppliedTransaction } from './types'
import { isPosition, mergedCounts, settlePositions, statedCounts } from './positions'
import { Work } from './work'

/** Merge entries in the audit log share this prefix, so rollback finds them without reading the whole log. */
export const MERGE = 'merge-'

export interface MergeOptions {
  /** By fromId. */
  pairs?: Record<string, boolean>
  /** Which value stays where both entries of a pair have one, by fromId. */
  values?: Record<string, MergeValueChoices>
  /** Whose balance today is right. */
  balance?: 'from' | 'into'
}
/** Shares of one security in both accounts today, and in the merged one. */
export interface MergeShares { holdingId: string; symbol: string; name: string; from: Decimal; into: Decimal; after: Decimal }
export interface MergePlan {
  /** Reasons why these accounts cannot be merged. */
  blockers: string[]
  pairs: MergePair[]
  /** Transfers that both accounts have with the same third account. They stay, because that account counts each of them. */
  keptTransfers: { fromId: string; intoId: string }[]
  /** Choices still to be made in `pairs[].differences`. */
  undecided: number
  shares: MergeShares[]
  /** Details of the account and its holdings that give way to those of the account that stays. Numbers are money. */
  dropped: { label: string; from: string | Cents; into?: string | Cents }[]
  /** Transfers between the two accounts disappear, because they are now one account. */
  internal: string[]
  moved: number
  balances: { from: Cents; into: Cents; after: Cents }
  /** The two accounts disagree, so the user must say which balance is right. */
  needsBalance: boolean
  changes: Change[]
}

const byDay = (a: { date: ISODate }, b: { date: ISODate }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)

/**
 * Merges an account into another. History from both is kept, entries both have are combined, and the balance today is
 * the one the user trusts: the starting balance is worked back from it. Pure.
 */
export const planMerge = (input: { data: LedgerData; records: SourceRecord[]; from: string; into: string; today: ISODate; now: number; createId: () => string; options?: MergeOptions }): MergePlan => {
  const { data, records, from, into, today, now, createId, options = {} } = input
  const a = data.accounts.find((x) => x.id === from)
  const b = data.accounts.find((x) => x.id === into)
  const blockers: string[] = []
  const none = { pairs: [], keptTransfers: [], undecided: 0, shares: [], dropped: [], internal: [], moved: 0, balances: { from: 0, into: 0, after: 0 }, needsBalance: false, changes: [] }
  if (!a || !b || from === into) return { blockers: ['Choose two different accounts.'], ...none }
  if (a.kind !== b.kind) blockers.push(`${a.name} is a ${a.kind} account and ${b.name} is a ${b.kind} account.`)
  if ((a.currency ?? data.settings.currency) !== (b.currency ?? data.settings.currency)) blockers.push('The accounts are in different currencies.')
  if (a.kind === 'asset' || b.kind === 'asset') blockers.push('Assets that are valued by hand cannot be merged.')
  if (data.recurring.some((r) => r.type === 'transfer' && [r.accountId, r.toAccountId].includes(from) && [r.accountId, r.toAccountId].includes(into))) blockers.push('A repeating transfer runs between these accounts. Delete it first.')
  if (blockers.length) return { blockers, ...none }

  const work = new Work(data)
  const known = new KnownRows(records, data.importBatches)
  /** Entries that became part of another one. */
  const gone = new Map<string, string>()
  const removed: (Transaction | Activity | Trade)[] = []
  const pairs: MergePair[] = []
  const dropped: MergePlan['dropped'] = []
  const swap = <T extends { accountId: string; toAccountId?: string }>(r: T): T => ({ ...r, accountId: r.accountId === from ? into : r.accountId, ...(r.toAccountId === from ? { toAccountId: into } : {}) })
  const legacy = (t: Transaction): Transaction => {
    const parts = t.importId?.split('|')
    if (!parts || parts[1] !== from) return t
    parts[1] = into
    return { ...t, importId: parts.join('|') }
  }
  const internal: string[] = []
  let moved = 0
  const between = (t: Transaction) => t.accountId === from && t.toAccountId === into || t.accountId === into && t.toAccountId === from
  const of = (id: string) => data.transactions.filter((t) => (t.accountId === id || t.toAccountId === id) && !between(t)).sort(compareTx)
  const found = pairTransactions(of(from), of(into), from, into)
  const chosen = (id: string, match: MergePair['match']) => options.pairs?.[id] ?? match === 'exact'
  for (const p of found.pairs) {
    const combine = chosen(p.from.id, p.match)
    const mine = legacy(swap(p.from))
    const made = combine ? combineTransactions(mine, p.into, options.values?.[p.from.id] ?? {}, known) : { differences: [], lost: [] }
    pairs.push({ kind: 'transaction', fromId: p.from.id, intoId: p.into.id, match: p.match, combine, from: p.from, into: p.into, differences: made.differences, lost: made.lost })
    if (!('row' in made)) continue
    const old = made.row.id === p.from.id ? p.into : p.from
    gone.set(old.id, made.row.id)
    removed.push(old)
    work.put('transactions', made.row)
    work.remove('transactions', old.id)
  }
  for (const t of data.transactions) {
    if ((t.accountId !== from && t.toAccountId !== from) || gone.has(t.id) || work.get('transactions', t.id) !== t) continue
    const next = legacy(swap(t))
    if (next.type === 'transfer' && next.accountId === next.toAccountId) { internal.push(t.id); removed.push(t); work.remove('transactions', t.id) }
    else { work.put('transactions', next); moved++ }
  }

  /* Holdings of the same security become one */
  const holdingIds = new Map<string, string>()
  const mine = data.holdings.filter((h) => h.accountId === into)
  for (const h of data.holdings) {
    if (h.accountId !== from) continue
    const twin = mine.find((x) => (h.symbol ? x.symbol.toUpperCase() === h.symbol.toUpperCase() : x.name === h.name))
    if (!twin) { work.put('holdings', { ...h, accountId: into }); continue }
    holdingIds.set(h.id, twin.id)
    const current = work.get('holdings', twin.id)!
    const days = new Map(current.prices.map((p) => [p.date, p.price]))
    const extra = h.prices.filter((p) => !days.has(p.date))
    const title = h.symbol || h.name
    for (const p of h.prices) if (days.has(p.date) && days.get(p.date) !== p.price) dropped.push({ label: `Price of ${title} on ${fmtDate(p.date)}`, from: p.price, into: days.get(p.date)! })
    if (h.name !== twin.name) dropped.push({ label: `Name of ${title}`, from: h.name, into: twin.name })
    if (h.assetClass !== twin.assetClass) dropped.push({ label: `Type of ${title}`, from: h.assetClass, into: twin.assetClass })
    if (h.exposure && current.exposure && h.exposure.source === 'user' && !same(h.exposure, current.exposure)) dropped.push({ label: `Exposure of ${title}`, from: 'Entered by you', into: current.exposure.source === 'user' ? 'Entered by you' : 'From reference data' })
    if (extra.length || (!current.exposure && h.exposure)) work.put('holdings', { ...current, prices: [...current.prices, ...extra].sort(byDay), ...(current.exposure ?? h.exposure ? { exposure: current.exposure ?? h.exposure } : {}) })
    work.remove('holdings', h.id)
  }
  const holdingOf = (id: string | undefined) => (id ? holdingIds.get(id) ?? id : undefined)
  /* The meaning of a merger row can depend on what else is held, so it is written down before more shares join */
  const book = investmentBook(data)
  const joined = new Set([...holdingIds].flat())
  const moves = new Map([...book.holdings.values()].flatMap((s) => s.rows).map((r) => [r.id, r.shares]))
  const settled = (h: Held): Held => {
    const { row } = h
    if (row.kind !== 'merger' || row.direction || !row.quantity || !joined.has(row.holdingId ?? '')) return h
    const change = moves.get(h.id)
    return change && !change.isZero() ? { ...h, row: { ...row, direction: change.isNegative() ? 'out' : 'in' } } : h
  }
  const mineOf = (id: string) => investmentsOf(data, id, (x) => holdingOf(x)!, into).map(settled)
  const [fromEntries, intoEntries] = [mineOf(from), mineOf(into)]
  const place = (h: Held) => {
    if (h.trade) work.put('trades', h.trade)
    else if (!same(h.row, work.get('activities', h.id))) work.put('activities', h.row)
  }
  const origin = new Map<string, Activity | Trade>([...data.trades, ...data.activities].map((x) => [x.id, x]))
  const combinedFrom = new Set<string>()
  for (const p of pairInvestments(fromEntries, intoEntries)) {
    const combine = chosen(p.from.id, p.match)
    const made = combine ? combineInvestments(p.from, p.into, options.values?.[p.from.id] ?? {}, known) : { differences: [], lost: [] }
    pairs.push({ kind: 'investment', fromId: p.from.id, intoId: p.into.id, match: p.match, combine, from: p.from.row, into: p.into.row, differences: made.differences, lost: made.lost })
    if (!('row' in made)) continue
    const old = made.row.id === p.from.id ? p.into : p.from
    combinedFrom.add(p.from.id)
    gone.set(old.id, made.row.id)
    removed.push(origin.get(old.id)!)
    place(made.row)
    // Also the older copy of an activity, which would start counting again.
    for (const table of ['activities', 'trades'] as const) if (work.get(table, old.id)) work.remove(table, old.id)
  }
  for (const h of fromEntries) if (!combinedFrom.has(h.id)) { place(h); moved++ }
  for (const h of intoEntries) if (!h.trade && !gone.has(h.id) && work.get('activities', h.id) === origin.get(h.id)) place(h)
  for (const x of work.all('activities')) if (x.lots?.some((l) => gone.has(l.activityId))) work.put('activities', { ...x, lots: x.lots.map((l) => ({ ...l, activityId: gone.get(l.activityId) ?? l.activityId })) })
  for (const t of work.all('trades')) if (holdingIds.has(t.holdingId)) work.put('trades', { ...t, holdingId: holdingIds.get(t.holdingId)! })

  /* Both may have stated how many shares there are. That is one count, so only one series of stated shares stays */
  const states = new Set(data.activities.flatMap((x) => (isPosition(x.id) && x.holdingId ? [x.holdingId] : [])))
  const series = new Map([...holdingIds].filter((pair) => pair.some((id) => states.has(id))).map(([a, b]) => [b, mergedCounts(data, statedCounts(records), { from: a, into: b })] as const))
  if (series.size) settlePositions(work, [], { createId, now, anchors: series })

  for (const r of data.recurring) if (r.accountId === from || r.toAccountId === from) work.put('recurring', swap(r))
  // Rules limited to the account that goes away follow it. A limit to no account at all would apply everywhere.
  for (const r of data.rules) if (r.when?.accountIds?.includes(from)) work.put('rules', { ...r, when: { ...r.when, accountIds: [...new Set(r.when.accountIds.map((i) => (i === from ? into : i)))] } })
  for (const g of data.goals) if (g.accountId === from) work.put('goals', { ...g, accountId: into })
  for (const s of data.sourceAccounts) if (s.accountId === from) work.put('sourceAccounts', { ...s, accountId: into })
  for (const s of data.retirementDetails) if (s.accountId === from) work.put('retirementDetails', { ...s, accountId: into, ...(s.employerStockId ? { employerStockId: holdingOf(s.employerStockId)! } : {}) })
  for (const x of data.importBatches) if (x.accountIds.includes(from)) work.put('importBatches', { ...x, accountIds: [...new Set(x.accountIds.map((i) => (i === from ? into : i)))] })
  for (const s of data.scenarios) if (s.items.some((i) => i.kind === 'extra-debt' && i.accountId === from)) work.put('scenarios', { ...s, items: s.items.map((i) => (i.kind === 'extra-debt' && i.accountId === from ? { ...i, accountId: into } : i)) })
  const recorded = new Set(data.balanceSnapshots.filter((s) => s.accountId === into).map((s) => [s.date, s.source, s.balance].join('|')))
  for (const s of data.balanceSnapshots) {
    if (s.id === knownBalanceId(from) || s.id === knownBalanceId(into)) work.remove('balanceSnapshots', s.id)
    else if (s.accountId === from) {
      if (recorded.has([s.date, s.source, s.balance].join('|'))) work.remove('balanceSnapshots', s.id)
      else work.put('balanceSnapshots', { ...s, accountId: into })
    }
  }

  /* One account, starting where the trusted balance says */
  const now0 = balances(data, today)
  const [fromBalance, intoBalance] = [now0[from], now0[into]]
  const needsBalance = fromBalance !== intoBalance && !options.balance
  const wanted = options.balance === 'from' ? fromBalance : intoBalance
  const { id: _i, name: _n, openingBalance: _b, openingDate: _d, order: _o, archived: _r, color: _c, reconciledThrough: _t, ...details } = a
  if (a.reconciledThrough && a.reconciledThrough !== b.reconciledThrough) dropped.push({ label: 'Reconciled through', from: a.reconciledThrough, ...(b.reconciledThrough ? { into: b.reconciledThrough } : {}) })
  for (const [key, label] of [['institution', 'Institution'], ['apr', 'Interest rate'], ['dueDay', 'Due day'], ['taxTreatment', 'Tax treatment']] as const) if (a[key] && b[key] && a[key] !== b[key]) dropped.push({ label, from: String(a[key]), into: String(b[key]) })
  for (const [key, label] of [['creditLimit', 'Credit limit'], ['minPayment', 'Minimum payment']] as const) if (a[key] && b[key] && a[key] !== b[key]) dropped.push({ label, from: a[key], into: b[key] })
  const notes = [b.notes, a.notes].filter((x, i, l) => x?.trim() && l.indexOf(x) === i).join('\n')
  const dates = [a.openingDate, b.openingDate, ...work.all('transactions').filter((t) => t.accountId === into || t.toAccountId === into).map((t) => t.date), ...work.all('activities').filter((x) => x.accountId === into).map((x) => x.date)]
  const openingDate = dates.reduce((m, d) => (d < m ? d : m))
  const merged: Account = { ...details, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined && v !== '')), ...(notes ? { notes } : {}), openingBalance: 0, openingDate } as Account
  merged.institution ??= ''
  work.remove('accounts', from)
  work.put('accounts', merged)
  const openingBalance = wanted - balances(work.ledger(), today)[into]
  work.put('accounts', { ...merged, openingBalance })
  work.put('balanceSnapshots', { id: knownBalanceId(into), accountId: into, date: addDays(openingDate, -1), balance: openingBalance, source: 'user' })

  /* Every imported row keeps its history and still recognises later copies */
  const rewrite = <T extends Transaction | Activity>(row: T, id: string): T => ({
    ...row, id, ...(row.accountId === from ? { accountId: into } : {}), ...('toAccountId' in row && row.toAccountId === from ? { toAccountId: into } : {}),
    ...('holdingId' in row && row.holdingId ? { holdingId: holdingOf(row.holdingId) } : {}),
    ...('lots' in row && row.lots ? { lots: row.lots.map((l) => ({ ...l, activityId: gone.get(l.activityId) ?? l.activityId })) } : {}),
  })
  for (const r of records) {
    const target = r.targetId && (gone.get(r.targetId) ?? holdingIds.get(r.targetId))
    let applied = r.applied as (Partial<AppliedTransaction> & Record<string, unknown>) | undefined
    if (applied?.row) {
      const { row: own, ...rest } = applied
      // The entry that stays is compared with what was last written to it, so that values the user entered are still seen as such.
      const written = (target && known.applied<AppliedTransaction>(target)?.row) || own
      applied = target && work.get('trades', target) ? rest : { ...rest, row: legacy(rewrite(written, target || own.id)) }
    }
    if (applied && typeof applied.holdingId === 'string') applied = { ...applied, holdingId: holdingOf(applied.holdingId) }
    // The entry that this import created is gone. The one that stays was there without it, so undoing the import must not remove it.
    const outcome = r.targetId && gone.has(r.targetId) && r.outcome === 'created' ? 'matched' as const : r.outcome
    const next: SourceRecord = { ...r, outcome, ...(target ? { targetId: target } : {}), ...(applied ? { applied } : {}) }
    if (!same(next, r)) work.changeRecord(r, next)
  }
  const ids = { [from]: into, ...Object.fromEntries(gone), ...Object.fromEntries(holdingIds) }
  const undecided = pairs.reduce((n, p) => n + p.differences.filter((d) => !d.choice).length, 0)
  const [before, after] = [investmentBook(data, today), investmentBook(work.ledger(), today)]
  const held = (b: Book, id: string | undefined) => (id ? b.holdings.get(id)?.held ?? new Dec(0) : new Dec(0)).toFixed()
  const shares = data.holdings.filter((h) => h.accountId === from || (h.accountId === into && ![...holdingIds.values()].includes(h.id)))
    .map((h): MergeShares => ({ holdingId: holdingOf(h.id)!, symbol: h.symbol, name: h.name, from: h.accountId === from ? held(before, h.id) : '0', into: h.accountId === from ? held(before, holdingIds.get(h.id)) : held(before, h.id), after: held(after, holdingOf(h.id)) }))
  return {
    blockers, pairs, keptTransfers: found.transfers.map((p) => ({ fromId: p.from.id, intoId: p.into.id })), undecided, shares, dropped, internal, moved, needsBalance,
    balances: { from: fromBalance, into: intoBalance, after: wanted },
    changes: needsBalance || undecided ? [] : [...work.changes(), put('auditLog', { id: MERGE + createId(), at: now, action: 'accounts.merged', detail: { from: a, into: b, ids, removed } })],
  }
}

/** Rows already in the ledger that may be two sides of one transfer. */
export const transferSuggestions = (data: LedgerData, since?: ISODate): Pair[] => {
  const kinds = new Map(data.accounts.map((a) => [a.id, a]))
  return pairSides(data.transactions.flatMap((t) => {
    const account = kinds.get(t.accountId)
    const amount = txEffect(t, t.accountId)
    if (t.type === 'transfer' || !amount || t.splits?.length || account?.kind === 'asset' || (since && t.date < since)) return []
    return [{ id: t.id, accountId: t.accountId, date: t.date, amount, hint: movesMoney({ description: t.payee, memo: t.notes }, account, amount, t.classification), free: true, incoming: true }]
  }))
}

/** Joins two rows into one transfer. The outgoing row stays, and the records of both point to it. */
export const joinTransfer = (data: LedgerData, records: SourceRecord[], firstId: string, secondId: string, now: number, createId: () => string): Change[] => {
  const rows = [firstId, secondId].map((id) => data.transactions.find((t) => t.id === id))
  const out = rows.find((t) => t && txEffect(t, t.accountId) < 0)
  const into = rows.find((t) => t && txEffect(t, t.accountId) > 0)
  if (!out || !into || out.type === 'transfer' || into.type === 'transfer' || out.accountId === into.accountId || txEffect(out, out.accountId) !== -txEffect(into, into.accountId)) throw new Error('These two entries are not the two sides of one transfer.')
  const { categoryId: _c, splits: _s, classification: _k, ...rest } = out
  const row: Transaction = {
    ...rest, type: 'transfer', amount: txEffect(into, into.accountId), toAccountId: into.accountId,
    ...(data.accounts.find((a) => a.id === into.accountId)?.kind === 'loan' ? { classification: 'loan-payment' as const } : {}),
    ...(into.status === 'reconciled' || out.status === 'reconciled' ? { status: 'reconciled' as const } : {}),
  }
  const work = new Work(data)
  work.put('transactions', row)
  work.remove('transactions', into.id)
  for (const r of records) if (r.targetId === into.id) work.changeRecord(r, { ...r, targetId: out.id })
  return [...work.changes(), put('auditLog', { id: MERGE + createId(), at: now, action: 'transfer.joined', detail: { ids: { [into.id]: out.id }, removed: [into], before: out } })]
}
