import { addDays, todayISO } from '@/core/dates'
import { ChangedElsewhere, coldTable, hasUnsavedChanges, newId, put, snapshot, TABLES, useLedger, type Change } from '@/core/store'
import type { Account, Activity, AuditEntry, Connection, ImportBatch, Institution, ISODate, LedgerData, SourceRecord, SyncRun } from '@/core/types'
import { openingChanges, planOpenings } from '@/data/opening'
import type { HoldingFact } from '@/engine'
import { emptyBatch, type SourceAccountInfo, type SourceBatch } from '@/integrations/core'
import { MANUAL, resolveAccounts } from './accounts'
import { buildSteps, type Built } from './build'
import { learnedRule } from './classify'
import { isUndone, waitsFor, loadKnown, loadStated, recordsBy } from './known'
import { isPosition, settleSteps, withClosed, type FullRead, type StatedCount } from './positions'
import { changedCounts, keepsToday, securityOf, type Stated } from './safe'
import { joinTransfer, MERGE, planMerge, type MergeOptions, type MergePlan } from './link'
import { planDifferences, planSteps, runResponsive, type Progress } from './plan'
import { countsChanged, pricedOn, reconcileAccount, startingCashError, type HeldAmount } from './reconcile'
import { planRollback, type RollbackDecision, type RollbackPlan } from './rollback'
import type { AccountChoice, Decisions, Held, ImportAudit, ImportPlan, ImportReport, ImportSource, IncomingBatch, UndoEntry } from './types'
import { same } from './equal'
import { Work } from './work'

export type PipelineErrorCode = 'unsaved-changes' | 'not-saved' | 'busy' | 'not-found' | 'not-allowed' | 'stale-checkpoint'
export class PipelineError extends Error {
  constructor(readonly code: PipelineErrorCode, message: string, options?: ErrorOptions) { super(message, options) }
}
export interface RunOptions { signal?: AbortSignal; onProgress?: (p: Progress) => void; today?: ISODate }

const HIGH = '\uffff'
/** Records are read from disk and rows from memory. While a write is waiting to be repeated, the two do not match. */
const settled = () => {
  if (hasUnsavedChanges()) throw new PipelineError('unsaved-changes', 'Earlier changes are not saved yet. Try again in a moment.')
}
const isCurrent = (data: LedgerData) => {
  const now = useLedger.getState()
  return TABLES.every((t) => now[t] === data[t])
}
/** One import, rollback or merge at a time. */
let line: Promise<unknown> = Promise.resolve()
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  // Another tab, or the user in this one, may have changed something since. Then it is worked out again from what is on disk.
  const again = async (): Promise<T> => {
    for (let i = 0; i < 5; i++) {
      try { return await work() } catch (e) {
        // Loading waits for an edit that is being saved right now. One that cannot be saved is reported in the end.
        if (!(e instanceof ChangedElsewhere || (i < 4 && e instanceof PipelineError && e.code === 'unsaved-changes'))) throw e
        await useLedger.getState().load()
      }
    }
    throw new PipelineError('busy', 'The ledger keeps changing. Try again in a moment.')
  }
  const p = line.then(again, again)
  line = p.catch(() => undefined)
  return p
}
/** `base` is what the changes were worked out from. A write that fails leaves the ledger as it was. */
const save = async (base: LedgerData, changes: Change[]) => {
  try {
    await useLedger.getState().writeFrom(base, changes)
  } catch (cause) {
    if (cause instanceof ChangedElsewhere) throw cause
    throw new PipelineError('not-saved', 'The changes could not be written to disk, so nothing was changed. Try again.', { cause })
  }
}
/** Reads from disk, then works on memory. Starts over if the ledger changed in between, so decisions never rest on old data. */
const onCurrentData = async <T>(read: (data: LedgerData) => Promise<T>): Promise<{ data: LedgerData; read: T }> => {
  for (let i = 0; i < 10; i++) {
    settled()
    const data = snapshot()
    const result = await read(data)
    if (isCurrent(data)) return { data, read: result }
  }
  throw new PipelineError('busy', 'The ledger keeps changing. Try again in a moment.')
}

/* Importing */

/** Works out what an import would do. Nothing is changed. Call it again when the user picks other accounts. */
export const planImport = async (batch: IncomingBatch, source: ImportSource, choices: Record<string, AccountChoice> = {}, o: RunOptions = {}): Promise<ImportPlan> => {
  const { data, read: known } = await onCurrentData((d) => loadKnown(batch, source, d))
  return runResponsive(planSteps({ batch, source, data, known, choices, today: o.today ?? todayISO() }), o)
}

