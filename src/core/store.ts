import Dexie, { type Table } from 'dexie'
import { create } from 'zustand'
import type { LedgerData, Settings, TableName, Tables, WidgetId } from './types'
import { configureMoney } from './money'

export const TABLES: Exclude<TableName, 'settings'>[] = [
  'accounts', 'categories', 'transactions', 'recurring', 'budgets', 'goals',
  'holdings', 'trades', 'reminders', 'rules', 'scenarios',
]
const ALL: TableName[] = [...TABLES, 'settings']

class LedgerDB extends Dexie {
  constructor() {
    super('ledgerly')
    this.version(1).stores(Object.fromEntries(ALL.map((t) => [t, t === 'transactions' ? 'id, date' : 'id'])))
  }
}
const db = new LedgerDB()

export const newId = (): string => crypto.randomUUID()

const WIDGETS: WidgetId[] = [
  'net-worth', 'month-summary', 'spending', 'budget', 'upcoming-bills',
  'recent-transactions', 'insights', 'goals', 'accounts', 'cash-flow', 'investments',
]
export const defaultSettings = (): Settings => ({
  id: 'settings', name: '', currency: 'USD', locale: 'en-US', theme: 'system', accent: 'green',
  density: 'comfortable', privacy: false, sidebarCollapsed: false, weekStart: 0,
  widgets: WIDGETS.map((id, i) => ({ id, visible: i < 8 })), dismissed: [], onboarded: false, isSample: false,
})
export const emptyData = (): LedgerData => ({
  ...(Object.fromEntries(TABLES.map((t) => [t, []])) as unknown as Omit<LedgerData, 'settings'>),
  settings: defaultSettings(),
})

/** One row change. `row: null` deletes. */
export type Change = { [K in TableName]: { table: K; id: string; row: Tables[K] | null } }[TableName]
export const put = <K extends TableName>(table: K, row: Tables[K]) => ({ table, id: row.id, row }) as unknown as Change
export const del = (table: TableName, id: string) => ({ table, id, row: null }) as Change

interface Batch { label: string; undo: Change[]; redo: Change[] }

interface LedgerState extends LedgerData {
  ready: boolean
  saveError: string | null
  past: Batch[]
  future: Batch[]
  /** Applies changes atomically in memory, records undo, then persists in one IndexedDB transaction. */
  commit: (label: string, changes: Change[], opts?: { undoable?: boolean }) => Promise<void>
  /** Returns the label of what was undone. */
  undo: () => string | null
  redo: () => string | null
  updateSettings: (patch: Partial<Settings>) => Promise<void>
  /** Replaces every table (restore, sample data, reset). Clears undo history. */
  replaceAll: (data: LedgerData) => Promise<void>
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
    if (table === 'settings') {
      inverse.push(put('settings', state.settings))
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
const transact = (tables: TableName[], fn: () => Promise<void>): Promise<void> =>
  (db as unknown as { transaction: (mode: 'rw', tables: string[], fn: () => Promise<void>) => Promise<void> })
    .transaction('rw', tables, fn)
const tbl = (t: TableName) => db.table(t) as Table<unknown, string>

const persist = (changes: Change[]) =>
  enqueue(() =>
    transact([...new Set(changes.map((c) => c.table))], async () => {
      for (const c of changes) {
        if (c.row) await tbl(c.table).put(c.row)
        else await tbl(c.table).delete(c.id)
      }
    }),
  )

export const useLedger = create<LedgerState>((set, get) => {
  const run = async (changes: Change[], extra: Partial<LedgerState>) => {
    set({ ...applyChanges(get(), changes).next, ...extra })
    configureMoney(get().settings.currency, get().settings.locale)
    try {
      await persist(changes)
      set({ saveError: null })
      channel?.postMessage('changed')
    } catch (e) {
      set({ saveError: e instanceof Error ? e.message : String(e) })
      throw e
    }
  }
  const step = (from: 'past' | 'future') => {
    const list = get()[from]
    const batch = list[list.length - 1]
    if (!batch) return null
    const other = from === 'past' ? 'future' : 'past'
    void run(from === 'past' ? batch.undo : batch.redo, {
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
      if (opts?.undoable === false) return run(changes, {})
      const { inverse } = applyChanges(get(), changes)
      return run(changes, { past: [...get().past.slice(-49), { label, undo: inverse, redo: changes }], future: [] })
    },
    undo: () => step('past'),
    redo: () => step('future'),
    updateSettings: (patch) => run([put('settings', { ...get().settings, ...patch })], {}),
    replaceAll: async (data) => {
      await enqueue(() =>
        transact(ALL, async () => {
          for (const t of ALL) await tbl(t).clear()
          for (const t of TABLES) await tbl(t).bulkPut(data[t] as unknown[])
          await tbl('settings').put(data.settings)
        }),
      )
      set({ ...data, past: [], future: [], saveError: null, ready: true })
      configureMoney(data.settings.currency, data.settings.locale)
      channel?.postMessage('changed')
    },
    load: () =>
      enqueue(async () => {
        const data = emptyData()
        await Promise.all(TABLES.map(async (t) => { (data[t] as unknown[]) = await tbl(t).toArray() }))
        const saved = (await tbl('settings').get('settings')) as Settings | undefined
        data.settings = { ...defaultSettings(), ...saved }
        configureMoney(data.settings.currency, data.settings.locale)
        set({ ...data, ready: true })
      }),
  }
})

// Another tab changed the ledger: reload, and drop undo history that no longer matches.
if (channel) {
  channel.onmessage = () => {
    useLedger.setState({ past: [], future: [] })
    void useLedger.getState().load()
  }
}

/** Plain-data snapshot for engine calls and backups. */
export const snapshot = (s: LedgerData = useLedger.getState()): LedgerData =>
  ({ ...Object.fromEntries(TABLES.map((t) => [t, s[t]])), settings: s.settings }) as LedgerData
