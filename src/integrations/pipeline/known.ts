import { addDays, todayISO } from '@/core/dates'
import { coldTable } from '@/core/store'
import type { ImportBatch, LedgerData, SourceRecord } from '@/core/types'
import type { SourceBatch } from '@/integrations/core'
import { statedCounts } from './positions'
import { findHolding } from './securities'
import { bodyOf, INVALID } from './text'
import type { ImportSource, Repeats } from './types'

/** A pending charge can take weeks to post, and an entry can move by a few days, so more than the exact period is read. */
const MARGIN = 45
const HIGH = '\uffff'

/** Rolled-back rows lose their target. A row the source removed keeps it. */
export const isUndone = (r: SourceRecord) => r.outcome === 'removed' && r.targetId === undefined

/** The record under review that this one only repeats. */
export const waitsFor = (r: SourceRecord) => (r.applied as Partial<Repeats> | undefined)?.waitsFor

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
    const live = records.filter((r) => !isUndone(r) && !waitsFor(r) && !ignore.has(r.id) && !r.fingerprint.startsWith(INVALID))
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

  /** What the pipeline last wrote to a row, optionally by one source. */
  applied<T>(targetId: string, sourceAccountId?: string): T | undefined {
    const rows = this.byTarget.get(targetId) ?? []
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].applied !== undefined && rows[i].outcome !== 'review' && (!sourceAccountId || rows[i].sourceAccountId === sourceAccountId)) return rows[i].applied as T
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
  const range = (id: string, from: string, to: string) => table.where('fingerprint').between(id + '|' + from, id + '|' + to + HIGH).toArray()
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
  const holdings = new Set(targets.flatMap((id) => data.activities.find((a) => a.id === id)?.holdingId ?? []))
  const securities = new Map([...batch.activities, ...(since ? batch.holdings : [])].flatMap((a) => (a.security ? [[JSON.stringify([a.security.symbol, a.security.cusip, a.security.isin, a.security.name]), a.security] as const] : [])))
  for (const s of securities.values()) for (const id of new Set(data.holdings.map((h) => h.accountId))) {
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
