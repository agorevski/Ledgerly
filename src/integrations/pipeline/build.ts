import { addDays, byDate } from '@/core/dates'
import { newId, type Change, put } from '@/core/ledger'
import type { Account, Activity, BalanceSnapshot, Cents, ISODate, LedgerData, SourceRecord, Transaction, TxClass } from '@/core/types'
import { knownBalanceId, openingChanges, planOpenings, type EntryChange, type Moved, type OpeningChoice } from '@/data/opening'
import {
  balances, clearedBalance, datesOnly, Dec, dec, investmentBook, investmentEntries, keepsToday, onlyAccount, positions, pricedOn, ROUNDING, startingCashError, txEffect,
  type HoldingFact, type Stated,
} from '@/engine'
import type { SourceBatch, SourceHolding, SourceSecurity } from '@/integrations/core'
import { createClassifier } from './classify'
import { same } from './equal'
import { countOf, entryOf, isTx, isTxValues, noteOf } from './applied'
import { KnownRows, push, undecided } from './known'
import { costOfPosition, isPosition, newPosition, settleSteps, startingShares, statedCounts, withClosed, type StatedCount } from './positions'
import { activityValues } from './plan'
import { withFallback, type ImportProgress } from './steps'
import { reconcileBalance, type StatedBalance, type HeldAmount } from './reconcile'
import { applyEdits, balanceDate, isDate, mergeRow, messageOf, sourceFields, valuesOf } from './rows'
import { completeSecurity, impliedCash, newHolding, newSecurity, SecurityIndex } from './securities'
import { bodyOf, invalidFingerprint } from './fingerprint'
import { securityKey } from './text'
import { detach, otherSide, type OtherSide } from './sides'
import type {
  AppliedActivity, AppliedTransaction, Decision, Decisions, Edits, EntrySource, Held, ImportAudit, ImportOpening, ImportPlan, ImportReport, PlanItem, Repeats, SourceValues,
} from './types'
import { Work } from './work'

export interface BuildInput {
  plan: ImportPlan
  decisions?: Decisions
  data: LedgerData
  known: SourceRecord[]
  now: number
  createId?: () => string
  /** Rows of accounts and stated shares that are not as the pipeline last wrote them, because the user changed them. */
  edited?: ReadonlySet<string>
  /** Holdings whose stated shares the user deleted. */
  deleted?: ReadonlySet<string>
  /** Nobody can be asked: opening balances follow the stated balances, or keep what was known. */
  unattended?: boolean
}
export interface Built {
  changes: Change[]
  next: LedgerData
  report: ImportReport
  openings: ImportOpening[]
  /** What must be decided before this can be saved. */
  missing: { accounts: string[]; openings: string[]; items: string[] }
}
interface Tried extends Built {
  /** Accounts whose past was corrected by more than the entries of this import, with what their source states. */
  corrected: Map<string, Stated>
}
interface Limits {
  /** Accounts whose past is left as it is. */
  off?: ReadonlySet<string>
  /** Accounts where only these holdings are dated anew, and no balance changes. */
  only?: ReadonlyMap<string, ReadonlySet<string>>
  notes?: string[]
}

type Op = 'create' | 'update' | 'match' | 'none' | 'hold' | 'skip' | 'reject' | 'remove' | 'keep'
const chosenFields = (e: Edits | undefined): string[] =>
  e ? Object.entries(e).flatMap(([k, v]) => (v === undefined ? [] : k === 'transferAccountId' ? ['type', 'accountId', 'toAccountId', 'categoryId'] : k === 'categoryId' ? ['categoryId', 'type'] : [k])) : []

/**
 * Turns a plan and the user's decisions into one set of changes and a report. Pure, and nothing is saved here.
 * What an import tells about the time before it is used only where today's total and share counts stay as they would be
 * without it, or become what the source states. Otherwise only days change, where that is safe, or nothing does.
 */
export function* buildSteps(input: BuildInput): Generator<ImportProgress, Built> {
  const { data, plan: { today } } = input
  /** The same import without the correction, when there is one. */
  let plain: Tried | undefined
  let only = new Map<string, ReadonlySet<string>>()
  let notes: string[] = []
  const corrected = (full: Tried) => [...full.corrected.keys()].filter((id) => data.accounts.some((a) => a.id === id))
  const misses = (b: Tried, full: Tried) => (plain ? corrected(full).filter((id) => !keepsToday(plain!.next, b.next, b.corrected.get(id) ?? full.corrected.get(id)!, today)
    || b.missing.openings.includes(id) !== plain!.missing.openings.includes(id)) : [])
  const { result } = yield* withFallback<ImportProgress, Tried>([
    function* () {
      const full = yield* tryBuild(input, {})
      if (corrected(full).length) plain = yield* tryBuild(input, { off: new Set(corrected(full)) })
      return full
    },
    // Only days, in the accounts where the whole correction would change a figure of today.
    function* ([full]) {
      const wrong = misses(full, full)
      only = new Map(wrong.map((id) => [id, datesOnly(data.holdings, plain!.next, full.next, full.corrected.get(id)!, today)]))
      notes = wrong.map((id) => leftAlone(data.accounts.find((a) => a.id === id)!.name))
      return yield* tryBuild(input, { only, notes })
    },
    // Nothing, where even that would.
    function* ([full, days]) {
      const still = new Set(misses(days, full))
      return yield* tryBuild(input, { off: still, only: new Map([...only].filter(([id]) => !still.has(id))), notes })
    },
  ], (b, [full]) => !misses(b, full ?? b).length)
  return result
}
function* tryBuild(input: BuildInput, limits: Limits): Generator<ImportProgress, Tried> {
  const c = start(input, limits)
  yield* applyRows(c)
  applyPrices(c)
  const held = yield* applyPositions(c)
  const opened = yield* applyOpenings(c, held)
  return yield* finish(c, held, opened)
}

