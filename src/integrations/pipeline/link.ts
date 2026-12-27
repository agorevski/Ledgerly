import { addDays } from '@/core/dates'
import { put, type Change } from '@/core/store'
import type { Account, Activity, Cents, ISODate, LedgerData, SourceRecord, Transaction } from '@/core/types'
import { knownBalanceId } from '@/data/opening'
import { balances, compareTx, txEffect } from '@/engine'
import { same } from './equal'
import { push } from './known'
import { movesMoney } from './plan'
import { exactText, similarText } from './text'
import { pairSides, type Pair } from './transfers'
import type { AppliedTransaction } from './types'
import { Work } from './work'

/** Merge entries in the audit log share this prefix, so rollback finds them without reading the whole log. */
export const MERGE = 'merge-'

export interface MergePair {
  /** Entry of the account that goes away, and its counterpart in the one that stays. */
  fromId: string
  intoId: string
  /** 'exact' pairs are combined unless the user says otherwise; 'likely' ones stay apart until the user confirms. */
  match: 'exact' | 'likely'
  combine: boolean
}
export interface MergeOptions {
  /** By fromId. */
  pairs?: Record<string, boolean>
  /** Whose balance today is right. */
  balance?: 'from' | 'into'
}
export interface MergePlan {
  /** Reasons why these accounts cannot be merged. */
  blockers: string[]
  pairs: MergePair[]
  /** Transfers between the two accounts disappear, because they are now one account. */
  internal: string[]
  moved: number
  balances: { from: Cents; into: Cents; after: Cents }
  /** The two accounts disagree, so the user must say which balance is right. */
  needsBalance: boolean
  changes: Change[]
}

/** Rows of one day and amount that are looked at for a similar name. */
const NEARBY = 200

const byDay = (a: { date: ISODate }, b: { date: ISODate }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)

const findPairs = (data: LedgerData, from: string, into: string, choices: Record<string, boolean>): MergePair[] => {
  const between = (t: Transaction) => t.accountId === from && t.toAccountId === into || t.accountId === into && t.toAccountId === from
  const of = (id: string) => data.transactions.filter((t) => (t.accountId === id || t.toAccountId === id) && !between(t))
  const kind = (t: Transaction, id: string) => (t.type === 'transfer' ? (t.accountId === id ? t.toAccountId : t.accountId) : '')
  /** Rows of the other account by what must agree. Rows already paired are dropped from the front, so equal rows stay quick. */
  const slots = new Map<string, Transaction[]>()
  const exactKey = (t: Transaction, id: string) => JSON.stringify([txEffect(t, id), t.date, exactText(t.payee), kind(t, id)])
  const dayKey = (amount: Cents, date: ISODate) => `${amount}|${date}`
  for (const t of of(into)) {
    push(slots, exactKey(t, into), t)
    push(slots, dayKey(txEffect(t, into), t.date), t)
  }
  const taken = new Set<string>()
  const find = (key: string, fits: (o: Transaction) => boolean = () => true) => {
    const list = slots.get(key)
    if (!list) return undefined
    let gone = 0
    while (gone < list.length && taken.has(list[gone].id)) gone++
    if (gone) list.splice(0, gone)
    return list.slice(0, NEARBY).find((o) => !taken.has(o.id) && fits(o))
  }
  const pairs: MergePair[] = []
  const rows = of(from).sort(compareTx)
  const paired = new Set<string>()
  for (const match of ['exact', 'likely'] as const) for (const t of rows) {
    if (paired.has(t.id)) continue
    let other = match === 'exact' ? find(exactKey(t, from)) : undefined
    for (let gap = 0; match === 'likely' && !other && gap <= 5; gap++) for (const day of [addDays(t.date, -gap), addDays(t.date, gap)])
      other ??= find(dayKey(txEffect(t, from), day), gap <= 1 ? undefined : (o) => similarText(o.payee, t.payee))
    if (!other) continue
    taken.add(other.id)
    paired.add(t.id)
    pairs.push({ fromId: t.id, intoId: other.id, match, combine: choices[t.id] ?? match === 'exact' })
  }
  return pairs
}

/**
 * Merges an account into another. History from both is kept, entries both have are combined, and the balance today is
 * the one the user trusts: the starting balance is worked back from it. Pure.
 */