/** What the user did to rows that imports made. Nothing that is learnt later about the history may take it back. */
interface ByUser {
  /** Starting balances and stated shares that are not as an import or an undo left them. */
  edited: ReadonlySet<string>
  /** Holdings whose stated shares were deleted. */
  deleted: ReadonlySet<string>
}
const byUser = async (accountIds: ReadonlySet<string>, data: LedgerData): Promise<ByUser> => {
  const shares = new Map(data.activities.flatMap((a) => (accountIds.has(a.accountId) && isPosition(a.id) ? [[a.id, a] as const] : [])))
  const accounts = new Map(data.accounts.flatMap((a) => (accountIds.has(a.id) ? [[a.id, a] as const] : [])))
  const edited = new Set([...shares.keys(), ...accounts.keys()])
  /** Stated shares that are not there any more, with the last thing an import did to them. */
  const missing = new Map<string, Activity | null>()
  const undone = new Set(data.importBatches.filter((b) => b.status !== 'applied').map((b) => b.id))
  const core = (a: Activity) => [a.kind, a.date, a.quantity, a.price, a.cash]
  const start = (a: Account) => [a.openingBalance, a.openingDate]
  const check = (u: Pick<UndoEntry, 'table' | 'id' | 'after'>) => {
    if (u.table === 'activities' && isPosition(u.id)) {
      const share = shares.get(u.id)
      if (!share) missing.set(u.id, u.after as Activity | null)
      else if (u.after && same(core(share), core(u.after as Activity))) edited.delete(u.id)
    } else if (u.table === 'accounts' && u.after && accounts.has(u.id) && same(start(accounts.get(u.id)!), start(u.after as Account))) edited.delete(u.id)
  }
  for (const b of [...data.importBatches].sort((x, y) => x.createdAt - y.createdAt)) {
    if (!b.accountIds.some((id) => accountIds.has(id))) continue
    for (const e of await auditTrail(b.id)) {
      const detail = e.detail as Partial<ImportAudit> & { positions?: Activity[] }
      if (e.action !== 'import.rolled-back' && undone.has(b.id)) continue
      detail.undo?.forEach(check)
      detail.positions?.forEach((after) => check({ table: 'activities', id: after.id, after }))
    }
  }
  return { edited, deleted: new Set([...missing.values()].flatMap((a) => (a?.holdingId && !undone.has(a.batchId ?? '') ? [a.holdingId] : []))) }
}
const byUserFor = (batch: IncomingBatch, source: ImportSource, data: LedgerData): Promise<Partial<ByUser>> => {
  if (!batch.activityFrom?.length) return Promise.resolve({})
  const keys = new Set(batch.activityFrom.map((a) => a.account))
  return byUser(new Set(data.sourceAccounts.flatMap((s) => (s.connectionId === source.connectionId && keys.has(s.externalId) && s.accountId ? [s.accountId] : []))), data)
}

export type ImportPreview = Pick<Built, 'report' | 'openings' | 'missing'>
/** The result of the decisions so far: counts, balances before and after, reconciliation, and what is still to be decided. */
export const previewImport = async (plan: ImportPlan, decisions: Decisions = {}, o: RunOptions = {}): Promise<ImportPreview> => {
  const { data, read: [known, own] } = await onCurrentData((d) => Promise.all([loadKnown(plan.batch, plan.source, d), byUserFor(plan.batch, plan.source, d)]))
  const { report, openings, missing } = await runResponsive(buildSteps({ plan, decisions, data, known, ...own, now: Date.now() }), o)
  return { report, openings, missing }
}

export type ApplyResult =
  | { status: 'applied'; report: ImportReport }
  /** The ledger changed since the plan was shown. Nothing was saved: show the new plan and ask about `keys` again. */
  | { status: 'changed'; plan: ImportPlan; keys: string[] }
  | { status: 'undecided'; missing: Built['missing']; openings: Built['openings'] }

const apply = async (plan: ImportPlan, decisions: Decisions, o: RunOptions & { unattended?: boolean }): Promise<ApplyResult> => {
  for (let i = 0; i < 10; i++) {
    const { data, read: [known, own] } = await onCurrentData((d) => Promise.all([loadKnown(plan.batch, plan.source, d), byUserFor(plan.batch, plan.source, d)]))
    if (plan.source.since) {
      const connection = data.connections.find((c) => c.id === plan.source.connectionId)
      if (!connection || connection.status === 'disconnected' || connection.checkpoint !== plan.source.since.checkpoint)
        throw new PipelineError('stale-checkpoint', 'The connection changed while its data was being fetched, for example because an update was undone. It has to be fetched again.')
    }
    const latest = await runResponsive(planSteps({ batch: plan.batch, source: plan.source, data, known, choices: plan.choices, today: plan.today }), o)
    const keys = planDifferences(plan, latest)
    if (keys.length) return { status: 'changed', plan: latest, keys }
    const built = await runResponsive(buildSteps({ plan: latest, decisions, data, known, ...own, now: Date.now(), unattended: o.unattended }), o)
    const { missing } = built
    if (missing.accounts.length || missing.openings.length || missing.items.length) return { status: 'undecided', missing, openings: built.openings }
    o.signal?.throwIfAborted()
    settled()
    if (!isCurrent(data)) continue
    await save(data, built.changes)
    return { status: 'applied', report: built.report }
  }
  throw new PipelineError('busy', 'The ledger keeps changing. Try again in a moment.')
}
/**
 * Checks the plan against the ledger as it is now, then writes rows, originals, batch, audit entry, checkpoint and
 * sync run in one database transaction. Cancelling works until that write begins.
 */