const saving = (c: Ctx): ImportProgress => ({ step: 'saving', done: c.state.done, total: c.plan.items.length })
/** What all phases of building share: the plan and decisions, the changes so far, the report, and the facts collected on the way. */
type Ctx = ReturnType<typeof start>
const start = (input: BuildInput, limits: Limits) => {
  const { plan, data, now, createId = newId, unattended } = input
  const { batch, source, today } = plan
  const decisions = input.decisions?.items ?? {}
  const work = new Work(data)
  const batchId = createId()
  const known = new KnownRows(input.known, data.importBatches, undecided(input.known, source))
  const records = new Map(input.known.map((r) => [r.id, r]))
  const classifier = createClassifier(data)
  const missing: Built['missing'] = { accounts: [...plan.undecided], openings: [], items: [] }
  const counts = { processed: 0, created: 0, updated: 0, duplicates: 0, review: 0, rejected: 0, removed: 0 }
  const report: ImportReport = {
    counts, matched: 0, declined: 0, transactionIds: [], activityIds: [], transfers: 0, possibleTransfers: [], conflicts: [], reviewIds: [], rejected: [], accounts: [],
    quantities: [], reconciliations: [], warnings: [...plan.warnings, ...plan.accounts.flatMap((a) => a.warnings)],
  }
  const warn = (text: string) => { if (!report.warnings.includes(text)) report.warnings.push(text) }
  for (const n of limits.notes ?? []) warn(n)
  const state = { written: 0, order: 0, done: 0 }
  /** Repeats that alone do not make an update of a connection worth keeping. */
  const minor: (() => void)[] = []

  /* Accounts */
  const places = new Map(plan.accounts.map((a) => [a.key, a]))
  const fresh = new Set<string>()
  for (const a of plan.accounts) {
    if (a.state === 'suggested' || a.state === 'undecided') continue
    if (a.account) {
      const bank = a.info.institution ?? source.institution
      let account = { ...a.account }
      if (bank?.name) {
        const there = work.all('institutions').find((i) => i.name.toLowerCase() === bank.name.toLowerCase())
        account = { ...account, institutionId: (there ?? work.put('institutions', { id: createId(), name: bank.name, kind: bank.kind })).id }
      }
      work.put('accounts', account)
      fresh.add(account.id)
    }
    if (a.source) work.put('sourceAccounts', { ...a.source, lastSeenAt: now })
  }
  const accountOf = (id: string) => work.get('accounts', id)!

  /* Records */
  const original = (item: PlanItem): { original?: unknown; location?: SourceRecord['location']; externalId?: string } =>
    item.kind === 'transaction' ? batch.transactions[item.index] : item.kind === 'activity' ? batch.activities[item.index] : item.kind === 'holding' ? batch.holdings[item.index]
      : item.kind === 'balance' ? batch.balances[item.index] : item.kind === 'retirement' ? batch.retirement[item.index] : { original: null, externalId: batch.removed[item.index] }
  const kindOf = (item: PlanItem): SourceRecord['kind'] => (item.kind === 'removal' ? 'transaction' : item.kind)
  const record = (item: PlanItem, outcome: SourceRecord['outcome'], rest: Partial<SourceRecord> = {}) => {
    const from = original(item)
    const sourceAccountId = places.get(item.accountKey)?.source?.id
    const r: SourceRecord = {
      id: createId(), batchId, kind: kindOf(item), fingerprint: item.fingerprint, original: from.original ?? null, outcome,
      ...(sourceAccountId && work.get('sourceAccounts', sourceAccountId) ? { sourceAccountId } : {}), ...(from.externalId ? { externalId: from.externalId } : {}),
      ...(from.location ? { location: from.location } : {}), ...(item.message && outcome !== 'created' ? { message: item.message } : {}), ...rest,
    }
    work.addRecord(r)
    state.written++
    // The row that kept this for review has done its work.
    const waiting = records.get(source.resolves?.[item.key] ?? item.heldBy ?? '')
    if (waiting) {
      const { applied: _a, targetId: _t, ...old } = waiting
      work.changeRecord(waiting, { ...old, outcome: 'duplicate', message: 'Decided in a later review.', ...(r.targetId ? { targetId: r.targetId } : {}) })
    }
    return r
  }

  /** The row as it waits for review, without its original, which the record keeps. */
  const kept = (item: PlanItem): Held => {
    const strip = <T extends { original: unknown }>({ original: _o, ...rest }: T) => rest
    switch (item.kind) {
      case 'transaction': return { held: item.kind, item: strip(batch.transactions[item.index]) }
      case 'activity': return { held: item.kind, item: strip(batch.activities[item.index]) }
      case 'holding': return { held: item.kind, item: strip(batch.holdings[item.index]) }
      case 'balance': return { held: item.kind, item: strip(batch.balances[item.index]) }
      case 'retirement': return { held: item.kind, item: strip(batch.retirement[item.index]) }
      case 'removal': return { held: item.kind, item: batch.removed[item.index] }
    }
  }

  /* What happens to each row */
  const opOf = (item: PlanItem, d: Decision | undefined): Op => {
    if (item.action === 'reject') return 'reject'
    if (item.reason === 'ignored-account') return 'hold'
    if (!d) return item.action === 'duplicate' ? 'none' : item.action === 'review' ? 'hold' : item.action
    if (item.kind === 'removal') return d.do === 'remove' ? 'remove' : d.do === 'review' ? 'hold' : item.target ? 'keep' : 'none'
    switch (d.do) {
      case 'skip': return 'skip'
      case 'review': return 'hold'
      case 'match': return 'match'
      case 'pair': return 'create'
      case 'remove': return 'none'
      case 'import': return item.action === 'update' ? 'update' : 'create'
    }
  }
  const byKey = new Map(plan.items.map((i) => [i.key, i]))
  const opFor = (item: PlanItem) => opOf(item, decisions[item.key])
  const editsOf = (item: PlanItem) => { const d = decisions[item.key]; return d?.do === 'import' ? d.edits : undefined }
  /** The user turned the row into something other than the proposed transfer. */
  const declines = (item: PlanItem) => { const e = editsOf(item); return !!e && (e.categoryId !== undefined || e.transferAccountId !== undefined) }
  /* Securities and holdings */
  const extras = new Map((batch.securities ?? []).map((s) => [securityKey(s), s]))
  const holdingIds = new Map<string, string>()
  const index = new SecurityIndex(data.securities, data.holdings)
  let holdingCount = data.holdings.length
  const ensureSecurity = (s: SourceSecurity) => {
    const more = { ...extras.get(securityKey(s)), ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) } as SourceSecurity
    const there = index.security(more)
    if (!there) index.putSecurity(work.put('securities', newSecurity(more, createId())))
    else {
      const next = completeSecurity(there, more)
      if (!same(next, there)) index.putSecurity(work.put('securities', next))
    }
    return more
  }
  const ensureHolding = (s: SourceSecurity, accountId: string): string => {
    const key = accountId + '|' + securityKey(s)
    let id = holdingIds.get(key)
    if (!id) {
      const more = ensureSecurity(s)
      const there = index.holding(more, accountId)
      if (!there) index.addHolding(work.put('holdings', newHolding(more, accountId, holdingCount++, (id = createId()))))
      id ??= there!.id
      holdingIds.set(key, id)
    }
    return id
  }
  const prices = new Map<string, Map<ISODate, number>>()
  const addPrice = (holdingId: string, date: ISODate, price: Dec | undefined) => {
    if (!price || price.lt(0)) return
    let days = prices.get(holdingId)
    if (!days) prices.set(holdingId, (days = new Map()))
    days.set(date, price.times(100).toNumber())
  }

  /* Values as the source gave them */
  const valuesFor = (item: PlanItem): SourceValues => {
    if (item.kind === 'transaction') return valuesOf(batch.transactions[item.index])
    const a = batch.activities[item.index]
    return valuesOf({ date: a.date, amount: a.cash ?? impliedCash(a) ?? 0, description: a.description, original: null })
  }
  const sourceValues = (item: PlanItem): SourceValues | Partial<Activity> => {
    if (item.kind === 'transaction') return valuesFor(item)
    const a = batch.activities[item.index]
    return item.draft?.table === 'transactions' ? valuesFor(item) : activityValues(a, a.cash ?? impliedCash(a))
  }
  const accountsUsed = new Set<string>()
  /* Where the source has all activity from a day on, what it does not explain was there before that day */
  const since = new Map<string, ISODate>()
  for (const c of batch.activityFrom ?? []) {
    const id = places.get(c.account)?.accountId
    if (id && !limits.off?.has(id) && isDate(c.date) && c.date <= today && accountOf(id)?.kind === 'investment') since.set(id, since.has(id) && since.get(id)! > c.date ? since.get(id)! : c.date)
  }
  /** Earlier complete lists of holdings, per account and day. What one of them does not show arrived later. */
  const lists = new Map<string, Map<ISODate, Set<string>>>()
  if (since.size) {
    const syncs = new Set(data.importBatches.filter((b) => b.kind === 'sync').map((b) => b.id))
    const feeds = new Map(data.sourceAccounts.map((s) => [s.id, s.accountId]))
    for (const f of statedCounts(input.known.filter((r) => syncs.has(r.batchId) && since.has(feeds.get(r.sourceAccountId ?? '') ?? '')))) {
      const accountId = data.holdings.find((h) => h.id === f.holdingId)?.accountId ?? ''
      const days = lists.get(accountId) ?? new Map<ISODate, Set<string>>()
      lists.set(accountId, days.set(f.date, (days.get(f.date) ?? new Set()).add(f.holdingId)))
    }
  }
  const sinceOf = (accountId: string, holdingId: string): { since?: ISODate } => {
    const from = since.get(accountId)
    const days = [...(lists.get(accountId) ?? [])]
    const seen = days.flatMap(([d, held]) => (held.has(holdingId) ? [d] : [])).reduce((m, d) => (d < m ? d : m), today + '~')
    return from && !days.some(([d]) => d >= from && d < seen) ? { since: from } : {}
  }

  /* Facts */
  const facts: (HoldingFact & { key: string; accountId: string })[] = []
  const cashFacts = new Map<string, Map<ISODate, Cents>>()
  const valueOnly = new Set<string>()
  const anchors = new Map<string, Anchor[]>()
  const held: HeldAmount[] = []
  return {
    input, limits, plan, data, now, createId, unattended, batch, source, today, decisions, work, batchId, known, records, classifier, missing, counts,
    report, warn, state, minor, places, fresh, accountOf, original, record, kept, opFor, byKey, editsOf, declines, index, ensureSecurity, ensureHolding,
    prices, addPrice, valuesFor, sourceValues, accountsUsed, since, lists, sinceOf, facts, cashFacts, valueOnly, anchors, held,
  }
}

/** Which rows become one transfer: those the user paired, and certain pairs that nobody turned into something else. */
const pairUp = ({ plan, decisions, byKey, opFor, declines }: Ctx) => {
  const pairs = new Map<string, string>()
  const joined = new Set<string>()
  for (const item of plan.items) {
    const d = decisions[item.key]
    if (d?.do !== 'pair') continue
    pairs.set(item.key, d.with)
    if (byKey.has(d.with)) { pairs.set(d.with, item.key); joined.add(d.with) }
  }
  for (const item of plan.items) {
    const t = item.transfer
    if (t?.state !== 'certain' || pairs.has(item.key) || opFor(item) !== 'create' || declines(item)) continue
    const other = t.key ? byKey.get(t.key) : undefined
    if (other && !pairs.has(other.key) && opFor(other) === 'create' && !declines(other)) { pairs.set(item.key, other.key); pairs.set(other.key, item.key) }
    else if (t.target) pairs.set(item.key, t.target.id)
  }

  return { pairs, joined }
}

type Outcome = 'created' | 'updated' | 'duplicate' | 'matched' | 'review' | 'rejected' | 'declined' | 'removed'

