import { put, type Change } from '@/core/store'
import type { Activity, ImportBatch, ISODate, LedgerData, SourceRecord, TableName, Transaction } from '@/core/types'
import { knownBalanceId, openingChanges, planOpenings, type EntryChange } from '@/data/opening'
import { same } from './equal'
import { isUndone, push, waitsFor } from './known'
import { isPosition, settlePositions, type StatedCount } from './positions'
import { oneSide } from './sides'
import type { AppliedTransaction, UndoEntry } from './types'
import { Work } from './work'

export type KeepReason = 'edited' | 'reconciled' | 'other-source' | 'maybe-other' | 'in-use' | 'changed-since'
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
  /** Entries that a merge combined with one typed by hand. */
  absorbed?: ReadonlySet<string>
  /** Share counts that other imports stated, for holdings with shares taken from a statement. */
  stated?: StatedCount[]
  /** Records of other imports that repeat a row which waits for review in this one. */
  waiting?: SourceRecord[]
  /** Later imports that also have rows of these accounts, without a note of which. */
  unsure?: ImportBatch[]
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
const sourceOf = (r: SourceRecord | undefined) => (r?.applied as AppliedTransaction | undefined)?.source
/** Equal, apart from the import the row belongs to. */
const alike = (a: object, b: object | undefined) => !!b && same({ ...a, batchId: undefined }, { ...b, batchId: undefined })
const labelOf = (row: Row) => String(row.payee ?? row.name ?? row.description ?? row.symbol ?? row.kind ?? 'Entry')

/**
 * Works out how to undo an import. Only what the import itself did is undone, and only where nothing happened to it
 * since: rows that were edited, reconciled, or are also supported by another source stay until the user decides.
 */