export const applyImport = (plan: ImportPlan, decisions: Decisions = {}, o: RunOptions = {}): Promise<ApplyResult> => inTurn(() => apply(plan, decisions, o))

/** For synchronisation, where nobody can be asked. Doubtful rows, and rows of accounts that are not linked yet, wait for review. */
export const storeSync = (input: { connection: Connection; batch: SourceBatch; run?: SyncRun; patch?: Partial<Connection> }, o: RunOptions = {}): Promise<{ batchId?: string; report: ImportReport }> =>
  inTurn(async () => {
    const { connection, batch, run, patch } = input
    const source: ImportSource = { connectionId: connection.id, kind: 'sync', format: connection.providerId, since: { checkpoint: connection.checkpoint }, ...(run ? { run } : {}), ...(patch ? { patch } : {}) }
    if (!useLedger.getState().connections.some((c) => c.id === connection.id)) throw new PipelineError('not-found', 'This connection was removed.')
    const first = await planImport(batch, source, {}, o)
    const plan = first.undecided.length ? await planImport(batch, source, Object.fromEntries(first.undecided.map((k) => [k, { ignore: true as const }])), o) : first
    for (let i = 0, next = plan; i < 5; i++) {
      const result = await apply(next, {}, { ...o, unattended: true })
      if (result.status === 'applied') return { report: result.report, ...(result.report.batchId ? { batchId: result.report.batchId } : {}) }
      if (result.status === 'undecided') throw new PipelineError('not-allowed', 'Some rows need a decision that cannot be made automatically.')
      next = result.plan
    }
    throw new PipelineError('busy', 'The ledger keeps changing. Try again in a moment.')
  })

/** Marks the import that `repairHistory` makes. */
const REPAIR = 'history'
/** What the repair of one account changes, and in plain words what it did or why it did not. */
interface Repaired { work: Work; text: string }
interface RepairFacts extends ByUser { stated: StatedCount[]; waiting: ReadonlySet<string | undefined> }

/** Tries the whole correction, then only days, and keeps what leaves today's total and share counts right. */
function* repairAccount(data: LedgerData, read: FullRead, facts: RepairFacts, batchId: string, today: ISODate): Generator<void, Repaired | undefined> {
  const account = data.accounts.find((a) => a.id === read.accountId)!
  const byHand = facts.edited.has(account.id)
  const balances = data.balanceSnapshots.filter((s) => s.accountId === account.id && s.source === 'provider' && s.date === read.date)
  const balance = balances.length === 1 ? balances[0] : undefined
  const says: Stated = { accountId: account.id, date: read.date, counts: read.facts, ...(balance ? { balance } : {}) }
  function* attempt(only?: ReadonlySet<string>): Generator<void, Work> {
    const work = new Work(data)
    let n = 0
    const list = read.facts.filter((f) => !only || only.has(f.holdingId))
    const since = new Map(list.map((f) => [f.holdingId, read.since]))
    // The same ledger always gives the same ids, so doing this twice can never add anything twice.
    const moves = yield* settleSteps(work, facts.stated, {
      createId: () => `${REPAIR}-${account.id}-${++n}`, now: Date.now(), fresh: list, since, only: new Set(since.keys()), edited: facts.edited, deleted: facts.deleted, batchId,
    })
    if (byHand) return work
    if (!only && balance && !facts.waiting.has(account.id) && countsChanged(data, work.ledger(), balance, moves) && pricedOn(work.ledger(), account.id, read.date)) {
      const error = startingCashError(work.ledger(), balance)
      if (error) work.put('accounts', { ...account, openingBalance: account.openingBalance + error })
    }
    const next = work.get('accounts', account.id)!
    const day = addDays(read.since, -1)
    if (next.openingBalance && next.openingDate > day) work.put('accounts', { ...next, openingDate: day })
    return work
  }
  const changes = (w: Work) => w.undo(() => false).length > 0
  const full = yield* attempt()
  if (!changes(full)) return undefined
  const changed = changedCounts(data, full.ledger(), says, today)
  if (keepsToday(data, full.ledger(), says, today)) {
    const cash = full.get('accounts', account.id)!.openingBalance !== account.openingBalance
    return { work: full, text: `${account.name}: shares held before the first activity are now counted from before it. ${changed.size
      ? `Share counts that were wrong now match what the institution states${cash ? ', and the starting cash was worked out again so that the total does too' : ''}.` : 'Share counts and today’s total are the same as before.'}` }
  }
  const why = byHand ? 'you entered or changed its starting balance' : facts.waiting.has(account.id) ? 'some of its rows wait for your review'
    : !balance ? 'there is no single balance from the institution to compare it with' : !pricedOn(data, account.id, read.date) ? 'some of its holdings have no price for that day' : 'its records do not add up to what the institution states'
  yield
  const days = yield* attempt(new Set(data.holdings.filter((h) => h.accountId === account.id && !changed.has(securityOf(h))).map((h) => h.id)))
  if (changes(days) && keepsToday(data, days.ledger(), { ...says, counts: [], balance: undefined }, today))
    return { work: days, text: `${account.name}: shares held before the first activity are now counted from before it, where that changes only days. Other share counts were left as they were, because ${why}. Compare them with what the institution shows.` }
  return { work: new Work(data), text: `${account.name} was left as it was, because ${why}. Some of its share counts or dates may be wrong. Compare them with what the institution shows.` }
}

