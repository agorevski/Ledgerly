import { todayISO } from '@/core/dates'
import { readCold, snapshot } from '@/core/store'
import { download } from '@/core/text'
import type { RepairStep } from '@/data/export'
import { toast } from '@/ui'
import { saveSettings } from './appearance'

/** For actions that change nothing when they fail. */
export const failed = (e: unknown) => toast({ tone: 'error', message: `Nothing was changed. ${e instanceof Error ? e.message : String(e)}` })

export interface BackupProblem { errors: string[]; steps: RepairStep[] | null }

/**
 * Checks the data and downloads a backup. When the backup could not be restored as it is, nothing is
 * downloaded yet and the problem is returned, unless `anyway` is set.
 */
export const saveBackup = async (anyway = false): Promise<BackupProblem | null> => {
  const { checkBackup, createBackup } = await import('@/data/export')
  const cold = await readCold()
  const data = snapshot()
  const flawed = checkBackup(data, cold, todayISO())
  if (flawed && !anyway) return { errors: flawed.errors, steps: flawed.repair?.steps ?? null }
  const now = Date.now()
  // A file that cannot be restored, even with a repair, must not silence the backup reminder.
  const counts = !flawed || !!flawed.repair
  const settings = counts ? { ...data.settings, lastBackupAt: now } : data.settings
  download(`ledgerly-backup-${todayISO()}.json`, createBackup({ ...data, settings }, cold, now), 'application/json')
  if (counts) saveSettings({ lastBackupAt: now })
  toast(flawed ? { tone: 'info', message: 'Backup downloaded with the problems still in it.' } : 'Backup downloaded. Keep it somewhere safe.')
  return null
}

