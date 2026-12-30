import { addDays, todayISO } from '@/core/dates'
import { coldTable, useLedger } from '@/core/store'
import type { Account, Activity, AuditEntry, ImportBatch, LedgerData, SourceRecord } from '@/core/types'
import type { SourceBatch } from '@/integrations/core'
import { same } from './equal'
import { isPosition, statedCounts } from './positions'
import { findHolding } from './securities'
import { bodyOf, isInvalid, sourceRange } from './fingerprint'
import { entryOf, waitsFor } from './applied'
import type { AppliedEntry, ImportAudit, ImportSource, UndoEntry } from './types'

/** A pending charge can take weeks to post, and an entry can move by a few days, so more than the exact period is read. */
const MARGIN = 45
/** Records of one source, optionally of one period: their fingerprints begin with the source and the date. */
export const ofSource = (sourceAccountId: string, from = '', to = '') => coldTable('sourceRecords').where('fingerprint').between(...sourceRange(sourceAccountId, from, to))

/** Rolled-back rows lose their target. A row the source removed keeps it. */
export const isUndone = (r: SourceRecord) => r.outcome === 'removed' && r.targetId === undefined

export { waitsFor }

export const push = <V>(map: Map<string, V[]>, key: string, value: V) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}
const idKey = (sourceAccountId: string | undefined, externalId: string | undefined) => `${sourceAccountId}|${externalId}`

/** Rows under review are each their own question: neither the ones being decided nor the others count as known. */
export const undecided = (records: SourceRecord[], source: ImportSource): ReadonlySet<string> =>
  new Set(source.resolves ? records.filter((r) => r.outcome === 'review').map((r) => r.id) : [])

/** Quick lookups over what was imported before, oldest first. */
export class KnownRows {
  readonly byId = new Map<string, SourceRecord[]>()
  readonly byBody = new Map<string, SourceRecord[]>()
  readonly byTarget = new Map<string, SourceRecord[]>()

  constructor(records: SourceRecord[], batches: ImportBatch[], ignore: ReadonlySet<string> = new Set()) {
    const at = new Map(batches.map((b, i) => [b.id, b.createdAt + i / 1e6]))
    const live = records.filter((r) => !isUndone(r) && !waitsFor(r) && !ignore.has(r.id) && !isInvalid(r.fingerprint))
    live.sort((a, b) => (at.get(a.batchId) ?? 0) - (at.get(b.batchId) ?? 0))
    const gone = new Map<string, number>()
    live.forEach((r, i) => { if (r.outcome === 'removed') gone.set(idKey(r.sourceAccountId, r.externalId), i) })
    live.forEach((r, i) => {
      if (r.targetId) push(this.byTarget, r.targetId, r)
      const id = idKey(r.sourceAccountId, r.externalId)
      // The source withdrew this row, so the same id arriving again is a new row.
      if (r.externalId !== undefined && (gone.get(id) ?? -1) >= i) return
      if (r.externalId !== undefined) push(this.byId, id, r)
      push(this.byBody, bodyOf(r.fingerprint), r)
    })
  }

  /** What the pipeline last wrote to an entry, optionally by one source. Undefined when that was not about an entry. */
  entry(targetId: string, sourceAccountId?: string): AppliedEntry | undefined {
    const rows = this.byTarget.get(targetId) ?? []
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].applied !== undefined && rows[i].outcome !== 'review' && (!sourceAccountId || rows[i].sourceAccountId === sourceAccountId)) return entryOf(rows[i])
    }
    return undefined
  }
}

/** A holding can have a count for every day of several years. */
const HOLDINGS = 10
export const breathe = () => new Promise<void>((resolve) => setTimeout(resolve))

/** Many single lookups at once. Much faster than one cursor that visits every key. */
export const recordsBy = async (index: 'targetId' | 'fingerprint' | '[sourceAccountId+externalId]', keys: (string | [string, string])[], atOnce = 500): Promise<SourceRecord[]> => {
  const table = coldTable('sourceRecords')
  const out: SourceRecord[] = []
  for (let i = 0; i < keys.length; i += atOnce) {
    for (const rows of await Promise.all(keys.slice(i, i + atOnce).map((k) => table.where(index).equals(k).toArray()))) for (const r of rows) out.push(r)
    if (atOnce < 500) await breathe()
  }
  return out
}