/**
 * Puts right what earlier versions saved: shares without a known history were dated on the day of the synchronisation.
 * Works only from what is stored. `connectionIds` are connections whose updates always had everything the source could give, so
 * their earliest activity shows how far back it goes. The next full update goes further where it can. Runs once for each
 * connection, appears in the import history, and can be undone there. An account whose total or share counts of today
 * would become wrong is left as it is, and the entry in the history says so.
 */
export const repairHistory = (connectionIds: string[], o: RunOptions = {}): Promise<{ batchId?: string }> =>
  inTurn(async () => {
    const today = o.today ?? todayISO()
    const { data, read } = await onCurrentData(async (d) => {
      const reads: { connectionId: string; from: FullRead }[] = []
      const holdings = (accountId: string) => d.holdings.filter((h) => h.accountId === accountId).map((h) => h.id)
      const done = new Set(d.importBatches.flatMap((b) => (b.format === REPAIR ? [b.connectionId] : [])))
      const stated: StatedCount[] = []
      for (const connectionId of connectionIds.filter((id) => !done.has(id))) {
        const batches = new Set(d.importBatches.filter((b) => b.connectionId === connectionId && b.kind === 'sync' && b.status !== 'rolled-back').map((b) => b.id))
        const since = d.activities.reduce((m, a) => (a.batchId && batches.has(a.batchId) && !isPosition(a.id) && a.date < m ? a.date : m), '9999')
        if (since === '9999') continue
        for (const s of d.sourceAccounts) {
          // Two connections of one account would each explain it in their own way.
          if (s.connectionId !== connectionId || !s.accountId || reads.some((r) => r.from.accountId === s.accountId)) continue
          const all = await loadStated(holdings(s.accountId))
          const mine = all.filter((f) => batches.has(f.batchId ?? ''))
          // An update that already knew where the history begins has done this.
          if (!mine.length || mine.some((f) => f.since)) continue
          const [first, date] = [mine[0].date, mine.at(-1)!.date]
          const facts = [...new Map(mine.filter((f) => f.date === date).map((f) => [f.holdingId, f])).values()]
          // What the first list did not show arrived later.
          const early = new Set(mine.filter((f) => f.date === first).map((f) => f.holdingId))
          const seen = new Set(mine.map((f) => f.holdingId))
          reads.push({ connectionId, from: { accountId: s.accountId, since, date, facts: withClosed(d, { accountId: s.accountId, since, date, facts }).filter((f) => early.has(f.holdingId) || !seen.has(f.holdingId)) } })
          for (const f of all) stated.push(f)
        }
      }
      if (!reads.length) return { reads, facts: undefined }
      const waiting = new Set((await heldRecords()).map((r) => d.sourceAccounts.find((s) => s.id === r.sourceAccountId)?.accountId))
      return { reads, facts: { waiting, stated, ...(await byUser(new Set(reads.map((r) => r.from.accountId)), d)) } }
    })
    let last: string | undefined
    const changes: Change[] = []
    for (const connectionId of new Set(read.reads.map((r) => r.connectionId))) {
      const batchId = `${REPAIR}-${connectionId}`
      const mine = read.reads.filter((r) => r.connectionId === connectionId).map((r) => r.from)
      const undo: UndoEntry[] = []
      const texts: string[] = []
      for (const r of mine) {
        const result = await runResponsive((function* () {
          const steps = repairAccount(data, r, read.facts!, batchId, today)
          let step = steps.next()
          while (!step.done) { yield { step: 'saving' as const, done: 0, total: mine.length }; step = steps.next() }
          return step.value
        })(), o)
        if (!result) continue
        changes.push(...result.work.changes())
        undo.push(...result.work.undo(() => false))
        texts.push(result.text)
      }
      if (!texts.length) continue
      last = batchId
      const at = Date.now()
      const counts = { processed: 0, created: 0, updated: 0, duplicates: 0, review: 0, rejected: 0, removed: 0 }
      const detail: ImportAudit = { undo, repeats: true, report: { counts, matched: 0, declined: 0, conflicts: [] } }
      changes.push(
        put('importBatches', { id: batchId, createdAt: at, connectionId, kind: 'sync', format: REPAIR, accountIds: mine.map((r) => r.accountId), counts, status: 'applied', warnings: ['Ledgerly checked this history by itself. Nothing was fetched.', ...texts] }),
        put('auditLog', { id: `${batchId}-applied`, at, action: 'import.applied', batchId, detail }),
      )
    }
    if (changes.length) {
      if (!isCurrent(data)) throw new ChangedElsewhere()
      await save(data, changes)
    }
    return last ? { batchId: last } : {}
  })

