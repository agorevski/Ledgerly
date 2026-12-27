import { todayISO } from '@/core/dates'
import { COLD, TABLES, defaultSettings, type ColdData } from '@/core/store'
import type { ISODate, LedgerData, Settings } from '@/core/types'
import { planRepair, type Repair } from './repair'
import { isObj, validateLedger } from './validate'

export { validateLedger }

/** Version 2 added the data integration tables, including the two that are read on demand. */
export const BACKUP_VERSION = 2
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
  const { settings, sourceRecords, auditLog, ...tables } = file.data
  const added = version < 2 ? Object.fromEntries(ADDED_IN_2.map((t) => [t, []])) : {}
  const all: Record<string, unknown> = {
    ...added, ...tables, settings: isObj(settings) ? { ...defaultSettings(), ...(settings as unknown as Settings) } : settings,
  }
  const data = Object.fromEntries([...TABLES, 'settings' as const].map((t) => [t, all[t]])) as unknown as LedgerData
  const cold = version < 2 ? emptyCold() : ({ sourceRecords, auditLog } as ColdData)
  const createdAt = typeof file.createdAt === 'string' ? file.createdAt : ''
  const { errors, warnings } = validateLedger(data, cold)
  if (!errors.length) return { ok: true, data, cold, createdAt, warnings: limit(warnings) }
  const repair = planRepair(data, today, cold)
  return {
    ok: false, errors: limit(errors),
    ...(repair ? { repaired: { data: repair.data, cold, createdAt, steps: repair.steps, warnings: limit(validateLedger(repair.data, cold).warnings) } } : {}),
  }
}
