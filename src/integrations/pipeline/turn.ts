import { TABLES, type Change } from '@/core/ledger'
import { ChangedElsewhere, hasUnsavedChanges, snapshot, useLedger } from '@/core/store'
import type { ISODate, LedgerData } from '@/core/types'
import type { ImportProgress } from './steps'

/* How the pipeline reads, retries and saves. Everything that writes goes through `inTurn` and `save`. */

export type PipelineErrorCode = 'unsaved-changes' | 'not-saved' | 'busy' | 'not-found' | 'not-allowed' | 'stale-checkpoint'
export class PipelineError extends Error {
  constructor(readonly code: PipelineErrorCode, message: string, options?: ErrorOptions) { super(message, options) }
}
export interface RunOptions { signal?: AbortSignal; onProgress?: (p: ImportProgress) => void; today?: ISODate }

/** Records are read from disk and rows from memory. While a write is waiting to be repeated, the two do not match. */
export const settled = () => {
  if (hasUnsavedChanges()) throw new PipelineError('unsaved-changes', 'Earlier changes are not saved yet. Try again in a moment.')
}
export const isCurrent = (data: LedgerData) => {
  const now = useLedger.getState()
  return TABLES.every((t) => now[t] === data[t])
}
/**
 * The one retry. Another tab, or the user in this one, may change something while `work` reads or saves; then it throws
 * ChangedElsewhere, here or in `writeFrom`, and is worked out again from what is on disk.
 */
export const fresh = async <T>(work: () => Promise<T>): Promise<T> => {
  for (let i = 0; i < 5; i++) {
    try { return await work() } catch (e) {
      // Loading waits for an edit that is being saved right now. One that cannot be saved is reported in the end.
      if (!(e instanceof ChangedElsewhere || (i < 4 && e instanceof PipelineError && e.code === 'unsaved-changes'))) throw e
      await useLedger.getState().load()
    }
  }
  throw new PipelineError('busy', 'The ledger keeps changing. Try again in a moment.')
}
/** One import, rollback or merge at a time. */
let line: Promise<unknown> = Promise.resolve()
export const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const again = () => fresh(work)
  const p = line.then(again, again)
  line = p.catch(() => undefined)
  return p
}
/** `base` is what the changes were worked out from. A write that fails leaves the ledger as it was. */
export const save = async (base: LedgerData, changes: Change[]) => {
  try {
    await useLedger.getState().writeFrom(base, changes)
  } catch (cause) {
    if (cause instanceof ChangedElsewhere) throw cause
    throw new PipelineError('not-saved', 'The changes could not be written to disk, so nothing was changed. Try again.', { cause })
  }
}
/** Reads from disk, then works on memory. Throws ChangedElsewhere if the ledger changed in between, so decisions never rest on old data. */
export const onCurrentData = async <T>(read: (data: LedgerData) => Promise<T>): Promise<{ data: LedgerData; read: T }> => {
  settled()
  const data = snapshot()
  const result = await read(data)
  if (!isCurrent(data)) throw new ChangedElsewhere()
  return { data, read: result }
}