/* Rows kept for review */

export interface HeldRow { id: string; batchId: string; kind: Held['held']; item: unknown; sourceAccountId?: string; targetId?: string; message?: string }
const heldRecords = async (): Promise<SourceRecord[]> => {
  const batches = useLedger.getState().importBatches.filter((b) => b.counts.review).map((b) => b.id)
  return batches.length ? coldTable('sourceRecords').where('batchId').anyOf(batches).filter((r) => r.outcome === 'review').toArray() : []
}
const heldRow = (r: SourceRecord): HeldRow => ({
  id: r.id, batchId: r.batchId, kind: (r.applied as Held).held, item: (r.applied as Held).item,
  ...(r.sourceAccountId ? { sourceAccountId: r.sourceAccountId } : {}), ...(r.targetId ? { targetId: r.targetId } : {}), ...(r.message ? { message: r.message } : {}),
})
export const heldRows = async (): Promise<HeldRow[]> => (await heldRecords()).map(heldRow)

/** Turns rows waiting for review back into a batch, one per connection, to go through the same plan and decisions as any import. */
export const planReview = async (ids: string[], o: RunOptions = {}): Promise<ImportPlan[]> => {
  const records = (await coldTable('sourceRecords').bulkGet(ids)).filter((r): r is SourceRecord => r?.outcome === 'review')
  const data = snapshot()
  const batches = new Map(data.importBatches.map((b) => [b.id, b]))
  const groups = new Map<string, { source: ImportSource; batch: SourceBatch }>()
  for (const r of records) {
    const from = batches.get(r.batchId)
    const connectionId = from?.connectionId ?? MANUAL
    const kind = from?.kind ?? 'file'
    let group = groups.get(connectionId + kind)
    if (!group) groups.set(connectionId + kind, (group = { source: { connectionId, kind, ...(from?.fileName ? { fileName: from.fileName } : {}), ...(from?.format ? { format: from.format } : {}), resolves: {} }, batch: emptyBatch() }))
    const { batch, source } = group
    const s = data.sourceAccounts.find((x) => x.id === r.sourceAccountId)
    if (s && !batch.accounts.some((a) => a.externalId === s.externalId)) batch.accounts.push({
      externalId: s.externalId, name: s.name, ...(s.mask ? { mask: s.mask } : {}), ...(s.kind ? { kind: s.kind } : {}), ...(s.currency ? { currency: s.currency } : {}),
    })
    const { held, item } = r.applied as Held
    if (held === 'removal' && s) (batch.removedAccounts ??= [])[batch.removed.length] = s.externalId
    if (held === 'removal') { source.resolves![`removal:${batch.removed.length}`] = r.id; batch.removed.push(item as string); continue }
    const list = { transaction: batch.transactions, activity: batch.activities, holding: batch.holdings, balance: batch.balances, retirement: batch.retirement }[held] as unknown[]
    source.resolves![`${held}:${list.length}`] = r.id
    list.push({ ...(item as object), original: r.original, ...(s ? { account: s.externalId } : {}) })
  }
  const plans: ImportPlan[] = []
  for (const { batch, source } of groups.values()) plans.push(await planImport(batch, source, {}, o))
  return plans
}

/* History and rollback */

export const batchRecords = (batchId: string): Promise<SourceRecord[]> => coldTable('sourceRecords').where('batchId').equals(batchId).toArray()
/** Where a row came from: every source that has it, with the original values. */
export const recordsOf = async (targetId: string): Promise<SourceRecord[]> => (await coldTable('sourceRecords').where('targetId').equals(targetId).toArray()).filter((r) => !isUndone(r))
export const auditTrail = (batchId?: string): Promise<AuditEntry[]> =>
  batchId ? coldTable('auditLog').where('batchId').equals(batchId).sortBy('at') : coldTable('auditLog').orderBy('at').toArray()

