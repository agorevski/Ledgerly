import { put, type Change } from '@/core/store'
import type { Activity, ImportBatch, ISODate, LedgerData, SourceRecord, TableName, Transaction } from '@/core/types'
import { knownBalanceId, openingChanges, planOpenings, type EntryChange } from '@/data/opening'
import { same } from './equal'
import { isUndone } from './known'
import type { AppliedTransaction, UndoEntry } from './types'
import { Work } from './work'

export type KeepReason = 'edited' | 'reconciled' | 'other-source' | 'in-use' | 'changed-since'
export type RollbackDecision = 'keep' | 'undo'
export interface RollbackItem {
  table: TableName
  id: string
  /** What the import did to the row. */
  did: 'created' | 'changed' | 'removed'
  label: string
  /** Empty when it can be undone without asking. */
  reasons: KeepReason[]
  /** Rows with reasons stay unless the user decides otherwise. */
  decision: RollbackDecision
}
export interface RollbackInput {
  batch: ImportBatch
  /** Every record of the batch. */
  records: SourceRecord[]
  /** Records of other imports that point to the same rows, and earlier records this batch changed. */
  others: SourceRecord[]
  undo: UndoEntry[]
  /** Ids replaced by later merges. */
  merged: Record<string, string>
  /** Source accounts that other imports also used. */
  busySources: ReadonlySet<string>
  data: LedgerData
  today: ISODate
  now: number
  decisions?: Record<string, RollbackDecision>
  createId: () => string
}
export interface RollbackPlan {
  batchId: string
  items: RollbackItem[]
  removed: number
  restored: number
  kept: number
  warnings: string[]
  changes: Change[]
}

type Row = { id: string } & Record<string, unknown>
type Hot = Parameters<Work['get']>[0]
const replaceIds = <T>(value: T, ids: Record<string, string>): T => {
  if (typeof value === 'string') return (ids[value] ?? value) as T
  if (Array.isArray(value)) return value.map((v) => replaceIds(v, ids)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceIds(v, ids)])) as T
  return value
}
const labelOf = (row: Row) => String(row.payee ?? row.name ?? row.description ?? row.symbol ?? row.kind ?? 'Entry')

/**
 * Works out how to undo an import. Only what the import itself did is undone, and only where nothing happened to it
 * since: rows that were edited, reconciled, or are also supported by another source stay until the user decides.
 */