/** Reads only the rows of the same sources and period, so a long history does not slow a small import. */
export const loadKnown = async (batch: SourceBatch, source: ImportSource, data: LedgerData): Promise<SourceRecord[]> => {
  const table = coldTable('sourceRecords')
  const dated = [...batch.transactions, ...batch.activities, ...batch.balances, ...batch.holdings].map((i) => i.date)
  const dates = [...dated, ...batch.retirement.map((r) => r.asOf)].filter((d) => /^\d{4}-\d\d-\d\d$/.test(d))
  const found = new Map<string, SourceRecord>()
  const keep = (rows: SourceRecord[]) => { for (const r of rows) found.set(r.id, r) }
  const range = (id: string, from: string, to: string) => ofSource(id, from, to).toArray()
  /** The same in pieces of two months, so that reading years of daily updates does not hold up the page. */
  const pieces = async (id: string, from: string, to: string, fits: (r: SourceRecord) => boolean = () => true) => {
    for (let day = from; day <= to; day = addDays(day, 60)) {
      const end = addDays(day, 59)
      keep((await range(id, day, end < to ? end : to)).filter(fits))
      await breathe()
    }
  }
  if (dates.length) {
    const from = addDays(dates.reduce((m, d) => (d < m ? d : m)), -MARGIN)
    const to = addDays(dates.reduce((m, d) => (d > m ? d : m)), MARGIN)
    for (const s of data.sourceAccounts) await pieces(s.id, from, to)
  }
  const mine = data.sourceAccounts.filter((s) => s.connectionId === source.connectionId)
  // All activity since a day is read against every list of holdings since that day.
  const since = (batch.activityFrom ?? []).map((a) => a.date).sort()[0]
  if (since) for (const s of mine) await pieces(s.id, since, addDays(todayISO(), 60), (r) => r.kind === 'holding')
  // Changed and removed rows can be older than the period.
  const ids = new Set([...batch.removed, ...batch.transactions.flatMap((t) => [t.externalId, t.replaces]), ...batch.activities.map((a) => a.externalId)])
  ids.delete(undefined)
  for (const s of mine) {
    if (ids.size <= 5000) keep(await recordsBy('[sourceAccountId+externalId]', [...ids].map((id) => [s.id, id!])))
    else keep((await range(s.id, '', '')).filter((r) => ids.has(r.externalId)))
  }
  // Every record of a target is needed to know whether the user changed it since.
  const targets = [...new Set([...found.values()].flatMap((r) => (r.targetId ? [r.targetId] : [])))]
  const held = new Set(data.holdings.map((h) => h.id))
  if (targets.length <= 2000) {
    keep(await recordsBy('targetId', targets.filter((id) => !held.has(id))))
    keep(await recordsBy('targetId', targets.filter((id) => held.has(id)), HOLDINGS))
  }
  // Counts stated earlier must keep holding when activity of the same securities arrives, changes or goes away.
  const byActivity = new Map<string, string | undefined>()
  if (targets.length) for (const a of data.activities) {
    if (!byActivity.has(a.id)) byActivity.set(a.id, a.holdingId)
  }
  const holdings = new Set(targets.flatMap((id) => byActivity.get(id) ?? []))
  const securities = new Map([...batch.activities, ...(since ? batch.holdings : [])].flatMap((a) => (a.security ? [[JSON.stringify([a.security.symbol, a.security.cusip, a.security.isin, a.security.name]), a.security] as const] : [])))
  const holdingAccounts = new Set(securities.size ? data.holdings.map((h) => h.accountId) : [])
  for (const s of securities.values()) for (const id of holdingAccounts) {
    const h = findHolding(s, id, data.holdings, data.securities)
    if (h) holdings.add(h.id)
  }
  if (holdings.size) keep(await recordsBy('targetId', [...holdings], HOLDINGS))
  const resolves = Object.values(source.resolves ?? {})
  if (resolves.length) keep((await table.bulkGet(resolves)).filter((r): r is SourceRecord => !!r))
  return [...found.values()]
}

/** Share counts the import history has for these holdings, for `settlePositions`. */
export const loadStated = async (holdingIds: string[]) => statedCounts(await recordsBy('targetId', [...new Set(holdingIds)], HOLDINGS))

/** What the user did to rows that imports made. Nothing that is learnt later about the history may take it back. */
export interface ByUser {
  /** Starting balances and stated shares that are not as an import or an undo left them. */
  edited: ReadonlySet<string>
  /** Holdings whose stated shares were deleted. */
  deleted: ReadonlySet<string>
}
export const byUser = async (accountIds: ReadonlySet<string>, data: LedgerData): Promise<ByUser> => {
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
  const batches = data.importBatches.filter((b) => b.accountIds.some((id) => accountIds.has(id))).sort((x, y) => x.createdAt - y.createdAt)
  const trail = new Map<string, AuditEntry[]>()
  for (const e of await coldTable('auditLog').where('batchId').anyOf(batches.map((b) => b.id)).sortBy('at')) push(trail, e.batchId!, e)
  for (const b of batches) {
    for (const e of trail.get(b.id) ?? []) {
      // Imports by earlier versions kept the shares they stated in `positions`.
      const detail = e.detail as Partial<ImportAudit> & { positions?: Activity[] }
      if (e.action !== 'import.rolled-back' && undone.has(b.id)) continue
      detail.undo?.forEach(check)
      detail.positions?.forEach((after) => check({ table: 'activities', id: after.id, after }))
    }
  }
  return { edited, deleted: new Set([...missing.values()].flatMap((a) => (a?.holdingId && !undone.has(a.batchId ?? '') ? [a.holdingId] : []))) }
}

/** Rows that wait for review, in any import. */
export const heldRecords = async (): Promise<SourceRecord[]> => {
  const batches = useLedger.getState().importBatches.filter((b) => b.counts.review).map((b) => b.id)
  return batches.length ? coldTable('sourceRecords').where('batchId').anyOf(batches).filter((r) => r.outcome === 'review').toArray() : []
}

export const batchRecords = (batchId: string): Promise<SourceRecord[]> => coldTable('sourceRecords').where('batchId').equals(batchId).toArray()
export const auditTrail = (batchId?: string): Promise<AuditEntry[]> =>
  batchId ? coldTable('auditLog').where('batchId').equals(batchId).sortBy('at') : coldTable('auditLog').orderBy('at').toArray()
