import { del, put, type Change } from '@/core/ledger'
import type { LedgerData, SourceRecord, TableName, Tables } from '@/core/types'
import { same } from './equal'
import type { UndoEntry } from './types'

type Hot = Exclude<TableName, 'settings' | 'auditLog' | 'sourceRecords'>
type Row = { id: string }

/** Collects changes to a ledger without touching it, and remembers what each changed row was before. */
export class Work {
  private readonly tables = new Map<Hot, Map<string, Row>>()
  private readonly before = new Map<Hot, Map<string, Row | null>>()
  private readonly cold = new Map<string, { before: SourceRecord | null; after: SourceRecord }>()
  constructor(readonly data: LedgerData) {}

  private rows(table: Hot) {
    let map = this.tables.get(table)
    if (!map) this.tables.set(table, (map = new Map((this.data[table] as Row[]).map((r) => [r.id, r]))))
    return map
  }
  private note(table: Hot, id: string) {
    let seen = this.before.get(table)
    if (!seen) this.before.set(table, (seen = new Map()))
    if (!seen.has(id)) seen.set(id, this.rows(table).get(id) ?? null)
  }
  get<K extends Hot>(table: K, id: string | undefined): Tables[K] | undefined {
    return id === undefined ? undefined : (this.rows(table).get(id) as unknown as Tables[K] | undefined)
  }
  all<K extends Hot>(table: K): Tables[K][] {
    return this.tables.has(table) ? ([...this.rows(table).values()] as unknown as Tables[K][]) : (this.data[table] as Tables[K][])
  }
  put<K extends Hot>(table: K, row: Tables[K]) {
    this.note(table, row.id)
    this.rows(table).set(row.id, row as Row)
    return row
  }
  remove(table: Hot, id: string) {
    this.note(table, id)
    this.rows(table).delete(id)
  }
  addRecord(after: SourceRecord) { this.cold.set(after.id, { before: null, after }) }
  changeRecord(before: SourceRecord, after: SourceRecord) { this.cold.set(before.id, { before: this.cold.get(before.id)?.before ?? before, after }) }
  record(id: string) { return this.cold.get(id)?.after }

  ledger(): LedgerData {
    const next = { ...this.data } as Record<string, unknown>
    for (const table of this.before.keys()) next[table] = this.all(table)
    return next as unknown as LedgerData
  }
  /** Changed rows of one table, leaving out those that ended up as they were. */
  *touched<K extends Hot>(table: K): Generator<{ id: string; before: Tables[K] | null; after: Tables[K] | null }> {
    for (const [id, before] of this.before.get(table) ?? []) {
      const after = this.rows(table).get(id) ?? null
      if (!same(before, after)) yield { id, before: before as unknown as Tables[K] | null, after: after as unknown as Tables[K] | null }
    }
  }
  changes(): Change[] {
    const out: Change[] = []
    for (const table of this.before.keys()) for (const t of this.touched(table)) out.push(t.after ? put(table, t.after as never) : del(table, t.id))
    for (const { after } of this.cold.values()) out.push(put('sourceRecords', after))
    return out
  }
  /** Everything needed to undo the changes. New transactions and activities are left to their source records. */
  undo(skip: (table: TableName, id: string) => boolean): UndoEntry[] {
    const out: UndoEntry[] = []
    for (const table of this.before.keys()) for (const t of this.touched(table)) if (!skip(table, t.id)) out.push({ table, ...t })
    for (const [id, { before, after }] of this.cold) if (before) out.push({ table: 'sourceRecords', id, before, after })
    return out
  }
}
