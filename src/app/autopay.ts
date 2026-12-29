import { put, snapshot, useLedger } from '@/core/store'
import type { ISODate } from '@/core/types'
import { unattendedOpenings } from '@/data/opening'
import { autopayDue } from '@/engine'

/**
 * Posts autopay items due on or before today and returns how many were posted.
 * Safe to repeat: posting advances nextDate, and occurrences have fixed transaction ids.
 */
export const postDueAutopay = async (today: ISODate): Promise<number> => {
  const data = snapshot()
  const { transactions, recurring } = autopayDue(data, today)
  await useLedger.getState().commit(
    'Post autopay items',
    [...transactions.map((t) => put('transactions', t)), ...recurring.map((r) => put('recurring', r)), ...unattendedOpenings(data, transactions, today)],
    { undoable: false },
  )
  return transactions.length
}