export const planMerge = (input: { data: LedgerData; records: SourceRecord[]; from: string; into: string; today: ISODate; now: number; createId: () => string; options?: MergeOptions }): MergePlan => {
  const { data, records, from, into, today, now, createId, options = {} } = input
  const a = data.accounts.find((x) => x.id === from)
  const b = data.accounts.find((x) => x.id === into)
  const blockers: string[] = []
  const none = { pairs: [], internal: [], moved: 0, balances: { from: 0, into: 0, after: 0 }, needsBalance: false, changes: [] }
  if (!a || !b || from === into) return { blockers: ['Choose two different accounts.'], ...none }
  if (a.kind !== b.kind) blockers.push(`${a.name} is a ${a.kind} account and ${b.name} is a ${b.kind} account.`)
  if ((a.currency ?? data.settings.currency) !== (b.currency ?? data.settings.currency)) blockers.push('The accounts are in different currencies.')
  if (a.kind === 'asset' || b.kind === 'asset') blockers.push('Assets that are valued by hand cannot be merged.')
  if (data.recurring.some((r) => r.type === 'transfer' && [r.accountId, r.toAccountId].includes(from) && [r.accountId, r.toAccountId].includes(into))) blockers.push('A repeating transfer runs between these accounts. Delete it first.')
  if (blockers.length) return { blockers, ...none }

  const pairs = findPairs(data, from, into, options.pairs ?? {})
  const combined = new Map(pairs.filter((p) => p.combine).map((p) => [p.fromId, p.intoId]))
  const work = new Work(data)
  const swap = <T extends { accountId: string; toAccountId?: string }>(r: T): T => ({ ...r, accountId: r.accountId === from ? into : r.accountId, ...(r.toAccountId === from ? { toAccountId: into } : {}) })
  const legacy = (t: Transaction): Transaction => {
    const parts = t.importId?.split('|')
    if (!parts || parts[1] !== from) return t
    parts[1] = into
    return { ...t, importId: parts.join('|') }
  }
  const internal: string[] = []
  let moved = 0
  for (const t of data.transactions) {
    if (t.accountId !== from && t.toAccountId !== from) continue
    const next = legacy(swap(t))
    if (combined.has(t.id)) work.remove('transactions', t.id)
    else if (next.type === 'transfer' && next.accountId === next.toAccountId) { internal.push(t.id); work.remove('transactions', t.id) }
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
    const days = new Set(current.prices.map((p) => p.date))
    const extra = h.prices.filter((p) => !days.has(p.date))
    if (extra.length || (!current.exposure && h.exposure)) work.put('holdings', { ...current, prices: [...current.prices, ...extra].sort(byDay), ...(current.exposure ?? h.exposure ? { exposure: current.exposure ?? h.exposure } : {}) })
    work.remove('holdings', h.id)
  }
  const holdingOf = (id: string | undefined) => (id ? holdingIds.get(id) ?? id : undefined)
  const activityIds = new Map<string, string>()
  const activityKey = (x: Activity) => JSON.stringify([x.date, x.kind, x.cash, x.holdingId, x.quantity])
  const twins = new Map<string, string[]>()
  for (const o of [...data.activities].reverse()) if (o.accountId === into) push(twins, activityKey(o), o.id)
  for (const x of data.activities) {
    if (x.accountId !== from) continue
    const next = { ...x, accountId: into, ...(x.holdingId ? { holdingId: holdingOf(x.holdingId)! } : {}) }
    const twin = twins.get(activityKey(next))?.pop()
    if (twin) { activityIds.set(x.id, twin); work.remove('activities', x.id) }
    else { work.put('activities', next); moved++ }
  }
  for (const x of work.all('activities')) if (x.lots?.some((l) => activityIds.has(l.activityId))) work.put('activities', { ...x, lots: x.lots.map((l) => ({ ...l, activityId: activityIds.get(l.activityId) ?? l.activityId })) })
  for (const t of data.trades) if (holdingIds.has(t.holdingId)) work.put('trades', { ...t, holdingId: holdingIds.get(t.holdingId)! })

  for (const r of data.recurring) if (r.accountId === from || r.toAccountId === from) work.put('recurring', swap(r))
  // Rules limited to the account that goes away follow it. A limit to no account at all would apply everywhere.
  for (const r of data.rules) if (r.when?.accountIds?.includes(from)) work.put('rules', { ...r, when: { ...r.when, accountIds: [...new Set(r.when.accountIds.map((i) => (i === from ? into : i)))] } })
  for (const g of data.goals) if (g.accountId === from) work.put('goals', { ...g, accountId: into })
  for (const s of data.sourceAccounts) if (s.accountId === from) work.put('sourceAccounts', { ...s, accountId: into })
  for (const s of data.retirementDetails) if (s.accountId === from) work.put('retirementDetails', { ...s, accountId: into, ...(s.employerStockId ? { employerStockId: holdingOf(s.employerStockId)! } : {}) })
  for (const x of data.importBatches) if (x.accountIds.includes(from)) work.put('importBatches', { ...x, accountIds: [...new Set(x.accountIds.map((i) => (i === from ? into : i)))] })
  for (const s of data.scenarios) if (s.items.some((i) => i.kind === 'extra-debt' && i.accountId === from)) work.put('scenarios', { ...s, items: s.items.map((i) => (i.kind === 'extra-debt' && i.accountId === from ? { ...i, accountId: into } : i)) })
  const stated = new Set(data.balanceSnapshots.filter((s) => s.accountId === into).map((s) => [s.date, s.source, s.balance].join('|')))
  for (const s of data.balanceSnapshots) {
    if (s.id === knownBalanceId(from) || s.id === knownBalanceId(into)) work.remove('balanceSnapshots', s.id)
    else if (s.accountId === from) {
      if (stated.has([s.date, s.source, s.balance].join('|'))) work.remove('balanceSnapshots', s.id)
      else work.put('balanceSnapshots', { ...s, accountId: into })
    }
  }

  /* One account, starting where the trusted balance says */
  const now0 = balances(data, today)
  const [fromBalance, intoBalance] = [now0[from], now0[into]]
  const needsBalance = fromBalance !== intoBalance && !options.balance
  const wanted = options.balance === 'from' ? fromBalance : intoBalance
  const { id: _i, name: _n, openingBalance: _b, openingDate: _d, order: _o, archived: _r, color: _c, reconciledThrough: _t, ...details } = a
  const dates = [a.openingDate, b.openingDate, ...work.all('transactions').filter((t) => t.accountId === into || t.toAccountId === into).map((t) => t.date), ...work.all('activities').filter((x) => x.accountId === into).map((x) => x.date)]
  const openingDate = dates.reduce((m, d) => (d < m ? d : m))
  const merged: Account = { ...details, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined && v !== '')), openingBalance: 0, openingDate } as Account
  merged.institution ??= ''
  work.remove('accounts', from)
  work.put('accounts', merged)
  const openingBalance = wanted - balances(work.ledger(), today)[into]
  work.put('accounts', { ...merged, openingBalance })
  work.put('balanceSnapshots', { id: knownBalanceId(into), accountId: into, date: addDays(openingDate, -1), balance: openingBalance, source: 'user' })

  /* Every imported row keeps its history and still recognises later copies */
  const latest = new Map<string, SourceRecord[]>()
  for (const r of records) if (r.targetId) push(latest, r.targetId, r)
  const rewrite = (row: Record<string, unknown> | undefined) => (row ? { ...row, ...(row.accountId === from ? { accountId: into } : {}), ...(row.toAccountId === from ? { toAccountId: into } : {}), ...(typeof row.holdingId === 'string' ? { holdingId: holdingOf(row.holdingId) } : {}) } : undefined)
  for (const r of records) {
    const target = r.targetId && (combined.get(r.targetId) ?? activityIds.get(r.targetId) ?? holdingIds.get(r.targetId))
    let applied = r.applied as (AppliedTransaction & Record<string, unknown>) | undefined
    if (applied?.row) applied = { ...applied, row: (target && latest.get(target)?.map((x) => (x.applied as AppliedTransaction | undefined)?.row).filter(Boolean).at(-1)) || (target ? work.get('transactions', target) ?? work.get('activities', target) : rewrite(applied.row as never)) } as typeof applied
    if (applied?.row && 'importId' in (applied.row as Transaction)) applied = { ...applied, row: legacy(applied.row as Transaction) } as typeof applied
    if (applied && typeof applied.holdingId === 'string') applied = { ...applied, holdingId: holdingOf(applied.holdingId) } as typeof applied
    const next: SourceRecord = { ...r, ...(target ? { targetId: target } : {}), ...(applied ? { applied } : {}) }
    if (!same(next, r)) work.changeRecord(r, next)
  }
  const ids = { [from]: into, ...Object.fromEntries(combined), ...Object.fromEntries(holdingIds), ...Object.fromEntries(activityIds) }
  const removed = [...work.touched('transactions')].flatMap((t) => (t.after ? [] : [t.before]))
  return {
    blockers, pairs, internal, moved, needsBalance, balances: { from: fromBalance, into: intoBalance, after: wanted },
    changes: needsBalance ? [] : [...work.changes(), put('auditLog', { id: MERGE + createId(), at: now, action: 'accounts.merged', detail: { from: a, into: b, ids, removed } })],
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
