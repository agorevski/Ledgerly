import { addDays } from '@/core/dates'
import { coldTable } from '@/core/store'
import type { ImportBatch, LedgerData, SourceRecord } from '@/core/types'
import { bodyOf, INVALID } from './text'
import type { ImportSource, IncomingBatch } from './types'

/** A pending charge can take weeks to post, and an entry can move by a few days, so more than the exact period is read. */
const MARGIN = 45
const HIGH = '\uffff'

/** Rolled-back rows lose their target. A row the source removed keeps it. */
export const isUndone = (r: SourceRecord) => r.outcome === 'removed' && r.targetId === undefined

export const push = <V>(map: Map<string, V[]>, key: string, value: V) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}
const idKey = (sourceAccountId: string | undefined, externalId: string | undefined) => `${sourceAccountId}|${externalId}`

/** Quick lookups over what was imported before, oldest first. */
export class KnownRows {
  readonly byId = new Map<string, SourceRecord[]>()
  readonly byBody = new Map<string, SourceRecord[]>()
  readonly byTarget = new Map<string, SourceRecord[]>()

  constructor(records: SourceRecord[], batches: ImportBatch[], ignore: ReadonlySet<string> = new Set()) {
    const at = new Map(batches.map((b, i) => [b.id, b.createdAt + i / 1e6]))
    const live = records.filter((r) => !isUndone(r) && !ignore.has(r.id) && !r.fingerprint.startsWith(INVALID))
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

/** Many single lookups at once. Much faster than one cursor that visits every key. */
export const recordsBy = async (index: 'targetId' | '[sourceAccountId+externalId]', keys: (string | [string, string])[]): Promise<SourceRecord[]> => {
  const table = coldTable('sourceRecords')
  const out: SourceRecord[] = []
  for (let i = 0; i < keys.length; i += 500) for (const rows of await Promise.all(keys.slice(i, i + 500).map((k) => table.where(index).equals(k).toArray()))) for (const r of rows) out.push(r)
  return out
}

/** Reads only the rows of the same sources and period, so a long history does not slow a small import. */
export const loadKnown = async (batch: IncomingBatch, source: ImportSource, data: LedgerData): Promise<SourceRecord[]> => {
  const table = coldTable('sourceRecords')
  const dated = [...batch.transactions, ...batch.activities, ...batch.balances, ...batch.holdings].map((i) => i.date)
  const dates = [...dated, ...batch.retirement.map((r) => r.asOf)].filter((d) => /^\d{4}-\d\d-\d\d$/.test(d))
  const found = new Map<string, SourceRecord>()
  const keep = (rows: SourceRecord[]) => { for (const r of rows) found.set(r.id, r) }
  const range = (id: string, from: string, to: string) => table.where('fingerprint').between(id + '|' + from, id + '|' + to + HIGH).toArray()
  if (dates.length) {
    const from = addDays(dates.reduce((m, d) => (d < m ? d : m)), -MARGIN)
    const to = addDays(dates.reduce((m, d) => (d > m ? d : m)), MARGIN)
    for (const s of data.sourceAccounts) keep(await range(s.id, from, to))
  }
  const mine = data.sourceAccounts.filter((s) => s.connectionId === source.connectionId)
  // Changed and removed rows can be older than the period.
  const ids = new Set([...batch.removed, ...batch.transactions.flatMap((t) => [t.externalId, t.replaces]), ...batch.activities.map((a) => a.externalId)])
  ids.delete(undefined)
  for (const s of mine) {
    if (ids.size <= 5000) keep(await recordsBy('[sourceAccountId+externalId]', [...ids].map((id) => [s.id, id!])))
    else keep((await range(s.id, '', '')).filter((r) => ids.has(r.externalId)))
  }
  // Every record of a target is needed to know whether the user changed it since.
  const targets = [...new Set([...found.values()].flatMap((r) => (r.targetId ? [r.targetId] : [])))]
  if (targets.length <= 2000) keep(await recordsBy('targetId', targets))
  const resolves = Object.values(source.resolves ?? {})
  if (resolves.length) keep((await table.bulkGet(resolves)).filter((r): r is SourceRecord => !!r))
  return [...found.values()]
}