/** One pass over the rows: each is created, updated, matched, held for review, removed or rejected, and recorded. */
function* applyRows(c: Ctx): Generator<ImportProgress, void> {
  const { plan, data, source, decisions, missing, counts, report, warn, state, minor, opFor, byKey } = c
  const { pairs, joined } = pairUp(c)
  /** What each outcome adds to the counts. Matched rows are duplicates, and declined ones rejected, in the history as well. */
  const tally = (outcome: Outcome) => {
    if (outcome === 'matched' || outcome === 'declined') report[outcome]++
    counts[outcome === 'matched' || outcome === 'duplicate' ? 'duplicates' : outcome === 'declined' ? 'rejected' : outcome]++
  }
  const there = new Set(pairs.size ? data.transactions.map((t) => t.id) : [])
  const done = new Set<string>()
  const matchedTargets = new Set<string>()
  for (const item of plan.items) {
    if (++state.done % 250 === 0) yield saving(c)
    if (done.has(item.key)) continue
    const op = joined.has(item.key) && !decisions[item.key] ? 'create' : opFor(item)
    counts.processed++
    for (const w of item.warnings ?? []) if (item.kind === 'holding' || item.kind === 'retirement') warn(w)
    if (op === 'none') tally(repeatRow(c, item))
    else if (op === 'reject' || op === 'skip' || op === 'keep') tally(refuseRow(c, item, op))
    else if (op === 'hold') tally(holdRow(c, item))
    else if (op === 'remove') tally(removeRow(c, item, matchedTargets))
    else if (item.kind === 'holding') tally(addFact(c, item))
    else if (item.kind === 'balance') tally(addBalance(c, item, op))
    else if (item.kind === 'retirement') tally(addRetirement(c, item))
    else if (op === 'match' || op === 'update') {
      const d = decisions[item.key]
      const target = d?.do === 'match' ? d.targetId : item.target?.id
      if (target) matchedTargets.add(target)
      const outcome = op === 'match' ? 'matched' : 'updated'
      if (target && changeRow(c, item, target, outcome)) tally(outcome)
      else missing.items.push(item.key)
    } else {
      const other = pairs.get(item.key)
      if (other && pairRows(c, item, other)) {
        tally(byKey.has(other) || !there.has(other) ? 'created' : 'updated')
        if (byKey.has(other)) { done.add(other); counts.processed++; tally('created') }
      } else if (other && decisions[item.key]?.do === 'pair') missing.items.push(item.key)
      else { createRow(c, item); tally('created') }
    }
  }
  for (const e of c.batch.errors) {
    counts.processed++
    tally('rejected')
    rejectUnread(c, e)
  }
  if (state.written || source.kind === 'file') for (const write of minor) write()
}

/* Creating a row */

const cashOf = ({ batch, editsOf }: Ctx, item: PlanItem, row: Activity): Cents | undefined => {
  const e = editsOf(item)
  if (e?.cash !== undefined) return e.cash
  if (item.kind !== 'activity') return row.cash
  const a = batch.activities[item.index]
  if (item.reason === 'currency') return undefined
  return a.cash !== undefined || row.cash || impliedCash(a) === 0 || row.kind === 'other' ? row.cash : undefined
}

const createRow = (c: Ctx, item: PlanItem) => {
  const d = item.draft
  if (!d || !item.accountId) return void c.missing.items.push(item.key)
  c.accountsUsed.add(item.accountId)
  if (d.table === 'activities') createActivity(c, item, d.row, item.accountId)
  else createTransaction(c, item, d.row, item.accountId)
}

const createActivity = (c: Ctx, item: PlanItem, draft: Activity, account: string) => {
  const { batch, now, batchId, state, work, missing, report, record, editsOf, ensureHolding, sourceValues } = c
  const edits = editsOf(item)
  const cash = cashOf(c, item, draft)
  if (cash === undefined) return void missing.items.push(item.key)
  const turned = draft.kind === 'transfer-in' && edits?.direction === 'out' ? { kind: 'transfer-out' as const } : {}
  const direction = draft.kind === 'merger' || draft.kind === 'spin-off' || draft.kind === 'split' ? edits?.direction ?? draft.direction : undefined
  if (item.reason === 'direction' && (draft.kind === 'merger' || draft.kind === 'split') && !direction) return void missing.items.push(item.key)
  const s = item.kind === 'activity' ? batch.activities[item.index].security : undefined
  const holdingId = s && s.kind !== 'cash' ? ensureHolding(s, account) : undefined
  const row: Activity = { ...draft, ...turned, cash, ...(direction ? { direction } : {}), batchId, createdAt: now + state.order++, ...(edits?.date ? { date: edits.date } : {}), ...(holdingId ? { holdingId } : {}) }
  work.put('activities', row)
  report.activityIds.push(row.id)
  record(item, 'created', { targetId: row.id, applied: { row, source: sourceValues(item) } satisfies AppliedActivity })
}

const createTransaction = (c: Ctx, item: PlanItem, draft: Transaction, account: string) => {
  const { now, batchId, state, work, classifier, report, record, editsOf, valuesFor } = c
  const edits = editsOf(item)
  // The other side is known but not joined with this row, so it speaks for itself.
  const apart = draft.type === 'transfer' && edits?.transferAccountId === undefined && (item.transfer?.key ?? item.transfer?.target)
  const plain = applyEdits(draft, apart ? { classification: 'transfer', ...edits, transferAccountId: null } : edits, account, classifier)
  const row: Transaction = { ...plain, batchId, createdAt: now + state.order++ }
  if (row.type === 'transfer') { delete row.classification; tagTransfer(work, row, []); report.transfers++ }
  work.put('transactions', row)
  report.transactionIds.push(row.id)
  if (item.transfer?.state === 'possible') report.possibleTransfers.push(row.id)
  const chosen = chosenFields(edits)
  record(item, 'created', { targetId: row.id, applied: { row, source: valuesFor(item), ...(chosen.length ? { chosen } : {}) } satisfies AppliedTransaction })
}

/* Transfers */

const tagTransfer = (work: Work, row: Transaction, kinds: (string | undefined)[]) => {
  const tag = kinds.find((k): k is TxClass => k === 'contribution' || k === 'distribution')
  if (tag) row.classification = tag
  else if (work.get('accounts', row.toAccountId)?.kind === 'loan') row.classification = 'loan-payment'
}

/** Both sides of a transfer become one row, or an existing row becomes the transfer. False when they do not fit together. */
const pairRows = (c: Ctx, item: PlanItem, withId: string): boolean => {
  const { work, known, report, accountsUsed, byKey, record, valuesFor, sourceValues } = c
  const other = byKey.get(withId)
  const mine = valuesFor(item)
  const existing = other ? undefined : work.get('transactions', withId) ?? work.get('activities', withId)
  if (!item.accountId || !item.draft || (!other && !existing)) return false
  const theirAccount = other?.accountId ?? existing!.accountId
  const theirs = other ? valuesFor(other) : existing && isTx(existing)
    ? { date: existing.date, amount: txEffect(existing, existing.accountId), payee: existing.payee } : { date: existing!.date, amount: (existing as Activity).cash, payee: '' }
  if (theirAccount === item.accountId || mine.amount !== -theirs.amount || !mine.amount || (existing && isTx(existing) && (existing.type === 'transfer' || existing.splits?.length))) return false
  const outward = mine.amount < 0
  const [from, to] = outward ? [item.accountId, theirAccount] : [theirAccount, item.accountId]
  const kinds = [item, other].map((i) => (i?.draft?.table === 'activities' ? i.draft.row.kind : undefined)).concat(existing && !isTx(existing) ? [existing.kind] : [])
  const shape = { type: 'transfer' as const, amount: Math.abs(mine.amount), accountId: from, toAccountId: to }
  accountsUsed.add(item.accountId)
  report.transfers++
  if (existing && isTx(existing)) {
    const { categoryId: _c, splits: _s, classification: _k, ...rest } = existing
    const row: Transaction = { ...rest, ...shape }
    tagTransfer(work, row, kinds)
    work.put('transactions', row)
    record(item, 'updated', { targetId: row.id, message: 'Joined with the other side of the transfer.', applied: { row, source: sourceValues(item) as SourceValues } })
    return true
  }
  const pending = mine.pending && ('pending' in theirs ? theirs.pending : true)
  const row = transferRow(c, item, other, shape, outward ? mine.date : theirs.date, pending ? 'pending' : 'cleared')
  tagTransfer(work, row, kinds)
  work.put('transactions', row)
  report.transactionIds.push(row.id)
  record(item, 'created', { targetId: row.id, applied: { row, source: sourceValues(item) } })
  if (other) {
    accountsUsed.add(other.accountId!)
    record(other, 'created', { targetId: row.id, applied: { row, source: sourceValues(other) } })
    return true
  }
  // The investment side was recorded as cash activity. The transfer replaces it, so the money counts once.
  work.remove('activities', withId)
  for (const r of known.byTarget.get(withId) ?? []) work.changeRecord(r, { ...r, targetId: row.id, applied: { row, source: entryOf(r)?.source ?? {} } })
  return true
}

