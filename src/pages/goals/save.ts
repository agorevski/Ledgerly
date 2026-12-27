import { useLedger, type Change } from '@/core/store'
import { toast, toastUndo } from '@/ui'

/** Commits one user action and offers Undo. */
export const save = (label: string, changes: Change[], message: string) => {
  const done = useLedger.getState().commit(label, changes)
  toastUndo(message)
  done.catch(() => toast({ id: 'history', tone: 'error', message: 'That change could not be saved on this device.' }))
}
