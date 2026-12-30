import Dexie, { type Table } from 'dexie'
import { create } from 'zustand'
import type { Activity, ColdTable, Holding, LedgerData, Settings, TableName, Tables } from './types'
import { ALL_TABLES as ALL, COLD, TABLES, defaultSettings, emptyData, ledgerOf, put, type Change, type ColdData } from './ledger'
import { migrateTrades, type LegacyTrade } from './legacy'
import { configureMoney } from './money'
import { rowProblems } from './schema'

// Pages use these through the store; modules that must not load IndexedDB import them from ./ledger.
export { COLD, TABLES, defaultSettings, del, emptyData, newId, put, type Change, type ColdData } from './ledger'
/** Purchases and sales from before activities. Kept in the database only for trades whose holding is missing. */
const LEGACY_TRADES = 'trades'
const V1 = [
  'accounts', 'categories', 'transactions', 'recurring', 'budgets', 'goals', 'holdings', LEGACY_TRADES, 'reminders', 'rules', 'scenarios', 'settings',
]
const INDEXES: Record<string, string> = {
  transactions: 'id, date',
  sourceRecords: 'id, batchId, fingerprint, targetId, [sourceAccountId+externalId]',
  auditLog: 'id, at, batchId',
}

class LedgerDB extends Dexie {
  constructor() {
    super('ledgerly')
    const stores = (tables: string[]) => Object.fromEntries(tables.map((t) => [t, INDEXES[t] ?? 'id']))
    this.version(1).stores(stores(V1))
    // Additive: only new, empty tables, so data from version 1 is untouched.
    this.version(2).stores(stores([...ALL, LEGACY_TRADES]))
    // Trades become activities with the same ids and figures. Runs once, inside the upgrade transaction, so either every
    // trade moves or nothing changes and the upgrade is tried again on the next start.
    this.version(3).stores(stores([...ALL, LEGACY_TRADES])).upgrade(async (tx) => {
      const trades = (await tx.table(LEGACY_TRADES).toArray()) as LegacyTrade[]
      if (!trades.length) return
      const holdings = (await tx.table('holdings').toArray()) as Holding[]
      const existing = (await tx.table('activities').toArray()) as Activity[]
      const { activities, done } = migrateTrades(trades, holdings, existing)
      await tx.table('activities').bulkAdd(activities)
      await tx.table(LEGACY_TRADES).bulkDelete(done)
    })
  }
}
const db = new LedgerDB()

/** Settings are undone field by field, because other fields change without going through undo history. */
interface Batch { label: string; undo: Change[]; redo: Change[]; settings?: { undo: Partial<Settings>; redo: Partial<Settings> } }

const settingsDiff = (from: Settings, to: Settings) => {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])] as (keyof Settings)[]
  const changed = keys.filter((k) => JSON.stringify(from[k]) !== JSON.stringify(to[k]))
  const pick = (s: Settings) => Object.fromEntries(changed.map((k) => [k, s[k]])) as Partial<Settings>
  return changed.length ? { undo: pick(from), redo: pick(to) } : undefined
}

interface LedgerState extends LedgerData {
  ready: boolean
  saveError: string | null
  past: Batch[]
  future: Batch[]
  /**
   * Applies changes atomically in memory, records undo, then persists in one IndexedDB transaction.
   * With undoable: false the undo history is cleared. Rejects with InvalidRows, and changes nothing, when a row is not valid.
   */
  commit: (label: string, changes: Change[], opts?: { undoable?: boolean }) => Promise<void>
  /**
   * For changes worked out from many rows, such as an import. Writes to disk first, in one transaction, and to memory only
   * when that worked. Nothing is kept for later. Throws ChangedElsewhere, and writes nothing, when the disk or the ledger on
   * screen no longer has what `base` had: another tab, or the user in this one, changed something in between. Then load
   * and work the changes out again. Throws InvalidRows like commit(). Clears the undo history.
   */
  writeFrom: (base: LedgerData, changes: Change[]) => Promise<void>
  /** Returns the label of what was undone. */
  undo: () => string | null
  redo: () => string | null
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  /** Replaces every table (restore, sample data, reset). Clears undo history. */
  replaceAll: (data: LedgerData, cold?: ColdData) => Promise<void>
  load: () => Promise<void>
}

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ledgerly')

const applyChanges = (state: LedgerData, changes: Change[]) => {
  const next: Record<string, unknown> = {}
  const inverse: Change[] = []
  const byTable = new Map<TableName, Change[]>()
  for (const c of changes) {
    const list = byTable.get(c.table)
    if (list) list.push(c)
    else byTable.set(c.table, [c])
  }
  for (const [table, list] of byTable) {
    if (table === 'sourceRecords' || table === 'auditLog') continue
    if (table === 'settings') {
      next.settings = list[list.length - 1].row ?? defaultSettings()
      continue
    }
    const map = new Map((state[table] as { id: string }[]).map((r) => [r.id, r]))
    const seen = new Set<string>()
    for (const c of list) {
      if (!seen.has(c.id)) {
        seen.add(c.id)
        inverse.push({ table, id: c.id, row: map.get(c.id) ?? null } as Change)
      }
      if (c.row) map.set(c.id, c.row as { id: string })
      else map.delete(c.id)
    }
    next[table] = [...map.values()]
  }
  return { next: next as Partial<LedgerData>, inverse }
}