/** The new row for a transfer whose sides are rows of this import, or one of them and a cash activity. */
const transferRow = (c: Ctx, item: PlanItem, other: PlanItem | undefined, shape: Pick<Extract<Transaction, { type: 'transfer' }>, 'type' | 'amount' | 'accountId' | 'toAccountId'>, date: ISODate, status: Transaction['status']): Transaction => {
  const { createId, batchId, now, state, editsOf, valuesFor } = c
  // The outgoing side leads: its date, wording and check number are what the user recognises.
  const lead = [item, other].find((i) => i?.draft?.table === 'transactions' && (valuesFor(i).amount < 0)) ?? [item, other].find((i) => i?.draft?.table === 'transactions')
  const base: Transaction = lead?.draft?.table === 'transactions' ? lead.draft.row
    : { id: createId(), date, payee: valuesFor(item).payee, tags: [], status: 'cleared', createdAt: 0, ...shape }
  const { categoryId: _c, splits: _s, classification: _k, ...rest } = base
  const row: Transaction = { ...rest, ...shape, date, batchId, createdAt: now + state.order++, status }
  for (const e of [other, item].map((i) => i && editsOf(i))) if (e) Object.assign(row, { ...(e.payee ? { payee: e.payee } : {}), ...(e.notes !== undefined ? { notes: e.notes } : {}), ...(e.tags ? { tags: e.tags } : {}) })
  return row
}

/* Matching and updating an existing row */

/** False when the row to change is not there. */
const changeRow = (c: Ctx, item: PlanItem, targetId: string, outcome: 'matched' | 'updated'): boolean => {
  const { work, known, records, places, accountsUsed } = c
  accountsUsed.add(item.accountId!)
  const sourceId = places.get(item.accountKey)?.source?.id
  const prior = entryOf(records.get(item.recordId ?? ''))?.source ?? known.entry(targetId, sourceId)?.source
  const t = work.get('transactions', targetId)
  if (t) { changeTransaction(c, item, t, outcome, prior, sourceId); return true }
  const a = work.get('activities', targetId)
  if (a) changeActivity(c, item, a, outcome, prior)
  return !!a
}

const changeTransaction = (c: Ctx, item: PlanItem, t: Transaction, outcome: 'matched' | 'updated', prior: EntrySource | undefined, sourceId: string | undefined) => {
  const { work, known, report, record, valuesFor, sourceValues } = c
  const accountId = item.accountId!
  const latest = known.entry(t.id)
  const values = valuesFor(item)
  if ((outcome === 'updated' || item.reason === 'amount-changed') && isTxValues(prior) && prior.amount !== values.amount && t.status !== 'reconciled' && t.batchId && item.draft?.table === 'transactions') {
    const side = otherSide(work, known, t, accountId)
    if (side) return replaceSide(c, item, t, side, item.draft.row, sourceId)
  }
  const before: SourceValues = isTxValues(prior) ? prior : { ...values, amount: item.reason === 'pending-posted' ? txEffect(t, accountId) : values.amount, ...(t.status === 'pending' ? { pending: true } : {}) }
  const next = sourceFields(t, accountId, before, values)
  const shared = t.type === 'transfer' && (known.byTarget.get(t.id) ?? []).some((r) => r.sourceAccountId !== sourceId)
  const locked = [...(t.status === 'reconciled' ? ['date', 'amount', 'type', 'accountId', 'toAccountId'] : []), ...(t.splits?.length ? ['amount', 'type'] : []), ...(shared ? ['date', 'amount', 'accountId', 'toAccountId', 'payee', 'notes'] : [])]
  if (t.status === 'reconciled') delete next.status
  // An older pending copy never turns a cleared entry back.
  if (next.status === 'pending' && outcome === 'matched') delete next.status
  const merged = mergeRow(t, latest?.row && isTx(latest.row) ? latest.row : undefined, next, latest?.chosen, locked)
  report.conflicts.push(...merged.conflicts)
  if (!same(merged.row, t)) work.put('transactions', merged.row)
  const source = item.draft?.table === 'activities' && item.kind === 'activity' ? sourceValues(item) as SourceValues : values
  record(item, outcome, { targetId: t.id, applied: { row: merged.base, source, ...(latest?.chosen?.length ? { chosen: latest.chosen } : {}) } })
}

/** One side of a joined transfer has another amount now, so it becomes a row of its own and the other side stays. */
const replaceSide = (c: Ctx, item: PlanItem, t: Transaction, side: OtherSide, draft: Transaction, sourceId: string | undefined) => {
  const { work, known, now, batchId, state, report, accountsUsed, record, valuesFor } = c
  detach(work, t, side)
  accountsUsed.add(side.accountId)
  const row: Transaction = { ...draft, batchId, createdAt: now + state.order++ }
  work.put('transactions', row)
  report.transactionIds.push(row.id)
  for (const r of known.byTarget.get(t.id) ?? []) if (r.sourceAccountId === sourceId) { const e = entryOf(r); work.changeRecord(r, { ...r, targetId: row.id, ...(e ? { applied: { ...e, row } } : {}) }) }
  record(item, 'created', { targetId: row.id, applied: { row, source: valuesFor(item) } })
}

const changeActivity = ({ work, known, report, record, valuesFor, sourceValues }: Ctx, item: PlanItem, a: Activity, outcome: 'matched' | 'updated', prior: EntrySource | undefined) => {
  const next: Partial<Activity> = {}
  const after = item.kind === 'activity' ? sourceValues(item) as Partial<Activity> : { date: valuesFor(item).date, cash: valuesFor(item).amount }
  const old: Partial<Activity> = isTxValues(prior) ? { date: prior.date, cash: prior.amount } : prior ?? {}
  if (prior) for (const k of new Set([...Object.keys(old), ...Object.keys(after)]) as Set<keyof Activity>) if (!same(old[k], after[k])) Object.assign(next, { [k]: after[k] })
  const base = known.entry(a.id)?.row
  const merged = mergeRow(a, base && !isTx(base) ? base : undefined, next, [], a.lots?.length ? ['quantity'] : [])
  report.conflicts.push(...merged.conflicts)
  if (!same(merged.row, a)) work.put('activities', merged.row)
  record(item, outcome, { targetId: a.id, applied: { row: merged.base, source: sourceValues(item) } })
}

/* Rows that add no entry */

/** Every row that is already here is noted, so that undoing the import that brought it keeps what this one also has. */
const repeatRow = (c: Ctx, item: PlanItem): Outcome => {
  const { work, records, state } = c
  const held = item.kind === 'removal' ? records.get(item.heldBy ?? '') : undefined
  if (held) {
    // Withdrawn before anyone decided about it, so there is nothing left to review.
    const { applied: _a, targetId: _t, ...old } = held
    work.changeRecord(held, { ...old, outcome: 'removed', message: 'The source removed this before it was decided.' })
    state.written++
    return 'removed'
  }
  if (item.reason !== 'superseded' && item.kind !== 'removal') noteRepeat(c, item)
  return 'duplicate'
}

const noteRepeat = ({ source, work, known, minor, accountsUsed, record, sinceOf, sourceValues }: Ctx, item: PlanItem) => {
  const target = item.target?.id
  if (item.repeat && !source.resolves?.[item.key]) {
    if (item.reason === 'waiting' && item.heldBy) {
      const waits = item.heldBy
      return void minor.push(() => record({ ...item, heldBy: undefined }, 'duplicate', { applied: { waitsFor: waits } satisfies Repeats }))
    }
    if (!target) return
    if (item.kind === 'holding' || item.kind === 'balance' || item.kind === 'retirement') {
      const last = known.byBody.get(bodyOf(item.fingerprint))?.findLast((r) => r.targetId === target)
      const from = item.kind === 'holding' ? sinceOf(item.accountId!, target).since : undefined
      const fact = countOf(last) ?? noteOf(last)
      if (from && last && (!fact?.since || from < fact.since)) {
        accountsUsed.add(item.accountId!)
        return void record(item, 'duplicate', { targetId: target, applied: { ...fact, since: from } })
      }
      return void minor.push(() => record(item, 'duplicate', { targetId: target, ...(last?.applied !== undefined ? { applied: last.applied } : {}) }))
    }
    // Some connections send the same activity every day. One more import that has it is enough.
    if (item.kind === 'activity' && source.kind === 'sync' && new Set(known.byTarget.get(target)?.map((r) => r.batchId)).size > 1) return
  }
  const row = target ? known.entry(target)?.row ?? work.get('transactions', target) ?? work.get('activities', target) : undefined
  record(item, 'duplicate', { ...(target ? { targetId: target } : {}), ...(row ? { applied: { row, source: sourceValues(item) } } : {}) })
}