const recordsForTargets = async (ids: string[], data: LedgerData): Promise<SourceRecord[]> => {
  const table = coldTable('sourceRecords')
  if (ids.length <= 2000) return recordsBy('targetId', ids)
  const wanted = new Set(ids)
  const found: SourceRecord[] = []
  for (const s of data.sourceAccounts) for (const r of await table.where('fingerprint').between(s.id + '|', s.id + '|' + HIGH).toArray()) if (r.targetId && wanted.has(r.targetId)) found.push(r)
  return found
}
const readRollback = async (batchId: string, data: LedgerData) => {
  const records = await batchRecords(batchId)
  const applied = (await auditTrail(batchId)).filter((e) => e.action === 'import.applied' || e.action === 'import.inherited')
  const undo = applied.flatMap((e) => (e.detail as ImportAudit).undo)
  const merges = await coldTable('auditLog').where('id').startsWith(MERGE).sortBy('at')
  const merged: Record<string, string> = {}
  for (const m of merges) for (const [from, to] of Object.entries((m.detail as { ids: Record<string, string> }).ids)) {
    for (const k of Object.keys(merged)) if (merged[k] === from) merged[k] = to
    merged[from] = to
  }
  /** Entries that stand for one typed by hand since a merge. */
  const absorbed = new Set<string>()
  for (const m of merges) for (const row of (m.detail as { removed?: { id: string; batchId?: string }[] }).removed ?? []) if (!row.batchId && merged[row.id]) absorbed.add(merged[row.id])
  // Shares taken from a statement have no record of their own.
  const targets = [...new Set([...records.flatMap((r) => (r.targetId ? [r.targetId] : [])), ...undo.filter((u) => u.table === 'activities' && !u.before).map((u) => u.id)])]
  const others = new Map((await recordsForTargets(targets, data)).filter((r) => r.batchId !== batchId).map((r) => [r.id, r]))
  for (const r of await coldTable('sourceRecords').bulkGet(undo.filter((u) => u.table === 'sourceRecords').map((u) => u.id))) if (r) others.set(r.id, r)
  /** The same rows in other imports, for those that wait for review here. */
  const waiting: SourceRecord[] = []
  const held = records.filter((r) => r.outcome === 'review')
  for (const r of await recordsBy('fingerprint', [...new Set(held.map((h) => h.fingerprint))])) if (r.batchId !== batchId && waitsFor(r)) waiting.push(r)
  /** Later imports by an earlier version, which counted the rows that were already here but not which ones. */
  const unsure: ImportBatch[] = []
  const batch = data.importBatches.find((b) => b.id === batchId)
  for (const b of data.importBatches) {
    if (!batch || b.id === batchId || b.status === 'rolled-back' || b.createdAt < batch.createdAt || !b.counts.duplicates || !b.accountIds.some((a) => batch.accountIds.includes(a))) continue
    const noted = async (id: string) => (await auditTrail(id)).some((e) => e.action === 'import.applied' && (e.detail as ImportAudit).repeats)
    if (await noted(b.id)) continue
    if ((await batchRecords(b.id)).filter((r) => r.outcome === 'duplicate' || r.outcome === 'matched').length >= b.counts.duplicates) continue
    const again = data.importBatches.filter((x) => x.fileHash && x.fileHash === b.fileHash && x.createdAt > b.createdAt && x.status !== 'rolled-back')
    if (!(await Promise.all(again.map((x) => noted(x.id)))).some(Boolean)) unsure.push(b)
  }
  const busySources = new Set<string>()
  for (const id of new Set([...records.flatMap((r) => (r.sourceAccountId ? [r.sourceAccountId] : [])), ...undo.flatMap((u) => (u.table === 'sourceAccounts' ? [u.id] : []))])) {
    if (await coldTable('sourceRecords').where('fingerprint').between(id + '|', id + '|' + HIGH).filter((r) => r.batchId !== batchId && !isUndone(r)).first()) busySources.add(id)
  }
  const touched = [...records.map((r) => (r.applied as { row?: { holdingId?: string } } | undefined)?.row), ...undo.flatMap((u) => (u.table === 'activities' ? [u.before, u.after] as ({ holdingId?: string } | null)[] : [])), ...data.activities.filter((a) => a.batchId === batchId)]
  const stated = (await loadStated(touched.flatMap((x) => (x?.holdingId ? [merged[x.holdingId] ?? x.holdingId] : [])))).filter((f) => f.batchId !== batchId)
  return { records, undo, merged, absorbed, stated, waiting, unsure, others: [...others.values()], busySources }
}
const rollback = async (batchId: string, decisions: Record<string, RollbackDecision>, today: ISODate) => {
  const { data, read } = await onCurrentData((d) => readRollback(batchId, d))
  const batch = data.importBatches.find((b) => b.id === batchId)
  if (!batch) throw new PipelineError('not-found', 'This import is no longer in the history.')
  if (batch.status === 'rolled-back') throw new PipelineError('not-allowed', 'This import was already undone.')
  return { data, plan: planRollback({ batch, data, today, now: Date.now(), createId: newId, decisions, ...read }) }
}
/** Shows what undoing an import would remove, restore and leave. Rows with reasons stay unless decided otherwise. */
export const previewRollback = async (batchId: string, decisions: Record<string, RollbackDecision> = {}, today = todayISO()): Promise<RollbackPlan> =>
  (await rollback(batchId, decisions, today)).plan