let queue: Promise<unknown> = Promise.resolve()
const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn, fn)
  queue = p.catch(() => undefined)
  return p
}
// Dexie's transaction overloads recurse infinitely under TypeScript 7, so narrow to the form used here.
const transact = (mode: 'r' | 'rw', tables: TableName[], fn: () => Promise<void>): Promise<void> =>
  (db as unknown as { transaction: (mode: 'r' | 'rw', tables: string[], fn: () => Promise<void>) => Promise<void> })
    .transaction(mode, tables, fn)
const tbl = (t: TableName) => db.table(t) as Table<unknown, string>

// Separate from the user's settings row, so this stays local and is never restored from a backup.
let revision = 0
const diskRevision = async () => ((await tbl('settings').get('revision')) as { value: number } | undefined)?.value ?? 0
const writeTransaction = async (tables: TableName[], work: (current: number) => Promise<void>, replace = false) => {
  let current = 0
  await transact('rw', [...new Set<TableName>([...tables, 'settings'])], async () => {
    current = await diskRevision()
    // A replacement clears settings. Other writes must finish with writeFrom's last in-memory check.
    if (replace) await work(current)
    await tbl('settings').put({ id: 'revision', value: current + 1 })
    if (!replace) await work(current)
  })
  // A local edit on top of unseen changes does not make this tab's other rows current.
  if (replace || revision === current) revision = current + 1
}

/**
 * Changes shown in memory but not yet on disk, oldest first. A failed write stays here and is
 * written with the next one, so later data can never be saved without what it depends on.
 */
let pending: Change[] = []
export const hasUnsavedChanges = () => pending.length > 0

/** Must run inside a transaction. */
const writeRows = async (batch: Change[]) => {
  const last = new Map<TableName, Map<string, Change>>()
  for (const c of batch) {
    if (!last.has(c.table)) last.set(c.table, new Map())
    last.get(c.table)!.set(c.id, c)
  }
  for (const [table, byId] of last) {
    const list = [...byId.values()]
    const gone = list.filter((c) => !c.row).map((c) => c.id)
    const rows = list.filter((c) => c.row).map((c) => c.row)
    if (gone.length) await tbl(table).bulkDelete(gone)
    // In chunks, so that preparing a large import does not freeze the page.
    for (let i = 0; i < rows.length; i += 2000) await tbl(table).bulkPut(rows.slice(i, i + 2000))
  }
}
const flush = () =>
  enqueue(async () => {
    const batch = pending
    if (!batch.length) return
    await writeTransaction(batch.map((c) => c.table), () => writeRows(batch))
    pending = pending.slice(batch.length)
  })