/** Rows that are not valid, that the user did not want, or whose removal the user did not want. */
const refuseRow = ({ known, report, original, record, sourceValues }: Ctx, item: PlanItem, op: 'reject' | 'skip' | 'keep'): Outcome => {
  if (op === 'reject') {
    const { location } = original(item)
    report.rejected.push({ message: item.message ?? messageOf('invalid'), ...(location ? { location } : {}) })
    record(item, 'rejected')
    return 'rejected'
  }
  if (op === 'keep') record(item, 'rejected', { message: 'The source removed this, and you kept it.' })
  // The row stays as it is, and the same change is not proposed again.
  else if (item.action === 'update' && item.target && (item.kind === 'transaction' || item.kind === 'activity'))
    record(item, 'matched', { targetId: item.target.id, message: 'You kept your version.', applied: { ...known.entry(item.target.id), source: sourceValues(item) } })
  else record(item, 'rejected', { message: 'You chose not to import this row.' })
  return 'declined'
}

/** What could not be read as a row at all. */
const rejectUnread = ({ createId, batchId, work, report, state }: Ctx, e: SourceBatch['errors'][number]) => {
  const location = e.location ? { location: e.location } : {}
  report.rejected.push({ message: e.message, ...location })
  work.addRecord({ id: createId(), batchId, kind: 'transaction', fingerprint: invalidFingerprint(), original: e.original ?? null, outcome: 'rejected', message: e.message, ...location })
  state.written++
}

const holdRow = ({ batch, source, report, held, record, kept }: Ctx, item: PlanItem): Outcome => {
  if (item.kind === 'transaction' && item.accountId) held.push({ accountId: item.accountId, date: batch.transactions[item.index].date, amount: batch.transactions[item.index].amount })
  report.reviewIds.push(source.resolves?.[item.key] || record(item, 'review', { ...(item.target ? { targetId: item.target.id } : {}), applied: kept(item) }).id)
  return 'review'
}

/** An entry that a row of this import was matched with stays. */
const removeRow = ({ work, known, places, accountsUsed, record }: Ctx, item: PlanItem, matchedTargets: ReadonlySet<string>): Outcome => {
  const id = item.target?.id
  const t = work.get('transactions', id)
  if (!id || !(t ?? work.get('activities', id)) || matchedTargets.has(id)) return 'duplicate'
  const mine = places.get(item.accountKey)?.accountId
  const side = t && mine ? otherSide(work, known, t, mine) : undefined
  if (t && side) {
    detach(work, t, side)
    accountsUsed.add(side.accountId)
  } else work.remove(t ? 'transactions' : 'activities', id)
  record(item, 'removed', { targetId: id, message: 'The source removed this entry.' })
  return 'removed'
}

/* What the source states */

const addFact = ({ batch, index, facts, cashFacts, valueOnly, accountsUsed, record, ensureHolding, addPrice, sinceOf }: Ctx, item: PlanItem): Outcome => {
  const h = batch.holdings[item.index] as SourceHolding
  const accountId = item.accountId!
  accountsUsed.add(accountId)
  if (h.security.kind === 'cash') {
    const q = dec(h.quantity)
    const value = h.value ?? (q ? q.times(dec(h.price) ?? 1).times(100).toDecimalPlaces(0).toNumber() : undefined)
    if (value !== undefined) {
      const days = cashFacts.get(accountId) ?? new Map<ISODate, Cents>()
      cashFacts.set(accountId, days.set(h.date, (days.get(h.date) ?? 0) + value))
    }
    record(item, 'created', { applied: { cash: value, date: h.date } })
    return 'created'
  }
  if (h.quantity === undefined) {
    valueOnly.add(accountId)
    const there = index.holding(h.security, accountId)
    record(item, 'created', { ...(there ? { targetId: there.id } : {}), applied: { ...(there ? { holdingId: there.id } : {}), date: h.date, value: h.value, ...(h.costBasis !== undefined ? { costBasis: h.costBasis } : {}) } })
    return 'created'
  }
  const holdingId = ensureHolding(h.assetClass ? { ...h.security, assetClass: h.assetClass } : h.security, accountId)
  const quantity = dec(h.quantity)!
  // Options are quoted per share, so the value per contract is what the position is worth.
  const each = h.value !== undefined && !quantity.isZero() ? new Dec(h.value).div(100).div(quantity) : undefined
  addPrice(holdingId, h.date, h.security.kind === 'option' ? each ?? undefined : dec(h.price) ?? each)
  const fact: StatedCount = { ...sinceOf(accountId, holdingId), holdingId, date: h.date, quantity: quantity.toFixed(), ...(h.value !== undefined ? { value: h.value } : {}), ...(h.costBasis !== undefined ? { costBasis: h.costBasis } : {}) }
  facts.push({ ...fact, key: item.key, accountId })
  record(item, 'created', { targetId: holdingId, applied: fact })
  return 'created'
}

const addBalance = ({ batch, source, createId, batchId, work, anchors, accountsUsed, record }: Ctx, item: PlanItem, op: Op): Outcome => {
  const b = batch.balances[item.index]
  const accountId = item.accountId!
  const date = balanceDate(b)
  accountsUsed.add(accountId)
  const there = work.get('balanceSnapshots', item.target?.id)
  const row: BalanceSnapshot = {
    id: there?.id ?? createId(), accountId, date, balance: b.balance, source: source.kind === 'sync' ? 'provider' : 'statement', batchId,
    ...(b.available !== undefined ? { available: b.available } : {}), ...(b.currency ? { currency: b.currency } : {}),
  }
  work.put('balanceSnapshots', row)
  push(anchors, accountId, { date, balance: b.balance, ...(b.role === 'opening' ? { opening: true } : {}) })
  record(item, op === 'update' || there ? 'updated' : 'created', { targetId: row.id, applied: { row } })
  return there ? 'updated' : 'created'
}

const addRetirement = ({ batch, createId, batchId, work, accountsUsed, record }: Ctx, item: PlanItem): Outcome => {
  const r = batch.retirement[item.index]
  accountsUsed.add(item.accountId!)
  const there = work.get('retirementDetails', item.target?.id)
  const row = work.put('retirementDetails', {
    ...(there ?? { id: createId(), accountId: item.accountId!, asOf: r.asOf, origin: 'imported' as const }), batchId,
    ...(r.vestedBalance !== undefined ? { vestedBalance: r.vestedBalance } : {}), ...(r.vestedRatio !== undefined ? { vestedRatio: r.vestedRatio } : {}),
    ...(r.vestingSchedule?.length ? { vestingSchedule: r.vestingSchedule } : {}), ...(r.matchFormula ? { matchFormula: r.matchFormula } : {}),
  })
  record(item, there ? 'updated' : 'created', { targetId: row.id, applied: { row } })
  return there ? 'updated' : 'created'
}

/** Prices from the batch, and from what holdings were worth. A price that is already there stays. */
const applyPrices = (c: Ctx) => {
  const { plan, batch, work, warn, index, ensureSecurity, prices, addPrice, facts } = c
  const involved = [...new Set(plan.accounts.flatMap((a) => (a.accountId ? [a.accountId] : [])))]
  let unpriced = 0
  for (const p of batch.prices ?? []) {
    const price = dec(p.price)
    const targets = involved.flatMap((id) => index.holding(p.security, id) ?? [])
    if (!price || !targets.length || p.security.kind === 'option') { unpriced++; continue }
    for (const h of targets) if (!prices.get(h.id)?.has(p.date)) addPrice(h.id, p.date, price)
  }
  if (unpriced) warn(`${unpriced} ${unpriced === 1 ? 'price was' : 'prices were'} not used, because no matching holding exists.`)
  for (const s of batch.securities ?? []) if (work.all('holdings').length || facts.length) ensureSecurity(s)
  for (const [id, days] of prices) {
    const h = work.get('holdings', id)!
    // A price that is already there stays: the user may have entered it.
    const priced = new Set(h.prices.map((p) => p.date))
    const added = [...days].filter(([d]) => !priced.has(d)).map(([date, price]) => ({ date, price }))
    if (added.length) work.put('holdings', { ...h, prices: [...h.prices, ...added].sort(byDate) })
  }

}