export const applyRollback = (batchId: string, decisions: Record<string, RollbackDecision> = {}, today = todayISO()): Promise<RollbackPlan> =>
  inTurn(async () => {
    const { data, plan } = await rollback(batchId, decisions, today)
    await save(data, plan.changes)
    return plan
  })

/* Accounts and sources */

/** Links the accounts of a new connection before its first synchronisation. Saves the connection as well. */
export const connectAccounts = (connection: Connection, infos: SourceAccountInfo[], choices: Record<string, AccountChoice>, institution?: Pick<Institution, 'name' | 'kind'>, today = todayISO()): Promise<void> =>
  inTurn(async () => {
    settled()
    const data = snapshot()
    const now = Date.now()
    const source: ImportSource = { connectionId: connection.id, kind: 'sync', ...(institution ? { institution } : {}) }
    const { accounts } = resolveAccounts({ ...emptyBatch(), accounts: infos }, source, data, choices, today, newId)
    const open = accounts.filter((a) => a.state === 'suggested' || a.state === 'undecided')
    if (open.length) throw new PipelineError('not-allowed', `Choose what to do with ${open.map((a) => a.info.name).join(', ')}.`)
    const found = institution && data.institutions.find((i) => i.name.toLowerCase() === institution.name.toLowerCase())
    const bank = found ?? (institution && { id: newId(), ...institution })
    await save(data, [
      ...(bank && !found ? [put('institutions', bank)] : []), put('connections', { ...connection, ...(bank ? { institutionId: bank.id } : {}) }),
      ...accounts.flatMap((a) => [...(a.account ? [put('accounts', { ...a.account, ...(bank ? { institutionId: bank.id } : {}) })] : []), ...(a.source ? [put('sourceAccounts', { ...a.source, lastSeenAt: now })] : [])]),
      put('auditLog', { id: newId(), at: now, action: 'connection.added', detail: { connectionId: connection.id, accounts: accounts.map((a) => ({ externalId: a.key, accountId: a.accountId })) } }),
    ])
  })

/** Sends future rows of a source to another account, or to none. Rows already imported stay where they are; merge the accounts to move them. */
export const linkSource = (sourceAccountId: string, accountId: string | null): Promise<void> =>
  inTurn(async () => {
    const data = snapshot()
    const { sourceAccounts, accounts } = data
    const s = sourceAccounts.find((x) => x.id === sourceAccountId)
    const account = accounts.find((a) => a.id === accountId)
    if (!s || (accountId && !account)) throw new PipelineError('not-found', 'This account no longer exists.')
    if (account?.kind === 'asset') throw new PipelineError('not-allowed', 'Assets that are valued by hand cannot be fed by a source.')
    const twin = accountId && s.connectionId !== MANUAL && sourceAccounts.find((x) => x.id !== s.id && x.connectionId === s.connectionId && x.accountId === accountId)
    if (twin) throw new PipelineError('not-allowed', `${twin.name} from the same connection already feeds this account.`)
    const { accountId: before, ...rest } = s
    await save(data, [put('sourceAccounts', accountId ? { ...rest, accountId } : rest), put('auditLog', { id: newId(), at: Date.now(), action: 'source.linked', detail: { sourceAccountId, from: before, to: accountId } })])
  })

/** Decides which source is shown when balances disagree: 'manual' or a connection that feeds the account. */
export const setPrimarySource = (accountId: string, connectionId: string): Promise<void> =>
  inTurn(async () => {
    const data = snapshot()
    const { accounts, sourceAccounts } = data
    const account = accounts.find((a) => a.id === accountId)
    if (!account) throw new PipelineError('not-found', 'This account no longer exists.')
    if (connectionId !== MANUAL && !sourceAccounts.some((s) => s.accountId === accountId && s.connectionId === connectionId)) throw new PipelineError('not-allowed', 'This connection does not feed the account.')
    await save(data, [put('accounts', { ...account, primarySource: connectionId }), put('auditLog', { id: newId(), at: Date.now(), action: 'source.primary', detail: { accountId, from: account.primarySource, to: connectionId } })])
  })

