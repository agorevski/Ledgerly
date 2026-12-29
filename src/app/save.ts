import { InvalidRows, useLedger, type Change } from '@/core/store'
import { toast, toastUndo } from '@/ui'

/**
 * Commits one user edit. Once it is stored, `undo` is shown with an Undo button. A failed write is reported, and the
 * shell keeps retrying it.
 */
export const save = (label: string, changes: Change[], opts: { undo?: string } = {}): Promise<void> => {
  const s = useLedger.getState()
  const before = s.past.at(-1)
  const done = s.commit(label, changes)
  const after = useLedger.getState().past.at(-1)
  const batch = after !== before ? after : undefined
  return done.then(
    () => {
      const { undo } = opts
      if (!undo) return
      if (!batch) toast({ id: 'history', message: undo })
      // A newer edit shows its own message.
      else if (useLedger.getState().past.at(-1) === batch) toastUndo(undo)
    },
    (e) => {
      toast({ id: 'history', tone: 'error', message: e instanceof InvalidRows ? `That change was not saved. ${e.message}` : 'That change could not be saved on this device.' })
    },
  )
}
