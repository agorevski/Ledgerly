import { put, snapshot, useLedger } from '@/core/store'
import type { ISODate, LedgerData } from '@/core/types'
import { unattendedOpenings } from '@/data/opening'
import { autopayDue, notifications } from '@/engine'
import type { Tone } from '@/ui'

export interface AppNotification {
  /** Stable per occurrence, e.g. "bill:<recurringId>:<date>". Dismissed ids are kept in settings.dismissed. */
  id: string
  title: string
  body?: string
  /** Key into the icon registry. */
  icon: string
  tone: Tone
  /** Hash to open on click, from href(). */
  href?: string
}

const TONES = { critical: 'negative', warning: 'warning', positive: 'positive', neutral: 'info' } as const
const ICONS: Record<string, string> = { overdue: 'triangle-alert', due: 'calendar', budget: 'piggy-bank', low: 'wallet', backup: 'download', reminder: 'bell' }

/** Pure. Most urgent first. The shell removes dismissed ids. */
export const getNotifications = (data: LedgerData, today: ISODate): AppNotification[] =>
  notifications(data, today).map((n) => ({
    id: n.id, title: n.title, body: n.body, tone: TONES[n.tone], icon: ICONS[n.id.split(/[:-]/)[0]] ?? 'bell', href: n.route,
  }))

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