const merge = async (from: string, into: string, options: MergeOptions, today: ISODate): Promise<{ data: LedgerData; plan: MergePlan }> => {
  const { data, read: records } = await onCurrentData((d) => recordsForTargets(
    [...d.transactions, ...d.activities].filter((t) => t.accountId === from || t.accountId === into || ('toAccountId' in t && (t.toAccountId === from || t.toAccountId === into))).map((t) => t.id)
      .concat(d.trades.map((t) => t.id), d.holdings.filter((h) => h.accountId === from || h.accountId === into).map((h) => h.id)), d))
  return { data, plan: planMerge({ data, records, from, into, today, now: Date.now(), createId: newId, options }) }
}
/** Shows shared entries, transfers between the two and both balances. */
export const previewMerge = async (from: string, into: string, options: MergeOptions = {}, today = todayISO()) => (await merge(from, into, options, today)).plan
export const applyMerge = (from: string, into: string, options: MergeOptions = {}, today = todayISO()): Promise<MergePlan> =>
  inTurn(async () => {
    const { data, plan } = await merge(from, into, options, today)
    if (plan.blockers.length) throw new PipelineError('not-allowed', plan.blockers[0])
    if (plan.needsBalance) throw new PipelineError('not-allowed', 'Choose which balance is right.')
    if (plan.undecided) throw new PipelineError('not-allowed', 'Choose which values stay where two entries differ.')
    await save(data, plan.changes)
    return plan
  })

/** Joins two entries that are already in the ledger into one transfer. */
export const makeTransfer = (firstId: string, secondId: string, today = todayISO()): Promise<void> =>
  inTurn(async () => {
    const { data, read: records } = await onCurrentData((d) => recordsForTargets([firstId, secondId], d))
    let changes: Change[]
    try { changes = joinTransfer(data, records, firstId, secondId, Date.now(), newId) } catch (e) { throw new PipelineError('not-allowed', (e as Error).message) }
    const moved = [firstId, secondId].map((id) => {
      const after = changes.find((c) => c.table === 'transactions' && c.id === id)?.row as LedgerData['transactions'][number] | null
      return { before: data.transactions.find((t) => t.id === id)!, ...(after ? { after } : {}) }
    })
    const plans = planOpenings(data, moved, today)
    await save(data, [...changes, ...openingChanges(data, moved, plans, Object.fromEntries(plans.map((p) => [p.account.id, 'included' as const])))])
  })

/** Changes the category of rows and, when asked, remembers it for the same payees. This is an ordinary edit, so it can be undone. */
export const correctCategory = async (ids: string[], categoryId: string, remember = true): Promise<void> => {
  const { transactions, rules, categories, commit } = useLedger.getState()
  const category = categories.find((c) => c.id === categoryId)
  if (!category) throw new PipelineError('not-found', 'This category no longer exists.')
  const wanted = new Set(ids)
  const changes: Change[] = []
  const learned = [...rules]
  for (const t of transactions) {
    if (!wanted.has(t.id) || t.type === 'transfer' || t.splits?.length) continue
    changes.push(put('transactions', { ...t, categoryId, type: category.kind, amount: t.type === category.kind ? t.amount : -t.amount || 0 }))
    if (!remember) continue
    const rule = learnedRule(t, categoryId, learned, newId)
    const at = learned.findIndex((r) => r.id === rule.id)
    if (at < 0) learned.push(rule)
    else learned[at] = rule
  }
  for (const r of learned) if (!rules.includes(r)) changes.push(put('rules', r))
  await commit('Change category', changes)
}

/* Reconciliation */

/** Every stated balance of an account compared with the ledger, with likely causes for differences. */
export const reconciliationOf = async (accountId: string) => {
  const data = snapshot()
  const mine = new Set(data.sourceAccounts.filter((s) => s.accountId === accountId).map((s) => s.id))
  const held = (await heldRecords()).flatMap((r): HeldAmount[] => {
    const { held: kind, item } = r.applied as Held
    const row = item as { date: ISODate; amount?: number }
    return kind === 'transaction' && mine.has(r.sourceAccountId ?? '') && row.amount ? [{ accountId, date: row.date, amount: row.amount }] : []
  })
  return reconcileAccount(data, accountId, held, await holdingFacts(accountId))
}
/** Share counts that sources stated for an account, for `quantityChecks`. */
export const holdingFacts = async (accountId: string): Promise<HoldingFact[]> => {
  const ids = snapshot().holdings.filter((h) => h.accountId === accountId).map((h) => h.id)
  return (await recordsBy('targetId', ids)).filter((r) => r.kind === 'holding' && !isUndone(r))
    .map((r) => r.applied as HoldingFact).filter((f) => f?.quantity !== undefined)
}
