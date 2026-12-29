import { fmtDate, todayISO } from '@/core/dates'
import { migrateTrades, type LegacyTrade, type TradeMigration } from '@/core/legacy'
import { COLD, TABLES, defaultSettings, type ColdData } from '@/core/ledger'
import type { Activity, ISODate, LedgerData, Settings } from '@/core/types'
import { planRepair, type Repair, type RepairStep } from './repair'
import { checkLegacyTrades, describeTrade, isObj, validateLedger } from './validate'

export { validateLedger }

/**
 * Version 2 added the data integration tables, including the two that are read on demand. Version 3 keeps purchases
 * and sales only as activities: the section "trades" of older backups becomes activities when they are restored.
 */
export const BACKUP_VERSION = 3
const FORMAT = 'ledgerly-backup'
const MAX_MESSAGES = 20
const ADDED_IN_2: (keyof LedgerData)[] = [
  'institutions', 'connections', 'sourceAccounts', 'securities', 'activities', 'balanceSnapshots', 'retirementDetails', 'importBatches', 'importTemplates', 'syncRuns',
]

export interface BackupContents {
  data: LedgerData
  cold: ColdData
  createdAt: string
  /** Harmless leftovers, such as a link to a deleted bill. */
  warnings: string[]
}
export type BackupResult =
  | ({ ok: true } & BackupContents)
  /** `repaired` is offered when every problem can be repaired. Show `repaired.steps` and get consent before using it. */
  | { ok: false; errors: string[]; repaired?: BackupContents & Pick<Repair, 'steps'> }

export const emptyCold = (): ColdData => ({ sourceRecords: [], auditLog: [] })

/** Does not validate: a flawed backup is better than none. Call `checkBackup` as well, and tell the user. */
export const createBackup = (data: LedgerData, cold: ColdData, now: number): string => {
  const tables = Object.fromEntries([...TABLES.map((t) => [t, data[t]]), ...COLD.map((t) => [t, cold[t]])])
  return JSON.stringify({ format: FORMAT, version: BACKUP_VERSION, createdAt: new Date(now).toISOString(), data: { ...tables, settings: data.settings } })
}

/**
 * Moves the trades of an older backup into its activities, with the same ids and figures, as the database does when it
 * is upgraded. Trades that counted towards nothing, because their holding is missing or nothing was held when they
 * were sold, are only removed with consent.
 */
const fromTrades = (data: LedgerData, trades: unknown): { errors: string[]; orphans?: RepairStep } => {
  if (trades === undefined) return { errors: [] }
  const errors = checkLegacyTrades(trades)
  if (errors.length || !Array.isArray(data.holdings) || !Array.isArray(data.activities)) return { errors }
  const rows = trades as LegacyTrade[]
  const holdings = data.holdings.filter((h) => isObj(h) && typeof h.id === 'string')
  let moved: TradeMigration
  try {
    moved = migrateTrades(rows, holdings, data.activities.filter(isObj) as unknown as Activity[])
  } catch {
    return { errors: ['The investment activities are damaged, so the trades cannot be moved into them.'] }
  }
  const { activities, orphans, skipped } = moved
  data.activities = [...data.activities, ...activities]
  if (!orphans.length && !skipped.length) return { errors: [] }
  const name = (t: LegacyTrade) => describeTrade(t as unknown as Record<string, unknown>, rows.indexOf(t))
  const gone = [...orphans, ...skipped].sort((a, b) => rows.indexOf(a) - rows.indexOf(b))
  return {
    errors: gone.map((t) => orphans.includes(t)
      ? `${name(t)} refers to a holding that is not in the backup ("${t.holdingId}").`
      : `${name(t)} never counted, because ${t.kind === 'sell' ? 'nothing was held when it was sold' : 'it bought no shares'}.`),
    orphans: {
      text: orphans.length && skipped.length ? 'Removed, because the holding is missing or nothing was held. These trades are not part of any balance now'
        : orphans.length ? 'Removed, because the holding is missing. These trades are not part of any balance now'
        : 'Removed, because nothing was held. These trades were never part of any balance',
      items: gone.map((t) => `${name(t)}: ${t.kind === 'buy' ? 'bought' : 'sold'} ${t.shares} at ${(t.price / 100).toFixed(2)} on ${fmtDate(t.date)}`),
    },
  }
}

const limit = (messages: string[]) =>
  messages.length > MAX_MESSAGES ? [...messages.slice(0, MAX_MESSAGES), `…and ${messages.length - MAX_MESSAGES} more problems.`] : messages

/** What would stop a backup of this data from being restored, and a repair when there is one. Null when it is fine. */
export const checkBackup = (data: LedgerData, cold: ColdData, today: ISODate): { errors: string[]; repair: Repair | null } | null => {
  const { errors } = validateLedger(data, cold)
  return errors.length ? { errors: limit(errors), repair: planRepair(data, today, cold) } : null
}

/** Never throws, and changes nothing: pass `data` and `cold` to `replaceAll` once the user confirms. */
export const parseBackup = (text: string, today: ISODate = todayISO()): BackupResult => {
  const fail = (...errors: string[]): BackupResult => ({ ok: false, errors: limit(errors) })
  let file: unknown
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return fail('This file is not valid JSON. It may be incomplete or damaged.')
  }
  if (!isObj(file) || file.format !== FORMAT) return fail('This is not a Ledgerly backup file.')
  if (!Number.isInteger(file.version) || (file.version as number) < 1) return fail('The backup has no valid version number.')
  if ((file.version as number) > BACKUP_VERSION) return fail(`This backup was made by a newer version of Ledgerly (format ${file.version}). Update the app, then try again.`)
  if (!isObj(file.data)) return fail('The backup has no data section.')
  const version = file.version as number
  const { settings, sourceRecords, auditLog, trades, ...tables } = file.data
  const added = version < 2 ? Object.fromEntries(ADDED_IN_2.map((t) => [t, []])) : {}
  const all: Record<string, unknown> = {
    ...added, ...tables, settings: isObj(settings) ? { ...defaultSettings(), ...(settings as unknown as Settings) } : settings,
  }
  const data = Object.fromEntries([...TABLES, 'settings' as const].map((t) => [t, all[t]])) as unknown as LedgerData
  const cold = version < 2 ? emptyCold() : ({ sourceRecords, auditLog } as ColdData)
  const createdAt = typeof file.createdAt === 'string' ? file.createdAt : ''
  const legacy = fromTrades(data, version < 3 ? trades : undefined)
  if (legacy.errors.length && !legacy.orphans) return fail(...legacy.errors)
  const { errors, warnings } = validateLedger(data, cold)
  if (!errors.length && !legacy.orphans) return { ok: true, data, cold, createdAt, warnings: limit(warnings) }
  const repair = errors.length ? planRepair(data, today, cold) : { data, steps: [] }
  const steps = repair && [...(legacy.orphans ? [legacy.orphans] : []), ...repair.steps]
  return {
    ok: false, errors: limit([...legacy.errors, ...errors]),
    ...(repair && steps ? { repaired: { data: repair.data, cold, createdAt, steps, warnings: limit(validateLedger(repair.data, cold).warnings) } } : {}),
  }
}
