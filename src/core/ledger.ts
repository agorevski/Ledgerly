import { WIDGET_IDS, type ColdTable, type Frequency, type HotTable, type LedgerData, type Movement, type Schedule, type Settings, type TableName, type Tables, type TxType } from './types'

/*
 * Pure helpers for ledger rows: no database, no React state. The persistence in ./store uses these too.
 */

// Records, not lists, so that leaving out a table does not compile: a table missing here would never be loaded, saved or backed up.
const HOT = {
  accounts: true, categories: true, transactions: true, recurring: true, budgets: true, goals: true,
  holdings: true, reminders: true, rules: true, scenarios: true,
  institutions: true, connections: true, sourceAccounts: true, securities: true, activities: true, balanceSnapshots: true,
  retirementDetails: true, importBatches: true, importTemplates: true, syncRuns: true,
} as const satisfies Record<HotTable, true>
const COLD_TABLES = { sourceRecords: true, auditLog: true } as const satisfies Record<ColdTable, true>

/** Tables held in memory, except settings. */
export const TABLES = Object.keys(HOT) as HotTable[]
/** Large append-mostly tables that are read on demand. */
export const COLD = Object.keys(COLD_TABLES) as ColdTable[]
export const ALL_TABLES: TableName[] = [...TABLES, 'settings', ...COLD]

export const newId = (): string => crypto.randomUUID()

export const defaultSettings = (): Settings => ({
  id: 'settings', name: '', currency: 'USD', locale: 'en-US', theme: 'system', accent: 'green',
  density: 'comfortable', privacy: false, sidebarCollapsed: false, weekStart: 0,
  widgets: WIDGET_IDS.map((id, i) => ({ id, visible: i < 8 })), dismissed: [], onboarded: false, isSample: false,
})
export const emptyData = (): LedgerData => {
  const tables = {} as { [K in HotTable]: Tables[K][] }
  for (const t of TABLES) tables[t] = []
  return { ...tables, settings: defaultSettings() }
}

/** One row change. `row: null` deletes. */
export type Change = { [K in TableName]: { table: K; id: string; row: Tables[K] | null } }[TableName]
export const put = <K extends TableName>(table: K, row: Tables[K]) => ({ table, id: row.id, row }) as unknown as Change
export const del = (table: TableName, id: string) => ({ table, id, row: null }) as Change

export type ColdData = { [K in ColdTable]: Tables[K][] }

/** Where the money of a row of `type` goes. A transfer without a destination is rejected when it is saved. */
export const movement = (type: TxType, toAccountId: string | undefined): Movement =>
  type === 'transfer' ? { type, toAccountId: toAccountId! } : { type }
/** A semimonthly schedule without a second day is rejected when it is saved. */
export const scheduleOf = (frequency: Frequency, secondDay: number | undefined): Schedule =>
  (secondDay === undefined ? { frequency } : { frequency, secondDay }) as Schedule

/** Plain-data copy of the ledger's tables, for engine calls and backups. */
export const ledgerOf = (s: LedgerData): LedgerData => {
  const tables = {} as { [K in HotTable]: Tables[K][] }
  for (const t of TABLES) (tables[t] as unknown) = s[t]
  return { ...tables, settings: s.settings }
}