/** Shares the source states: where activity does not explain them, positions stand in for it. */
function* applyPositions(c: Ctx) {
  const {
    input, limits, plan, data, now, createId, batch, today, decisions, work, batchId, report, warn, state, places, accountsUsed, since, lists, sinceOf,
    facts, anchors,
  } = c
  const placed: { accountId: string; date: ISODate; value: Cents }[] = []
  const factsOn = new Map<ISODate, typeof facts>()
  for (const f of facts) push(factsOn, f.date, f)
  const complete = new Map<string, ISODate>()
  const holdingsOf = new Map<string, { date: ISODate; facts: HoldingFact[] }>()
  const counted: HoldingFact[] = [...facts]
  for (const [accountId, from] of since) {
    // Holdings that are the same as in an earlier update say the same again.
    const listed = plan.items.filter((i) => i.kind === 'holding' && places.get(i.accountKey)?.accountId === accountId && batch.holdings[i.index].security.kind !== 'cash')
    const held = listed.flatMap((i): HoldingFact[] => {
      const h = batch.holdings[i.index]
      const fact = facts.find((f) => f.key === i.key)
      if (fact || i.action !== 'duplicate' || i.reason !== 'same-row' || h.quantity === undefined || !i.target) return fact ? [fact] : []
      return [{ holdingId: i.target.id, date: h.date, quantity: h.quantity, ...(h.value !== undefined ? { value: h.value } : {}), ...(h.costBasis !== undefined ? { costBasis: h.costBasis } : {}) }]
    })
    // A holding that waits for review, or that has no share count, is held as well. The list would seem to say that it is not.
    if (held.length < listed.length) continue
    const date = held.reduce((m, f) => (f.date > m ? f.date : m), '') || ([...(anchors.get(accountId) ?? [])].map((a) => a.date).sort().at(-1) ?? today)
    const all = withClosed(work.ledger(), { accountId, since: from, date, facts: held })
    // An earlier list without something that was sold before it only says the same. Sold after it, the shares came later.
    const firstDay = (id: string) => work.all('activities').reduce((m, a) => (a.holdingId === id && !isPosition(a.id) && a.date < m ? a.date : m), '9999')
    const later = (id: string) => [...(lists.get(accountId)?.keys() ?? [])].some((d) => d >= from && d < firstDay(id))
    holdingsOf.set(accountId, { date, facts: all })
    const allowed = limits.only?.get(accountId)
    for (const f of all) if (allowed && !allowed.has(f.holdingId)) continue
    else if (held.includes(f) ? sinceOf(accountId, f.holdingId).since : !later(f.holdingId)) complete.set(f.holdingId, from)
    counted.push(...all.filter((f) => !facts.includes(f as (typeof facts)[number])))
  }
  const unguessed = new Set(work.all('holdings').flatMap((h) => (limits.off?.has(h.accountId) || limits.only?.get(h.accountId)?.has(h.id) === false ? [h.id] : [])))
  const settling = settleSteps(work, statedCounts(input.known), { createId, now, fresh: counted, since: complete, batchId, plain: unguessed, ...(input.edited ? { edited: input.edited } : {}), ...(input.deleted ? { deleted: input.deleted } : {}) })
  let result = settling.next()
  for (; !result.done; result = settling.next()) yield saving(c)
  const moves = result.value
  // Shares nobody had counted before are new to the account, unlike those that only change their day.
  const settled = moves.filter((s) => !s.added)
  for (const s of moves) if (s.added) placed.push({ accountId: s.accountId, date: s.date, value: counted.find((f) => f.holdingId === s.holdingId)?.value ?? 0 })
  for (const s of moves) accountsUsed.add(s.accountId)
  if (settled.some((s) => s.unexplained)) warn('The imported activity adds up to more shares than an earlier statement showed. The stated count was kept, so some sale or transfer may be missing.')
  else if (settled.some((s) => !complete.has(s.holdingId))) warn('Shares taken from an earlier statement gave way to the imported activity, so the stated counts still hold.')
  if (moves.some((s) => complete.has(s.holdingId) && s.shares.isPositive())) warn('Some shares were held before the first activity this source has. They are counted from before that day. When they were bought and what they were worth then is not known.')
  const before = facts.length ? new Set(data.activities.map((a) => a.id)) : new Set<string>()
  for (const [date, onDay] of [...factsOn].sort(([a], [b]) => (a < b ? -1 : 1))) {
    yield saving(c)
    const next = work.ledger()
    const book = investmentBook(next, date)
    const activitiesOf = new Map<string, Activity[]>()
    for (const a of next.activities) if (a.holdingId) push(activitiesOf, a.holdingId, a)
    let at = 0
    for (const f of onDay) {
      if (++at % 250 === 0) yield saving(c)
      const stated = dec(f.quantity)!
      const held = book.holdings.get(f.holdingId)!.held
      const gap = stated.minus(held)
      if (gap.abs().lt(ROUNDING)) {
        const cost = costOfPosition(next, f.holdingId, date, f.costBasis)
        if (cost) work.put('activities', { ...work.get('activities', cost.id)!, costBasis: cost.cost })
        continue
      }
      const d = decisions[f.key]
      const wish = d?.do === 'import' ? d.position : undefined
      const add = (row: Partial<Activity> & { quantity: string; date: ISODate; kind: Activity['kind'] }, value: Cents) => {
        const a = newPosition(createId(), { accountId: f.accountId, holdingId: f.holdingId, batchId, createdAt: now + state.order++, ...row })
        work.put('activities', a)
        placed.push({ accountId: f.accountId, date: a.date, value })
      }
      const entries = investmentEntries({ activities: activitiesOf.get(f.holdingId) ?? [] })
      const value = f.value ?? 0
      const last = entries.at(-1)
      if (wish !== 'leave') {
        if (!entries.length) {
          add({ kind: stated.isNegative() ? 'transfer-out' : 'transfer-in', quantity: stated.abs().toFixed(), date, ...(f.costBasis !== undefined && !stated.isNegative() ? { costBasis: f.costBasis } : {}) }, value)
          continue
        }
        if (entries.every((e) => isPosition(e.id))) {
          // Only statements feed this holding. An older one than those already recorded is kept as a fact.
          if (date > last!.date) {
            add({ kind: gap.isPositive() ? 'transfer-in' : 'transfer-out', quantity: gap.abs().toFixed(), date }, 0)
            warn('Some share counts changed without recorded activity. The change was added with an unknown cost.')
            continue
          }
          if (date === last!.date || !before.has(last!.id)) { report.quantities.push({ holdingId: f.holdingId, date, stated: f.quantity, calculated: held.toFixed() }); continue }
          continue
        }
        // Shares were taken off for an older count. This one shows that the recorded activity was right.
        const off = entries.filter((e) => isPosition(e.id) && e.kind === 'transfer-out' && e.date <= date)
        if (off.length && !entries.some((e) => e.kind === 'split' && e.date >= off[0].date) && off.reduce((s, e) => s.plus(e.quantity!), new Dec(0)).minus(gap).abs().lt(ROUNDING)) {
          for (const e of off) work.remove('activities', e.id)
          continue
        }
        const start = entries.some((e) => before.has(e.id)) ? undefined : startingShares(entries.filter((e) => e.date <= date), stated)
        if (start) {
          // Held before the first recorded activity. The arithmetic is exact; what those shares cost is not known.
          add({ kind: 'transfer-in', quantity: start.toFixed(), date: addDays(entries[0].date, -1), description: 'Shares held before the first imported activity' }, value)
          warn('Some shares were held before the first imported activity. They were added with an unknown cost.')
          continue
        }
        if (wish === 'set') { add({ kind: gap.isPositive() ? 'transfer-in' : 'transfer-out', quantity: gap.abs().toFixed(), date, description: 'Share count set to the statement' }, 0); continue }
      }
      report.quantities.push({ holdingId: f.holdingId, date, stated: f.quantity, calculated: held.toFixed() })
    }
  }

  return { placed, complete, holdingsOf, counted, moves, settled }
}
type Positions = ReturnType<typeof applyPositions> extends Generator<unknown, infer R> ? R : never