export class ChangedElsewhere extends Error { constructor() { super('The ledger changed in the meantime.') } }
/** A row that a backup would not restore. Nothing of its batch is written. */
export class InvalidRows extends Error {
  constructor(readonly problems: string[]) {
    super(problems.length > 1 ? `${problems[0]} ${problems.length - 1} more ${problems.length > 2 ? 'problems' : 'problem'} as well.` : problems[0])
  }
}
/** Checks only the rows that change, each on its own, so it stays cheap. References are not checked: a batch may delete a row before others stop using it. */
const checkChanges = (changes: Change[]) => {
  const problems = changes.flatMap((c) => (c.row ? rowProblems(c.table, c.row) : []))
  if (problems.length) throw new InvalidRows(problems)
}
const text = (row: unknown) => JSON.stringify(row, (_, v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v)
/** Every row that is about to change, and the list of imports, must be on disk as they were in `base`. */
const unchanged = async (base: LedgerData, changes: Change[]) => {
  const imports = (rows: LedgerData['importBatches']) => text(rows.map((b) => [b.id, b.status]).sort())
  if (imports((await tbl('importBatches').toArray()) as LedgerData['importBatches']) !== imports(base.importBatches)) return false
  for (const table of TABLES) {
    const ids = [...new Set(changes.flatMap((c) => (c.table === table ? [c.id] : [])))]
    if (!ids.length) continue
    const old = new Map((base[table] as { id: string }[]).map((r) => [r.id, r]))
    const rows = await tbl(table).bulkGet(ids)
    if (ids.some((id, i) => text(old.get(id)) !== text(rows[i]))) return false
  }
  return true
}

const RETRY_MS = 5000
let retry: ReturnType<typeof setTimeout> | undefined

export const useLedger = create<LedgerState>((set, get) => {
  const save = async () => {
    clearTimeout(retry)
    try {
      await flush()
      set({ saveError: null })
      channel?.postMessage('changed')
    } catch (e) {
      set({ saveError: e instanceof Error ? e.message : String(e) })
      clearTimeout(retry)
      retry = setTimeout(() => void save().catch(() => undefined), RETRY_MS)
      throw e
    }
  }
  const run = (changes: Change[], extra: Partial<LedgerState>, next = applyChanges(get(), changes).next) => {
    set({ ...next, ...extra })
    configureMoney(get().settings.currency, get().settings.locale)
    pending = [...pending, ...changes]
    return save()
  }
  const readDisk = async () => {
    const data = emptyData()
    let current = 0
    await transact('r', [...TABLES, 'settings'], async () => {
      await Promise.all(TABLES.map(async (t) => { (data[t] as unknown[]) = await tbl(t).toArray() }))
      const saved = (await tbl('settings').get('settings')) as Settings | undefined
      data.settings = { ...defaultSettings(), ...saved }
      current = await diskRevision()
    })
    revision = current
    // Edits made while reading, or that failed to save, are newer than what was read.
    const merged = { ...data, ...applyChanges(data, pending).next }
    configureMoney(merged.settings.currency, merged.settings.locale)
    set({ ...merged, ready: true })
  }
  const step = (from: 'past' | 'future') => {
    const list = get()[from]
    const batch = list[list.length - 1]
    if (!batch) return null
    const other = from === 'past' ? 'future' : 'past'
    const patch = batch.settings?.[from === 'past' ? 'undo' : 'redo']
    const changes = [...(from === 'past' ? batch.undo : batch.redo), ...(patch ? [put('settings', { ...get().settings, ...patch })] : [])]
    void run(changes, {
      [from]: list.slice(0, -1),
      [other]: [...get()[other], batch],
    }).catch(() => undefined)
    return batch.label
  }
  return {
    ...emptyData(),
    ready: false,
    saveError: null,
    past: [],
    future: [],
    commit: (label, changes, opts) => {
      if (!changes.length) return Promise.resolve()
      try { checkChanges(changes) } catch (e) { return Promise.reject(e) }
      // Undoing across a change that is not in the history could restore rows it replaced.
      if (opts?.undoable === false) return run(changes, { past: [], future: [] })
      const { inverse, next } = applyChanges(get(), changes)
      const batch: Batch = {
        label, undo: inverse, redo: changes.filter((c) => c.table !== 'settings'),
        settings: next.settings && settingsDiff(get().settings, next.settings),
      }
      return run(changes, { past: [...get().past.slice(-49), batch], future: [] }, next)
    },
    writeFrom: (base, changes) => enqueue(async () => {
      if (!changes.length) return
      checkChanges(changes)
      const edited = () => pending.some((c) => c.table !== 'settings') || TABLES.some((t) => get()[t] !== base[t])
        || (changes.some((c) => c.table === 'settings') && get().settings !== base.settings)
      let shown = false
      try {
        await writeTransaction([...changes.map((c) => c.table), 'importBatches'], async (current) => {
          if (current !== revision || edited() || !(await unchanged(base, changes))) throw new ChangedElsewhere()
          await writeRows(changes)
          // An edit made while writing started from the old rows and would undo this. Checking and showing happen in one
          // go, with only the commit left to do, so every later edit starts from the new rows.
          if (edited()) throw new ChangedElsewhere()
          shown = true
          Dexie.ignoreTransaction(() => set({ ...applyChanges(get(), changes).next, past: [], future: [] }))
        })
      } catch (e) {
        if (shown) await readDisk()
        throw e
      }
      configureMoney(get().settings.currency, get().settings.locale)
      channel?.postMessage('changed')
    }),
    undo: () => step('past'),
    redo: () => step('future'),
    updateSettings: (patch) => run([put('settings', { ...get().settings, ...patch })], {}),
    replaceAll: async (input, cold) => {
      const data = { ...emptyData(), ...input }
      await enqueue(() =>
        writeTransaction([...ALL, LEGACY_TRADES as TableName], async () => {
          for (const t of [...ALL, LEGACY_TRADES as TableName]) await tbl(t).clear()
          for (const t of TABLES) await tbl(t).bulkPut(data[t] as unknown[])
          await tbl('settings').put(data.settings)
          for (const t of COLD) if (cold) await tbl(t).bulkPut(cold[t] as unknown[])
        }, true).then(() => { pending = [] }),
      )
      clearTimeout(retry)
      set({ ...data, past: [], future: [], saveError: null, ready: true })
      configureMoney(data.settings.currency, data.settings.locale)
      channel?.postMessage('changed')
    },
    load: () => enqueue(readDisk),
  }
})

// Another tab changed the ledger: reload, and drop undo history that no longer matches.
if (channel) {
  channel.onmessage = () => {
    useLedger.setState({ past: [], future: [] })
    void useLedger.getState().load()
  }
}

/** Reads tables that are not held in memory. Write to them through commit() with { undoable: false }. */
export const coldTable = <K extends ColdTable>(name: K) => db.table(name) as unknown as Table<Tables[K], string>
export const readCold = async (): Promise<ColdData> => ({
  sourceRecords: await coldTable('sourceRecords').toArray(),
  auditLog: await coldTable('auditLog').toArray(),
})

/** Plain-data snapshot for engine calls and backups. */
export const snapshot = (s: LedgerData = useLedger.getState()): LedgerData => ledgerOf(s)