export const planRollback = (input: RollbackInput): RollbackPlan => {
  const { batch, data, today, now, createId, decisions = {} } = input
  const remap = Object.keys(input.merged).length ? <T>(v: T) => replaceIds(v, input.merged) : <T>(v: T) => v
  const undo = remap(input.undo)
  const work = new Work(data)
  const items: RollbackItem[] = []
  const warnings: string[] = []
  const kept = new Set<string>()
  let removed = 0
  let restored = 0

  const others = new Map<string, number>()
  for (const r of input.others) if (r.batchId !== batch.id && r.targetId && !isUndone(r) && r.outcome !== 'review') others.set(r.targetId, (others.get(r.targetId) ?? 0) + 1)
  const retargeted = new Map(undo.flatMap((u) => (u.table === 'sourceRecords' && (u.before as SourceRecord).targetId !== (u.after as SourceRecord).targetId ? [[u.id, u] as const] : [])))
  // Records this batch pointed to its own rows are its doing, not support from elsewhere.
  for (const u of retargeted.values()) {
    const id = (u.after as SourceRecord).targetId
    if (id && others.has(id)) others.set(id, others.get(id)! - 1)
  }
  /** Decides about one row, and lists it. */
  const ask = (table: TableName, row: Row, did: RollbackItem['did'], reasons: KeepReason[]): boolean => {
    const decision = !reasons.length ? 'undo' as const : decisions[row.id] ?? 'keep'
    // Links and identifiers are details nobody has to look at.
    if (reasons.length || !(table === 'securities' || table === 'institutions')) items.push({ table, id: row.id, did, label: labelOf(row), reasons, decision })
    if (decision === 'keep') kept.add(row.id)
    return decision === 'undo'
  }

  /* Rows the import created */
  const sold = new Set(data.activities.flatMap((a) => (a.batchId === batch.id ? [] : (a.lots ?? []).map((l) => l.activityId))))
  const seen = new Set<string>()
  for (const r of remap(input.records)) {
    const written = (r.applied as AppliedTransaction | undefined)?.row
    if (r.outcome !== 'created' || (r.kind !== 'transaction' && r.kind !== 'activity') || !r.targetId || !written || seen.has(r.targetId)) continue
    seen.add(r.targetId)
    const table = 'payee' in written ? 'transactions' as const : 'activities' as const
    const row = work.get(table, r.targetId)
    if (!row) continue
    const reasons: KeepReason[] = []
    if ('status' in row && row.status === 'reconciled') reasons.push('reconciled')
    if (others.get(row.id)) reasons.push('other-source')
    if (!same(row, written)) reasons.push('edited')
    if (table === 'activities' && sold.has(row.id)) reasons.push('in-use')
    if (ask(table, row as unknown as Row, 'created', reasons)) { work.remove(table, row.id); removed++ }
  }

  /* Rows the import changed or removed */
  const containers: UndoEntry[] = []
  const openings = new Map<string, UndoEntry[]>()
  const isOpening = (u: UndoEntry) => u.table === 'balanceSnapshots' && u.id.startsWith(knownBalanceId(''))
  const blocked = new Set<string>()
  for (const u of retargeted.values()) if (kept.has((u.after as SourceRecord).targetId ?? '') || (work.get('transactions', (u.after as SourceRecord).targetId) && (u.before as SourceRecord).targetId)) blocked.add((u.before as SourceRecord).targetId ?? '')
  for (const u of undo) {
    if (u.table === 'sourceRecords' || u.table === 'connections') continue
    if (isOpening(u) || (u.table === 'accounts' && u.before)) {
      const id = u.table === 'accounts' ? u.id : u.id.slice(knownBalanceId('').length)
      openings.set(id, [...(openings.get(id) ?? []), u])
      continue
    }
    const table = u.table as Hot
    const row = work.get(table, u.id) as unknown as Row | undefined
    const [before, after] = [u.before as Row | null, u.after as Row | null]
    if (!before) {
      if (table === 'activities' || table === 'balanceSnapshots' || table === 'retirementDetails') {
        if (row && ask(table, row, 'created', same(row, after) ? [] : ['edited'])) { work.remove(table, u.id); removed++ }
      } else containers.push(u)
    } else if (!after) {
      if (row || blocked.has(u.id)) continue
      const known = (before.accountId === undefined || data.accounts.some((a) => a.id === before.accountId)) && (before.toAccountId === undefined || data.accounts.some((a) => a.id === before.toAccountId))
      if (!known) { warnings.push(`${labelOf(before)} could not be put back, because its account no longer exists.`); continue }
      const { categoryId, ...rest } = before
      const lost = categoryId !== undefined && !data.categories.some((c) => c.id === categoryId)
      work.put(table, (lost ? rest : before) as never)
      items.push({ table, id: u.id, did: 'removed', label: labelOf(before), reasons: [], decision: 'undo' })
      restored++
    } else if (table === 'sourceAccounts') {
      if (row && row.accountId === after.accountId) work.put('sourceAccounts', { ...row, accountId: before.accountId } as never)
    } else if (row) {
      const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== 'prices' && !same(before[k], after[k]))
      const changed = fields.filter((k) => !same(row[k], before[k]))
      const reasons: KeepReason[] = []
      if (changed.some((k) => !same(row[k], after[k]))) reasons.push('changed-since')
      if (row.status === 'reconciled' && changed.some((k) => k !== 'status')) reasons.push('reconciled')
      const next: Row = { ...row }
      for (const k of changed) {
        if (before[k] === undefined) delete next[k]
        else next[k] = before[k]
      }
      if (table === 'holdings') next.prices = withoutAdded(row, before, after)
      if (same(next, row)) continue
      if (ask(table, row, 'changed', reasons)) { work.put(table, next as never); restored++ }
    }
  }

  /* Starting balances */
  const touches = (e: Transaction | Activity | null | undefined, id: string) => !!e && (e.accountId === id || ('toAccountId' in e && e.toAccountId === id))
  const entryChanges: EntryChange[] = []
  for (const table of ['transactions', 'activities'] as const) for (const t of work.touched(table)) entryChanges.push({ ...(t.before ? { before: t.before } : {}), ...(t.after ? { after: t.after } : {}) })
  const keptRows = [...kept].map((id) => work.get('transactions', id) ?? work.get('activities', id))
  const exact = new Set<string>()
  for (const [id, list] of openings) {
    const account = work.get('accounts', id)
    if (!account || keptRows.some((r) => touches(r, id))) continue
    const agrees = list.every((u) => {
      if (u.table !== 'accounts') return same(work.get('balanceSnapshots', u.id) ?? null, u.after)
      const a = u.after as Row
      return account.openingBalance === a.openingBalance && account.openingDate === a.openingDate
    })
    if (!agrees) continue
    exact.add(id)
    for (const u of list) {
      if (u.table === 'accounts') work.put('accounts', { ...work.get('accounts', id)!, openingBalance: (u.before as Row).openingBalance as number, openingDate: (u.before as Row).openingDate as string })
      else if (u.before) work.put('balanceSnapshots', u.before as never)
      else work.remove('balanceSnapshots', u.id)
    }
  }
  const createdAccounts = new Set(containers.filter((u) => u.table === 'accounts').map((u) => u.id))
  const plans = planOpenings(data, entryChanges, today).filter((p) => !exact.has(p.account.id) && !(createdAccounts.has(p.account.id) && !keptRows.some((r) => touches(r, p.account.id))))
  for (const c of openingChanges(data, entryChanges, plans, Object.fromEntries(plans.map((p) => [p.account.id, 'included' as const])))) {
    if (c.table === 'accounts' && c.row) work.put('accounts', { ...work.get('accounts', c.id)!, openingBalance: c.row.openingBalance, openingDate: c.row.openingDate })
    else if (c.table === 'balanceSnapshots') c.row ? work.put('balanceSnapshots', c.row) : work.remove('balanceSnapshots', c.id)
  }

  /* Things created to hold the rows go last, and only when nothing uses them */
  const rank: Partial<Record<TableName, number>> = { holdings: 0, securities: 1, sourceAccounts: 2, accounts: 3, institutions: 4 }
  containers.sort((a, b) => (rank[a.table] ?? 9) - (rank[b.table] ?? 9))
  const dropped = new Set<string>()
  for (const u of containers) {
    const table = u.table as Hot
    const row = work.get(table, u.id) as unknown as Row | undefined
    if (!row) continue
    const after = u.after as Row
    let used = false
    let edited = false
    if (table === 'holdings') {
      used = work.all('activities').some((a) => a.holdingId === u.id) || work.all('trades').some((t) => t.holdingId === u.id) || work.all('retirementDetails').some((r) => r.employerStockId === u.id)
      edited = !same(row, after)
    } else if (table === 'sourceAccounts') {
      // The history still refers to it, but it no longer feeds an account.
      const { accountId: _a, ...rest } = row
      if (!input.busySources.has(u.id)) work.put('sourceAccounts', rest as never)
      continue
    } else if (table === 'securities') used = input.busySources.size > 0 && work.all('holdings').some((h) => h.symbol && h.symbol === row.symbol)
    else if (table === 'accounts') {
      const own = openings.get(u.id) ?? []
      const remembered = own.some((o) => same(work.get('balanceSnapshots', o.id) ?? null, o.after)) ? own.map((o) => o.id) : []
      used = [...work.all('transactions'), ...work.all('activities'), ...work.all('recurring')].some((t) => touches(t as Transaction, u.id)) || work.all('holdings').some((h) => h.accountId === u.id)
        || work.all('goals').some((g) => g.accountId === u.id) || work.all('retirementDetails').some((r) => r.accountId === u.id) || work.all('sourceAccounts').some((s) => s.accountId === u.id)
        || work.all('balanceSnapshots').some((s) => s.accountId === u.id && !remembered.includes(s.id))
      const { openingBalance: _b, openingDate: _d, ...rest } = row
      const { openingBalance: _x, openingDate: _y, ...was } = after
      edited = !same(rest, was) || (!openings.has(u.id) && !same(row, after))
      if (!used && (!edited || decisions[u.id] === 'undo')) for (const id of remembered) work.remove('balanceSnapshots', id)
    } else if (table === 'institutions') used = work.all('accounts').some((a) => a.institutionId === u.id) || work.all('connections').some((c) => c.institutionId === u.id)
    if (used) {
      if (table === 'accounts' || table === 'holdings') { items.push({ table, id: u.id, did: 'created', label: labelOf(row), reasons: ['in-use'], decision: 'keep' }); kept.add(u.id) }
      continue
    }
    if (ask(table, row, 'created', edited ? ['edited'] : [])) { work.remove(table, u.id); if (table === 'accounts') dropped.add(u.id); if (table === 'accounts' || table === 'holdings') removed++ }
  }

  /* The connection can fetch the same data again */
  for (const u of undo) {
    if (u.table !== 'connections') continue
    const c = work.get('connections', u.id)
    if (!c) continue
    const { checkpoint: _c, ...rest } = c
    const before = (u.before as { checkpoint?: string }).checkpoint
    if (c.checkpoint === (u.after as { checkpoint?: string }).checkpoint) work.put('connections', before === undefined ? rest : { ...rest, checkpoint: before })
    else warnings.push('This connection has synchronised again since, so these rows will not be fetched again by themselves.')
  }

  /* History */
  for (const r of input.records) {
    if (isUndone(r)) continue
    const target = r.targetId && (input.merged[r.targetId] ?? r.targetId)
    if (target && kept.has(target) && r.outcome !== 'duplicate') continue
    const { targetId: _t, applied: _a, ...rest } = r
    work.changeRecord(r, { ...rest, outcome: 'removed', message: `Rolled back. It was ${r.outcome} before.` })
  }
  const current = new Map(input.others.map((r) => [r.id, r]))
  for (const u of undo) {
    if (u.table !== 'sourceRecords') continue
    const now = current.get(u.id)
    const target = (u.after as SourceRecord).targetId
    if (now && !isUndone(now) && !(target && kept.has(target)) && !blocked.has((u.before as SourceRecord).targetId ?? '-')) work.changeRecord(now, u.before as SourceRecord)
  }
  const keptItems = items.filter((i) => i.decision === 'keep')
  work.put('importBatches', { ...batch, status: keptItems.length ? 'partly-rolled-back' : 'rolled-back' })
  if (dropped.size) for (const b of work.all('importBatches')) if (b.accountIds.some((id) => dropped.has(id))) work.put('importBatches', { ...b, accountIds: b.accountIds.filter((id) => !dropped.has(id)) })
  const changes = [
    ...work.changes(),
    put('auditLog', {
      id: createId(), at: now, action: 'import.rolled-back', batchId: batch.id,
      detail: { removed, restored, kept: keptItems.map(({ table, id, reasons }) => ({ table, id, reasons })), forced: items.filter((i) => i.reasons.length && i.decision === 'undo').map(({ table, id }) => ({ table, id })) },
    }),
  ]
  return { batchId: batch.id, items, removed, restored, kept: keptItems.length, warnings: [...new Set(warnings)], changes }
}

/** Takes out the price points the import added, unless they were corrected since. */
const withoutAdded = (row: Row, before: Row, after: Row) => {
  type Price = { date: string; price: number }
  const had = new Map((before.prices as Price[]).map((p) => [p.date, p.price]))
  const added = new Map((after.prices as Price[]).filter((p) => had.get(p.date) !== p.price).map((p) => [p.date, p.price]))
  return (row.prices as Price[]).filter((p) => added.get(p.date) !== p.price)
}