/** Starting balances: a new account starts so that it agrees with what was stated; a known balance never changes unnoticed. */
function* applyOpenings(c: Ctx, { placed, counted, settled }: Positions) {
  const { input, limits, plan, data, unattended, batch, today, work, missing, warn, fresh, accountOf, accountsUsed, since, facts, cashFacts, valueOnly, anchors } = c
  const entryChanges: EntryChange[] = []
  for (const table of ['transactions', 'activities'] as const) for (const t of work.touched(table)) entryChanges.push({ ...(t.before ? { before: t.before } : {}), ...(t.after ? { after: t.after } : {}) })
  const startKnown = new Map<string, boolean>()
  const openings: ImportOpening[] = []
  let next = work.ledger()
  const chosenStart = new Set<string>()
  // An account without a balance or any entries, such as one made when a source was linked, starts like a new one.
  const busy = new Set([...data.transactions.flatMap((t) => [t.accountId, t.toAccountId]), ...data.activities.map((a) => a.accountId), ...data.holdings.map((h) => h.accountId), ...data.balanceSnapshots.map((b) => b.accountId)])
  const blank = data.accounts.filter((a) => !a.openingBalance && !busy.has(a.id) && a.kind !== 'asset' && (anchors.has(a.id) || cashFacts.has(a.id))).map((a) => a.id)
  const derived = new Set<string>()
  for (const id of [...fresh, ...blank]) {
    const account = accountOf(id)
    const given = plan.accounts.map((a) => plan.choices[a.key]).some((c) => c && 'create' in c && c.create.id === id && c.create.openingBalance !== undefined)
    if (given) { chosenStart.add(id); startKnown.set(id, true); continue }
    const doubted = plan.items.flatMap((i): Anchor[] => {
      const b = i.kind === 'balance' && i.accountId === id && i.action !== 'reject' ? batch.balances[i.index] : undefined
      return b?.role === 'opening' && !anchors.get(id)?.some((a) => a.opening && a.date === balanceDate(b)) ? [{ date: balanceDate(b), balance: b.balance }] : []
    })
    const start = startOf(onlyAccount(next, id), account, anchors.get(id) ?? [], doubted, cashFacts.get(id), facts.filter((f) => f.accountId === id), today)
    if (!fresh.has(id) && !start.known) continue
    derived.add(id)
    startKnown.set(id, start.known)
    if (start.note) warn(start.note)
    if (!start.known && entryChanges.some((c) => [c.after].some((e) => e && (e.accountId === id || ('toAccountId' in e && e.toAccountId === id))))) warn(`The starting balance of ${account.name} is not known, so its balance counts only the imported entries.`)
    if (valueOnly.has(id)) warn(`Some holdings of ${account.name} have a value but no share count. ${start.known ? 'Their value is part of the cash balance until you add the shares.' : 'Their value is not counted.'}`)
    work.put('accounts', { ...account, openingBalance: start.balance, openingDate: start.date })
    if (start.known) work.put('balanceSnapshots', { id: knownBalanceId(id), accountId: id, date: start.through ?? addDays(start.date, -1), balance: start.balance, source: 'user' })
  }
  yield saving(c)
  /** With all activity and everything held, the starting cash is the only unknown, so it follows from the balance their source states. */
  const solved = new Map<string, StatedBalance>()
  /** Newest first. Also a balance that an earlier update stated in the same way. */
  const statedBalances = (id: string) => plan.items.flatMap((i) => { const b = i.kind === 'balance' && i.accountId === id && i.action !== 'reject' && i.action !== 'review' ? batch.balances[i.index] : undefined; return b && b.role !== 'opening' ? [{ date: balanceDate(b), balance: b.balance }] : [] })
    .sort((a, b) => (a.date < b.date ? 1 : -1))
  const waits = new Set([...plan.items.filter((i) => i.action === 'review').map((i) => i.accountId), ...input.known.filter((r) => r.outcome === 'review').map((r) => data.sourceAccounts.find((s) => s.id === r.sourceAccountId)?.accountId)])
  for (const id of since.keys()) {
    const stated = statedBalances(id)[0]
    if (stated && !limits.only?.has(id) && !fresh.has(id) && !derived.has(id) && !input.edited?.has(id) && !waits.has(id) && pricedOn(next, id, stated.date)) solved.set(id, { accountId: id, ...stated, source: 'provider' })
  }
  /** Holdings whose number of shares was stated before, or that were sold by now, so the known balance has dealt with them. */
  const alreadyStated = new Set([...settled.map((s) => s.holdingId), ...counted.flatMap((f) => (f.quantity === '0' ? [f.holdingId] : []))])
  const lastCount = new Map<string, ISODate>()
  for (const f of [...statedCounts(input.known), ...settled.filter((s) => !s.shares.isZero())]) if (f.date > (lastCount.get(f.holdingId) ?? '')) lastCount.set(f.holdingId, f.date)
  /** Activity that only explains shares stated before changes nothing about today, so its cash was in the known balance as well. */
  const explainedCash = (accountId: string, asOf: ISODate): Cents => {
    const cash = (a: Moved | undefined) => (a && 'cash' in a && a.accountId === accountId && settled.some((s) => s.holdingId === a.holdingId) && a.date >= asOf && a.date <= (lastCount.get(a.holdingId!) ?? '') ? a.cash : 0)
    return entryChanges.reduce((n, c) => n + cash(c.after) - cash(c.before), 0)
  }
  /**
   * The starting cash with which a total that a source stated, and that the ledger agreed with, still holds. What is
   * learnt about the time before cannot change it. Undefined when there is none, or when a newer total says otherwise.
   */
  const agreeing = (account: Account, asOf: ISODate, plain: Pick<Account, 'openingBalance' | 'openingDate'>): Cents | undefined => {
    const last = data.balanceSnapshots.filter((b) => b.accountId === account.id && b.source !== 'user' && b.date >= asOf).sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    if (!last || waits.has(account.id) || !pricedOn(next, account.id, last.date) || startingCashError(data, last)) return undefined
    const off = (opening: Cents, b: { date: ISODate; balance: Cents }) =>
      startingCashError({ ...next, accounts: [{ ...account, openingBalance: opening, openingDate: plain.openingDate }] }, { ...b, accountId: account.id })
    const kept = plain.openingBalance + off(plain.openingBalance, last)
    const newer = (anchors.get(account.id) ?? []).filter((a) => !a.opening && a.date > last.date).sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    return newer && off(kept, newer) && !off(plain.openingBalance, newer) ? undefined : kept
  }
  const base: LedgerData = { ...data, accounts: [...data.accounts.filter((a) => !derived.has(a.id)), ...[...chosenStart].map(accountOf)], holdings: next.holdings }
  const planned = planOpenings(base, entryChanges, today)
  next = work.ledger()
  for (const account of base.accounts) {
    let p = planned.find((x) => x.account.id === account.id)
    const asOf = p?.asOf ?? account.openingDate
    const counts = account.kind === 'investment' && !solved.has(account.id) && (!!p || account.openingBalance !== 0)
    const newShares = counts ? sharesInKnownBalance(data, next, account.id, asOf, placed, alreadyStated) : 0
    const shares = newShares + (counts ? explainedCash(account.id, asOf) : 0)
    if (!p && !newShares && !shares) continue
    const settledBy = counts ? agreeing(account, asOf, p?.outcomes.included ?? account) : undefined
    if (settledBy !== undefined) {
      const { openingDate } = p?.outcomes.included ?? account
      const today0 = balances(onlyAccount(next, account.id), today)[account.id] - account.openingBalance
      const kept = { openingBalance: settledBy, openingDate, today: today0 + settledBy }
      const {
        doubt: _d, ...rest } = p ?? { account, asOf, known: account.openingBalance, entries: 0, sameDay: 0, automatic: 'included' as const, outcomes: { added:
        kept, included: kept },
      }
      p = { ...rest, automatic: 'included', outcomes: { ...rest.outcomes, included: kept } }
    } else if (newShares || shares) {
      const now = balances(onlyAccount(next, account.id), today)[account.id]
      const now0 = now - account.openingBalance
      const added = p?.outcomes.added ?? { openingBalance: account.openingBalance, openingDate: account.openingDate, today: 0 }
      const kept = (p?.outcomes.included.openingBalance ?? account.openingBalance) - shares
      p = {
        ...(p ?? { account, asOf, known: account.openingBalance, entries: 0, sameDay: 0, automatic: 'included' as const }), ...(newShares ? { automatic: null, doubt: 'holdings' as const } : {}),
        outcomes: { added: { ...added, today: now0 + added.openingBalance }, included: { openingBalance: kept, openingDate: p?.outcomes.included.openingDate ?? account.openingDate, today: now0 + kept } },
      }
    }
    const plan = p!
    const stated = [...(anchors.get(account.id) ?? [])].sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    let recommended: OpeningChoice | undefined
    if (stated && stated.date >= plan.asOf) {
      const at = clearedBalance({ ...onlyAccount(next, account.id) }, account.id, stated.date) - account.openingBalance
      const fits = (['included', 'added'] as const).filter((c) => plan.outcomes[c].openingBalance + at === stated.balance)
      if (fits.length === 1) recommended = fits[0]
    }
    openings.push({ ...plan, ...(recommended ? { recommended } : {}) })
  }
  const choices: Record<string, OpeningChoice> = {}
  for (const o of openings) {
    const choice = input.decisions?.openings?.[o.account.id] ?? o.automatic ?? (unattended ? o.recommended ?? (o.doubt === 'zero' ? 'added' : 'included') : undefined)
    if (choice) choices[o.account.id] = choice
    else missing.openings.push(o.account.id)
  }
  for (const c of openingChanges(base, entryChanges, openings.filter((o) => choices[o.account.id]), choices)) {
    if (c.table === 'accounts' && c.row) work.put('accounts', { ...accountOf(c.id), openingBalance: c.row.openingBalance, openingDate: c.row.openingDate })
    else if (c.table === 'balanceSnapshots') c.row ? work.put('balanceSnapshots', c.row) : work.remove('balanceSnapshots', c.id)
  }

  for (const [id, stated] of solved) {
    const error = startingCashError(work.ledger(), stated)
    if (!error) continue
    work.put('accounts', { ...accountOf(id), openingBalance: accountOf(id).openingBalance + error })
  }
  /* With all activity since a day, the cash the account started with was there before that day as well */
  const shifted = new Set<string>()
  for (const [id, from] of since) {
    const account = accountOf(id)
    const day = addDays(from, -1)
    if (!account.openingBalance || account.openingDate <= day || chosenStart.has(id) || input.edited?.has(id) || (derived.has(id) && !startKnown.get(id))) continue
    work.put('accounts', { ...account, openingDate: day })
    accountsUsed.add(id)
    shifted.add(id)
  }

  return { openings, startKnown, shifted, statedBalances, entryChanges }
}
type Opened = ReturnType<typeof applyOpenings> extends Generator<unknown, infer R> ? R : never