export const planRollback = (input: RollbackInput): RollbackPlan => {
  const { batch, data, today, now, createId, decisions = {} } = input
  const remap = Object.keys(input.merged).length ? <T>(v: T) => replaceIds(v, input.merged) : <T>(v: T) => v
  // A row that a merge combined with another is gone. What was done to it says nothing about the row that stayed.
  const replaced = (u: UndoEntry) => u.table !== 'sourceRecords' && u.table !== 'connections' && input.merged[u.id] !== undefined
  const undo = remap(input.undo.filter((u) => !replaced(u)))
  const work = new Work(data)
  const shared = (id: string) => !!input.absorbed?.has(id)
  const items: RollbackItem[] = []
  const warnings: string[] = []
  const kept = new Set<string>()
  let removed = 0
  let restored = 0

  const others = new Map<string, number>()
  // A row decided in a later review is vouched for by that review. Its first record only says that it was asked about.
  const vouches = (r: SourceRecord) => r.batchId !== batch.id && !!r.targetId && !isUndone(r) && r.outcome !== 'review' && !(r.outcome === 'duplicate' && r.applied === undefined)
  for (const r of input.others) if (vouches(r) && r.targetId) others.set(r.targetId, (others.get(r.targetId) ?? 0) + 1)
  const retargeted = new Map(undo.flatMap((u) => (u.table === 'sourceRecords' && (u.before as SourceRecord).targetId !== (u.after as SourceRecord).targetId ? [[u.id, u] as const] : [])))
  // Records this batch pointed to its own rows are its doing, not support from elsewhere.
  for (const u of retargeted.values()) {
    const id = (u.after as SourceRecord).targetId
    if (id && others.has(id)) others.set(id, others.get(id)! - 1)
  }
  if (input.undo.some((u) => replaced(u) && u.before && (u.table === 'transactions' || u.table === 'activities'))) warnings.push('An entry that this import changed was later combined with another one, so it stays as it is.')
  /** Decides about one row, and lists it. */
  const ask = (table: TableName, row: Row, did: RollbackItem['did'], reasons: KeepReason[]): boolean => {
    const decision = !reasons.length ? 'undo' as const : decisions[row.id] ?? 'keep'
    // Links and identifiers are details nobody has to look at.
    if (reasons.length || !(table === 'securities' || table === 'institutions')) items.push({ table, id: row.id, did, label: labelOf(row), reasons, decision })
    if (decision === 'keep') kept.add(row.id)
    return decision === 'undo'
  }

  /**
   * When another import has a row as well, the row becomes that import's own. Nothing of this import is left in it, and
   * undoing the other one later removes it.
   */
  const live = new Map<string, SourceRecord[]>()
  for (const r of input.others) if (vouches(r) && r.targetId && r.outcome !== 'removed' && !undo.some((u) => u.table === 'sourceRecords' && u.id === r.id)) push(live, r.targetId, r)
  const accountOf = (r: SourceRecord) => data.sourceAccounts.find((s) => s.id === r.sourceAccountId)?.accountId
  const handed = new Set<string>()
  /** Transfers of which only the other account's side is left. */
  const detached = new Set<string>()
  /** Changes that another import confirms. Undoing that one takes them back. */
  const inherited = new Map<string, UndoEntry[]>()
  const undone = new Set(data.importBatches.filter((b) => b.status !== 'applied').map((b) => b.id))
  /** Whether the import that brought a row no longer stands for it. */
  const abandoned = (id: string, from: unknown) => undone.has(from as string) && !live.get(id)?.some((r) => r.batchId === from)
  const handOver = (table: 'transactions' | 'activities' | 'balanceSnapshots' | 'retirementDetails', row: Row, base: Row, heir: SourceRecord) => {
    handed.add(row.id)
    work.put(table, { ...row, batchId: heir.batchId } as never)
    work.changeRecord(heir, { ...heir, outcome: 'created', applied: { ...(heir.applied as object | undefined), row: { ...base, batchId: heir.batchId } } })
  }
  const maybe = (accountId: unknown, to?: unknown) => !!input.unsure?.some((b) => b.accountIds.includes(accountId as string) || (to !== undefined && b.accountIds.includes(to as string)))

  /* Rows the import created */
  const sold = new Set(data.activities.flatMap((a) => (a.batchId === batch.id ? [] : (a.lots ?? []).map((l) => l.activityId))))
  const seen = new Set<string>()
  for (const r of remap(input.records)) {
    const written = (r.applied as AppliedTransaction | undefined)?.row
    if (r.outcome !== 'created' || r.kind === 'holding' || !r.targetId || !written || written.batchId !== batch.id || seen.has(r.targetId)) continue
    if (r.kind !== 'transaction' && r.kind !== 'activity' && undo.some((u) => u.id === r.targetId)) continue
    seen.add(r.targetId)
    const table = r.kind === 'balance' ? 'balanceSnapshots' as const : r.kind === 'retirement' ? 'retirementDetails' as const : 'payee' in written ? 'transactions' as const : 'activities' as const
    const row = work.get(table, r.targetId) as Transaction | Activity | undefined
    if (!row) continue
    const reasons: KeepReason[] = []
    const supporters = live.get(row.id) ?? []
    // Joining the sides of a transfer or a correction by another import is not an edit by the user.
    const untouched = alike(row, written) || supporters.some((x) => alike(row, (x.applied as AppliedTransaction | undefined)?.row))
      || undo.some((u) => u.id === row.id && !!u.after && alike(row, u.after as object))
    if ('type' in row && accountOf(r) && ![row.accountId, row.toAccountId].includes(accountOf(r)!)) {
      // Only the side of another account is left of this entry, and an import of that account has it.
      const heir = supporters.find((x) => accountOf(x) === row.accountId)
      if (heir) { handOver('transactions', row as unknown as Row, row as unknown as Row, heir); continue }
    }
    if ('type' in row && row.type === 'transfer' && supporters.length && untouched && row.status !== 'reconciled' && !shared(row.id)) {
      const mine = accountOf(r)
      const rest = supporters.filter((x) => accountOf(x) !== mine)
      const other = row.accountId === mine ? row.toAccountId : row.accountId
      if (mine && other && rest.length === supporters.length && rest.every((x) => accountOf(x) === other)) {
        // Only the other account's side has another source, so only this side goes.
        const heir = rest.find((x) => x.outcome === 'created') ?? rest[0]
        const left = oneSide(row, other, (rest.findLast((x) => (x.applied as AppliedTransaction | undefined)?.source)?.applied as AppliedTransaction | undefined)?.source)
        items.push({ table: 'transactions', id: row.id, did: 'changed', label: labelOf(row as unknown as Row), reasons: [], decision: 'undo' })
        restored++
        detached.add(row.id)
        handOver('transactions', left as unknown as Row, left as unknown as Row, heir)
        continue
      }
    }
    if ('status' in row && row.status === 'reconciled') reasons.push('reconciled')
    if (others.get(row.id) || shared(row.id)) reasons.push('other-source')
    else if (maybe(row.accountId, (row as Transaction).toAccountId)) reasons.push('maybe-other')
    if (!untouched) reasons.push('edited')
    if (table === 'activities' && sold.has(row.id)) reasons.push('in-use')
    if (ask(table, row as unknown as Row, 'created', reasons)) { work.remove(table, row.id); removed++ }
    else if (supporters.length) handOver(table, row as unknown as Row, written as unknown as Row, supporters.find((x) => accountOf(x) === accountOf(r)) ?? supporters[0])
  }

  /* Rows the import changed or removed */
  const containers: UndoEntry[] = []
  const openings = new Map<string, UndoEntry[]>()
  const isOpening = (u: UndoEntry) => u.table === 'balanceSnapshots' && u.id.startsWith(knownBalanceId(''))
  const blocked = new Set<string>()
  for (const u of retargeted.values()) if (kept.has((u.after as SourceRecord).targetId ?? '') || (work.get('transactions', (u.after as SourceRecord).targetId) && (u.before as SourceRecord).targetId)) blocked.add((u.before as SourceRecord).targetId ?? '')
  const positions: UndoEntry[] = []
  for (const u of undo) {
    if (u.table === 'sourceRecords' || u.table === 'connections') continue
    if (isOpening(u) || (u.table === 'accounts' && u.before)) {
      const id = u.table === 'accounts' ? u.id : u.id.slice(knownBalanceId('').length)
      openings.set(id, [...(openings.get(id) ?? []), u])
      continue
    }
    if (u.table === 'activities' && isPosition(u.id)) { positions.push(u); continue }
    const table = u.table as Hot
    const row = work.get(table, u.id) as unknown as Row | undefined
    const [before, after] = [u.before as Row | null, u.after as Row | null]
    if (!before) {
      if (table === 'activities' || table === 'balanceSnapshots' || table === 'retirementDetails') {
        if (row && ask(table, row, 'created', [...(others.get(row.id) || shared(row.id) ? ['other-source' as const] : []), ...(same(row, after) ? [] : ['edited' as const])])) { work.remove(table, u.id); removed++ }
        else if (row && live.has(row.id) && table !== 'activities') handOver(table, row, after!, live.get(row.id)![0])
      } else containers.push(u)
    } else if (!after) {
      if (row || blocked.has(u.id)) continue
      // The import that brought it is undone as well, so nothing vouches for it unless another import has it.
      const orphan = abandoned(u.id, before.batchId)
      if (orphan && !live.has(u.id)) continue
      const known = (before.accountId === undefined || data.accounts.some((a) => a.id === before.accountId)) && (before.toAccountId === undefined || data.accounts.some((a) => a.id === before.toAccountId))
      if (!known) { warnings.push(`${labelOf(before)} could not be put back, because its account no longer exists.`); continue }
      const { categoryId, ...rest } = before
      const lost = categoryId !== undefined && !data.categories.some((c) => c.id === categoryId)
      work.put(table, (lost ? rest : before) as never)
      items.push({ table, id: u.id, did: 'removed', label: labelOf(before), reasons: [], decision: 'undo' })
      restored++
      if (orphan && (table === 'transactions' || table === 'activities')) handOver(table, work.get(table, u.id) as unknown as Row, work.get(table, u.id) as unknown as Row, live.get(u.id)![0])
    } else if (table === 'sourceAccounts') {
      if (row && row.accountId === after.accountId && !input.busySources.has(u.id)) work.put('sourceAccounts', { ...row, accountId: before.accountId } as never)
    } else if (row) {
      if (detached.has(u.id)) continue
      // This import took a side off a transfer. It only comes back when an import that has it is still there.
      if (before.batchId !== undefined && table === 'transactions' && [before.accountId, before.toAccountId].some((id) => id !== undefined && id !== row.accountId && id !== row.toAccountId
        && !live.get(u.id)?.some((r) => accountOf(r) === id) && !undo.some((x) => x.table === 'sourceRecords' && (x.before as SourceRecord).targetId === u.id && !isUndone(input.others.find((r) => r.id === x.id) ?? (x.before as SourceRecord)) && accountOf(x.before as SourceRecord) === id))) {
        const own = input.records.findLast((r) => r.targetId === u.id && r.outcome !== 'review' && accountOf(r) === row.accountId)
        const heir = live.get(u.id)?.find((r) => accountOf(r) === row.accountId)
        if (heir) handOver('transactions', row, row, heir)
        else if (own && row.toAccountId === undefined && ask(table, row, 'created', alike(row, (own.applied as AppliedTransaction | undefined)?.row) ? [] : ['edited'])) { work.remove(table, u.id); removed++ }
        continue
      }
      const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== 'prices' && !same(before[k], after[k]))
      const changed = fields.filter((k) => !same(row[k], before[k]))
      const reasons: KeepReason[] = []
      if (changed.some((k) => !same(row[k], after[k]))) reasons.push('changed-since')
      // Another import confirmed the side of the transfer that this one added.
      const added = [after.accountId, after.toAccountId].filter((id) => id !== undefined && id !== before.accountId && id !== before.toAccountId)
      const own = input.records.findLast((r) => r.targetId === u.id && r.outcome !== 'review')
      const confirmed = table === 'transactions' || table === 'activities' ? live.get(u.id)?.find((r) => (added.length ? added.includes(accountOf(r)) : r.sourceAccountId === own?.sourceAccountId && sourceOf(r) !== undefined && same(sourceOf(r), sourceOf(own)))) : undefined
      if (confirmed) reasons.push('other-source')
      if (row.status === 'reconciled' && changed.some((k) => k !== 'status')) reasons.push('reconciled')
      const next: Row = { ...row }
      for (const k of changed) {
        if (before[k] === undefined) delete next[k]
        else next[k] = before[k]
      }
      if (table === 'holdings') next.prices = withoutAdded(row, before, after)
      if (same(next, row)) continue
      // Every import that brought the entry is undone, so there is nothing to go back to.
      const orphaned = table === 'transactions' && row.batchId !== undefined && !live.has(u.id) && (row.batchId === batch.id || abandoned(u.id, row.batchId))
      if (orphaned) { if (ask(table, row, 'created', reasons)) { work.remove(table, u.id); removed++ } }
      else if (ask(table, row, 'changed', reasons)) { work.put(table, next as never); restored++ }
      else if (confirmed) {
        handed.add(u.id)
        push(inherited, confirmed.batchId, u)
      }
    }
  }

  /* Shares taken from statements stand in for activity, so they follow what is left of both */
  const written = new Map(positions.map((u) => [u.id, u.after as Activity | null]))
  for (const a of data.activities) {
    if (!isPosition(a.id) || a.batchId !== batch.id) continue
    const was = written.get(a.id)
    // Another import may have changed the count, and the cost with it. A cost alone is only ever changed by the user.
    const typed = !!was && a.costBasis !== was.costBasis && a.quantity === was.quantity && a.kind === was.kind && a.date === was.date
    if (ask('activities', a as unknown as Row, 'created', typed ? ['edited'] : [])) { work.remove('activities', a.id); removed++ }
  }
  const back = new Set<string | undefined>()
  /** Holdings where everything this import did is taken back and nothing else has happened since. They are as they were. */
  const later = new Map(data.importBatches.map((b, i) => [b.id, b.createdAt > batch.createdAt || (b.createdAt === batch.createdAt && i > data.importBatches.findIndex((x) => x.id === batch.id))]))
  const upset = new Set<string | undefined>()
  for (const a of data.activities) if (a.holdingId && !isPosition(a.id) && (kept.has(a.id) || handed.has(a.id) || (a.batchId ? later.get(a.batchId) : a.createdAt > batch.createdAt))) upset.add(a.holdingId)
  const ownRows = new Set(positions.map((u) => u.id))
  for (const a of data.activities) if (isPosition(a.id) && !ownRows.has(a.id) && a.createdAt > batch.createdAt) upset.add(a.holdingId)
  for (const u of positions) if (!same(data.activities.find((a) => a.id === u.id) ?? null, u.after ?? null)) upset.add((u.before as Activity | null)?.holdingId ?? (u.after as Activity | null)?.holdingId)
  for (const u of positions) {
    const before = u.before as Activity | null
    const after = u.after as Activity | null
    // Shares it added in the name of an earlier statement go with it as well.
    if (!before && after && same(work.get('activities', u.id) ?? null, after)) { work.remove('activities', u.id); removed++ }
    if (!before || before.batchId === batch.id || undone.has(before.batchId ?? '') || !work.get('holdings', before.holdingId)) continue
    if (same(work.get('activities', u.id) ?? null, u.after)) { work.put('activities', before); restored++ }
  }
  for (const t of work.touched('activities')) for (const id of [t.before?.holdingId, t.after?.holdingId]) if (id && !upset.has(id)) back.add(id)
  settlePositions(work, input.stated ?? [], { createId, now, done: back })
  const positionsLeft = [...work.touched('activities')].flatMap((t) => (t.after && isPosition(t.id) ? [t.after] : []))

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
    } else if (table === 'securities') used = data.importBatches.some((b) => later.get(b.id) && b.status !== 'rolled-back') && work.all('holdings').some((h) => h.symbol && h.symbol === row.symbol)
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
  const waitingFor = new Map<string, SourceRecord[]>()
  for (const x of input.waiting ?? []) push(waitingFor, waitsFor(x)!, x)
  const statedStay = new Set(data.activities.flatMap((x) => (x.holdingId && isPosition(x.id) && kept.has(x.id) ? [x.holdingId] : [])))
  for (const r of input.records) {
    if (isUndone(r)) continue
    const target = r.targetId && (input.merged[r.targetId] ?? r.targetId)
    // A holding can stay for the sake of others. What this statement said about it is undone all the same.
    const stays = r.kind === 'holding' ? statedStay.has(target ?? '') : !!target && kept.has(target)
    if (stays && r.outcome !== 'duplicate' && !handed.has(target!)) continue
    if (r.outcome === 'review') {
      const [heir, ...rest] = waitingFor.get(r.id) ?? []
      if (heir) {
        work.changeRecord(heir, { ...heir, outcome: 'review', applied: r.applied, ...(r.targetId ? { targetId: r.targetId } : {}), ...(r.message ? { message: r.message } : {}) })
        for (const x of rest) work.changeRecord(x, { ...x, applied: { waitsFor: heir.id } })
        const b = work.get('importBatches', heir.batchId)
        if (b) work.put('importBatches', { ...b, counts: { ...b.counts, review: b.counts.review + 1 } })
      }
    }
    const { targetId: _t, applied: _a, ...rest } = r
    work.changeRecord(r, { ...rest, outcome: 'removed', message: `Rolled back. It was ${r.outcome} before.` })
  }
  const current = new Map(input.others.map((r) => [r.id, r]))
  for (const u of undo) {
    if (u.table !== 'sourceRecords') continue
    const now = work.record(u.id) ?? current.get(u.id)
    const target = (u.after as SourceRecord).targetId
    if (now && !isUndone(now) && !(target && kept.has(target)) && !blocked.has((u.before as SourceRecord).targetId ?? '-')) {
      const [before, after] = [u.before as SourceRecord, u.after as SourceRecord]
      const row = (r: SourceRecord) => (r.applied as AppliedTransaction | undefined)?.row
      // The row became this record's own in the meantime. Only what this import wrote into it is taken back.
      if (now.outcome !== after.outcome && now.outcome === 'created' && row(now) && row(before)) work.changeRecord(now, { ...now, applied: { ...(before.applied as object), row: { ...row(before)!, batchId: row(now)!.batchId } } })
      else if (now.outcome === after.outcome || before.outcome === 'review') work.changeRecord(now, before)
    }
  }
  const keptItems = items.filter((i) => i.decision === 'keep' && !handed.has(i.id))
  if (items.some((i) => i.reasons.includes('maybe-other'))) {
    const names = input.unsure!.map((b) => (b.fileName ? `“${b.fileName}”` : 'a later import')).join(', ')
    warnings.push(`Entries of this import may also be in ${names}. An earlier version of Ledgerly did not note which ones, so all are kept unless you choose otherwise. Import that file again first, and only what it does not contain is removed.`)
  }
  work.put('importBatches', { ...batch, status: keptItems.length ? 'partly-rolled-back' : 'rolled-back' })
  if (dropped.size) for (const b of work.all('importBatches')) if (b.accountIds.some((id) => dropped.has(id))) work.put('importBatches', { ...b, accountIds: b.accountIds.filter((id) => !dropped.has(id)) })
  const changes = [
    ...work.changes(),
    ...[...inherited].map(([to, entries]) => put('auditLog', { id: createId(), at: now, action: 'import.inherited', batchId: to, detail: { from: batch.id, undo: entries } })),
    put('auditLog', {
      id: createId(), at: now, action: 'import.rolled-back', batchId: batch.id,
      detail: { ...(positionsLeft.length ? { positions: positionsLeft } : {}), removed, restored, kept: keptItems.map(({ table, id, reasons }) => ({ table, id, reasons })), forced: items.filter((i) => i.reasons.length && i.decision === 'undo').map(({ table, id }) => ({ table, id })) },
    }),
  ]
  return { batchId: batch.id, items, removed, restored, kept: items.filter((i) => i.decision === 'keep').length, warnings: [...new Set(warnings)], changes }
}

/** Takes out the price points the import added, unless they were corrected since. */
const withoutAdded = (row: Row, before: Row, after: Row) => {
  type Price = { date: string; price: number }
  const had = new Map((before.prices as Price[]).map((p) => [p.date, p.price]))
  const added = new Map((after.prices as Price[]).filter((p) => had.get(p.date) !== p.price).map((p) => [p.date, p.price]))
  return (row.prices as Price[]).filter((p) => added.get(p.date) !== p.price)
}