/** The batch, its audit entry and the report. */
function* finish(c: Ctx, { moves, holdingsOf }: Positions, { openings, startKnown, shifted, statedBalances, entryChanges }: Opened): Generator<ImportProgress, Tried> {
  const { data, now, createId, source, today, work, batchId, missing, counts, report, state, fresh, accountsUsed, since, facts, anchors, held } = c
  /* The batch itself */
  yield saving(c)
  const next = work.ledger()
  const empty = !state.written && !moves.length && !shifted.size && source.kind === 'sync'
  yield saving(c)
  const byRecord = new Set([...report.transactionIds, ...report.activityIds])
  const undo = work.undo((table, id) => table === 'sourceAccounts' ? data.sourceAccounts.some((s) => s.id === id && s.accountId === work.get('sourceAccounts', id)?.accountId) : byRecord.has(id))
  // Noted even when nothing changed, because undoing must then leave the starting balance alone as well.
  for (const o of openings) for (const [table, id] of [['accounts', o.account.id], ['balanceSnapshots', knownBalanceId(o.account.id)]] as const) {
    if (undo.some((u) => u.table === table && u.id === id)) continue
    const row = work.get(table, id) ?? null
    undo.push({ table, id, before: row, after: row })
  }
  const connection = data.connections.find((c) => c.id === source.connectionId)
  if (connection && source.patch) {
    const patched = { ...connection, ...source.patch }
    for (const k of Object.keys(patched) as (keyof typeof patched)[]) if (patched[k] === undefined) delete patched[k]
    work.put('connections', patched)
    if (patched.checkpoint !== connection.checkpoint) undo.push({ table: 'connections', id: connection.id, before: { checkpoint: connection.checkpoint }, after: { checkpoint: patched.checkpoint } })
  }
  if (!empty) {
    report.batchId = batchId
    work.put('importBatches', {
      id: batchId, createdAt: now, connectionId: source.connectionId, kind: source.kind, accountIds: [...accountsUsed], counts, status: 'applied', warnings: report.warnings,
      ...(source.fileName ? { fileName: source.fileName.slice(0, 255) } : {}), ...(source.fileHash ? { fileHash: source.fileHash } : {}), ...(source.format ? { format: source.format } : {}),
    })
  }
  if (source.run) work.put('syncRuns', { ...source.run, status: 'succeeded', finishedAt: source.run.finishedAt ?? now, ...(empty ? {} : { batchId }) })

  yield saving(c)

  /* Report */
  const [was, is] = [balances(data, today), balances(next, today)]
  report.accounts = [...new Set([...accountsUsed, ...entryChanges.flatMap((c) => [c.before, c.after].flatMap((e) => (e ? ['toAccountId' in e ? e.toAccountId : undefined, e.accountId] : [])))])]
    .flatMap((id) => { const a = next.accounts.find((x) => x.id === id); return a ? [{ accountId: a.id, name: a.name, isNew: fresh.has(a.id), before: was[a.id] ?? 0, after: is[a.id] ?? 0, startKnown: startKnown.get(a.id) ?? true }] : [] })
  for (const [accountId, list] of anchors) {
    const latest = [...list].sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    report.reconciliations.push(reconcileBalance(next, { accountId, ...latest, source: source.kind === 'sync' ? 'provider' : 'statement' }, held, facts))
  }
  yield saving(c)
  const changes = work.changes()
  if (!empty) {
    const detail: ImportAudit = { undo, repeats: true, report: { counts, matched: report.matched, declined: report.declined, conflicts: report.conflicts } }
    changes.push(put('auditLog', { id: createId(), at: now, action: 'import.applied', batchId, detail }))
  }
  const corrected = new Map<string, Stated>()
  for (const id of new Set([...since.keys(), ...moves.flatMap((s) => (s.guess ? [s.accountId] : []))])) {
    const list = holdingsOf.get(id)
    const own = facts.filter((f) => f.accountId === id)
    const stated = statedBalances(id)[0]
    corrected.set(id, { accountId: id, date: (list?.date ?? own.reduce((m, f) => (f.date > m ? f.date : m), '')) || today, counts: list?.facts ?? own, ...(stated ? { balance: stated } : {}) })
  }
  return { changes, next, report, openings, missing, corrected }
}
const leftAlone = (name: string) => `The earlier history of ${name} was not corrected in full, because its total or share counts of today would have changed. Compare it with what the institution shows.`

interface Anchor { date: ISODate; balance: Cents; /** Printed as the balance the statement starts with. */ opening?: true }
/** Works the starting balance of a new account back from what was stated, or leaves it unknown. */
const startOf = (own: LedgerData, account: Account, anchors: Anchor[], doubted: Anchor[], cash: Map<ISODate, Cents> | undefined, facts: HoldingFact[], today: ISODate): { balance: Cents; date: ISODate; known: boolean; /** The balance already counts entries up to this day. */ through?: ISODate; note?: string } => {
  const blank = { ...own, accounts: [{ ...account, openingBalance: 0, openingDate: '1900-01-01' }] }
  const dates = [...own.transactions, ...own.activities].map((e) => e.date)
  // A printed opening balance is the start itself, unless it includes securities: the same shares are added as holdings.
  // Any other balance has to be worked back through the entries.
  const securities = account.kind === 'investment' && (facts.length > 0 || own.activities.some((a) => a.holdingId))
  const usable = securities ? anchors.filter((a) => !a.opening) : anchors
  if (securities && !usable.length && anchors.length && cash === undefined)
    return {
      balance: 0, date: [...dates, ...anchors.map((a) => a.date)].reduce((m, d) => (d < m ? d : m)), known: false, note: `Only an opening balance was stated
      for ${account.name}, and it includes its holdings. The starting cash was left unknown.`,
    }
  const latest = usable.filter((a) => a.opening).sort((a, b) => (a.date < b.date ? -1 : 1))[0] ?? [...usable].sort((a, b) => (a.date < b.date ? 1 : -1))[0]
  const cashDay = cash && [...cash.keys()].sort().at(-1)
  const first = (...more: ISODate[]) => [...dates, ...more].reduce((m, d) => (d < m ? d : m), more[0] ?? today)
  if (cashDay !== undefined) {
    const flows = own.transactions.reduce((s, t) => s + (t.date <= cashDay && t.status !== 'pending' ? txEffect(t, account.id) : 0), 0) + own.activities.reduce((s, a) => s + (a.date <= cashDay ? a.cash : 0), 0)
    return { balance: cash!.get(cashDay)! - flows, date: first(cashDay), known: true }
  }
  if (!latest) return { balance: 0, date: first(), known: false }
  const priced = positions(blank, latest.date, account.id).every((p) => !p.shares || p.priceDate === latest.date || facts.some((f) => f.holdingId === p.holding.id && f.date === latest.date && f.value !== undefined))
  if (!priced) return { balance: 0, date: first(latest.date), known: false, note: `The total of ${account.name} could not be split into cash and holdings, because some holdings have no price on that day.` }
  // Without entries, the balance is shown from the day it was stated, and entries of that day that arrive later are part of it.
  const start = first(...anchors.map((a) => addDays(a.date, 1)))
  const balance = latest.balance - clearedBalance(blank, account.id, latest.date)
  if (!latest.opening && !securities && doubted.some((d) => balance + clearedBalance(blank, account.id, d.date) !== d.balance))
    return {
      balance: 0, date: first(latest.date), known: false, note: `The opening balance printed for ${account.name} does not fit its other balances and
      entries, and it was not confirmed. The starting balance was left unknown.`,
    }
  return { balance, date: start > latest.date ? latest.date : start, known: true, ...(start > latest.date ? { through: latest.date } : {}) }
}

/** Value of imported shares that nobody had stated before and that were there when the balance of the account was noted down. */
const sharesInKnownBalance = (data: LedgerData, next: LedgerData, accountId: string, asOf: ISODate, placed: { accountId: string; date: ISODate; value: Cents }[], stated: ReadonlySet<string>): Cents => {
  const day = addDays(asOf, -1)
  const before = new Map(positions(data, day, accountId).map((p) => [p.holding.id, p]))
  const added = positions(next, day, accountId).reduce((s, p) => {
    const old = before.get(p.holding.id)
    // A price learnt from the activity is not a share.
    return stated.has(p.holding.id) || p.quantity === (old?.quantity ?? '0') ? s : s + p.value - (old?.value ?? 0)
  }, 0)
  return added + placed.filter((p) => p.accountId === accountId && p.date >= asOf).reduce((s, p) => s + p.value, 0)
}
