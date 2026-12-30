import { addDays, fmtDate, todayISO } from '@/core/dates'
import { del, put, snapshot, useLedger, type Change } from '@/core/store'
import type { ISODate, LedgerData, Recurring, Reminder, Transaction } from '@/core/types'
import { openingChanges, planOpenings, unattendedOpenings, type OpeningChoices } from '@/data/opening'
import { autopayDue, postOccurrence, realign, skipNext, suggestionKey, type Suggestion } from '@/engine'
import { toast } from '@/ui'
import { save } from './save'

const find = (id: string) => useLedger.getState().recurring.find((r) => r.id === id)

/**
 * After one completes, the next item slides under the pointer. Ignoring the second half of a
 * double click keeps it from paying or skipping something else.
 */
let lastAction = 0
const tooSoon = () => {
  const now = performance.now()
  if (now - lastAction < 600) return true
  lastAction = now
  return false
}

/** Paid items are dated on their due date, or today when paid ahead. */
export const defaultPaidDate = (due: ISODate, today: ISODate = todayISO()) => (due < today ? due : today)

export const completeOccurrence = (id: string, due: ISODate, overrides: Partial<Pick<Transaction, 'amount' | 'date' | 'accountId'>> = {}): boolean => {
  if (tooSoon()) return false
  const r = find(id)
  // Reads the store at click time, so a repeated click finds the occurrence already posted.
  const posted = r && postOccurrence(snapshot(), r, due, { date: defaultPaidDate(due), status: 'cleared', ...overrides })
  if (!posted) {
    toast({ message: 'That one is already recorded.', tone: 'info' })
    return false
  }
  save(`Record ${r.name}`, [put('transactions', { ...posted.transaction, createdAt: Date.now() }), put('recurring', posted.recurring), ...unattendedOpenings(snapshot(), [posted.transaction], todayISO())],
    { undo: r.type === 'income' ? `${r.name} received` : `${r.name} marked paid` })
  return true
}

export const skipOccurrence = (id: string) => {
  if (tooSoon()) return
  const r = find(id)
  if (!r) return
  const next = skipNext(snapshot(), r)
  save(`Skip ${r.name}`, [put('recurring', next)], { undo: next.endDate && next.nextDate > next.endDate ? `${r.name} skipped. That was the last one.` : `Skipped. ${r.name} is next due ${fmtDate(next.nextDate)}.` })
}

/** The rows to save for an item, including anything autopay should already have posted. */
const recurringChanges = (data: LedgerData, r: Recurring, today: ISODate) => {
  const { transactions, recurring } = autopayDue({ ...data, recurring: [r] }, today)
  const item = recurring[0] ?? r
  return { transactions, nextDate: item.nextDate, changes: [...transactions.map((t) => put('transactions', t)), put('recurring', item)] }
}

const withAutopay = (data: LedgerData, r: Recurring, today: ISODate) => {
  const { changes, transactions } = recurringChanges(data, r, today)
  return { changes: [...changes, ...unattendedOpenings(data, transactions, today)], posted: transactions.length }
}

/** The first transaction and any catch-up payments share one opening decision per account. */
export const planTransaction = (data: LedgerData, today: ISODate, before: Transaction | undefined, row: Transaction, item?: Recurring) => {
  const after = item ? { ...row, recurringId: item.id } : row
  const series = item && recurringChanges(data, item, today)
  const entries = [{ before, after }, ...(series?.transactions ?? []).map((after) => ({ after }))]
  const plans = planOpenings(data, entries, today)
  return {
    plans, posted: series?.transactions.length ?? 0, nextDate: series?.nextDate,
    changes: (choices: OpeningChoices) => [put('transactions', after), ...(series?.changes ?? []), ...openingChanges(data, entries, plans, choices)],
  }
}

export const saveRecurring = (r: Recurring, isNew: boolean, linkIds: string[] = []) => {
  const data = snapshot()
  const linked = new Set(linkIds)
  const links = data.transactions.filter((t) => linked.has(t.id) && !t.recurringId).map((t) => ({ ...t, recurringId: r.id }))
  const byId = new Map(links.map((t) => [t.id, t]))
  const merged = { ...data, transactions: data.transactions.map((t) => byId.get(t.id) ?? t) }
  const { changes, posted } = withAutopay(merged, realign(merged, r, r.nextDate), todayISO())
  save(isNew ? `Add ${r.name}` : `Edit ${r.name}`, [...links.map((t) => put('transactions', t)), ...changes],
    { undo: `${r.name} ${isNew ? 'added' : 'saved'}${posted ? `, ${posted} earlier ${posted === 1 ? 'payment' : 'payments'} posted` : ''}` })
}

export const pauseRecurring = (id: string) => {
  const r = find(id)
  if (r) save(`Pause ${r.name}`, [put('recurring', { ...r, paused: true })], { undo: `${r.name} paused` })
}

/** Picks up from today. Dates that passed while paused are not owed. Also restarts an ended item. */
export const resumeRecurring = (id: string) => {
  const r = find(id)
  if (!r) return
  const today = todayISO()
  const data = snapshot()
  const active: Recurring = { ...r, paused: false }
  if (active.endDate && active.endDate < today) delete active.endDate
  let next = realign(data, active, active.nextDate > today ? active.nextDate : today)
  if (next.endDate && next.nextDate > next.endDate) {
    delete next.endDate
    next = realign(data, next, next.nextDate)
  }
  save(`Resume ${r.name}`, withAutopay(data, next, today).changes, { undo: `${r.name} resumed. Next due ${fmtDate(next.nextDate)}.` })
}

/** Nothing outstanding is left: the series stops the day before its next date. */
export const endRecurring = (id: string) => {
  const r = find(id)
  if (r) save(`End ${r.name}`, [put('recurring', { ...r, paused: false, endDate: addDays(r.nextDate, -1) })], { undo: `${r.name} ended` })
}

/** Past transactions stay, without their link. Scenarios stop referring to the item. */
export const deleteChanges = (data: LedgerData, r: Recurring): Change[] => [
  del('recurring', r.id),
  ...data.transactions.filter((t) => t.recurringId === r.id).map(({ recurringId: _, ...t }) => put('transactions', t)),
  ...data.scenarios
    .filter((s) => s.items.some((i) => i.kind === 'cancel-subscriptions' && i.recurringIds.includes(r.id)))
    .map((s) => put('scenarios', {
      ...s, items: s.items.map((i) => (i.kind === 'cancel-subscriptions' ? { ...i, recurringIds: i.recurringIds.filter((x) => x !== r.id) } : i)),
    })),
  // Otherwise its unlinked history would be suggested again straight away.
  put('settings', { ...data.settings, dismissed: [...new Set([...data.settings.dismissed, suggestionKey({ ...r, payee: r.name })])] }),
]
export const deleteRecurring = (id: string) => {
  const r = find(id)
  if (r) save(`Delete ${r.name}`, deleteChanges(snapshot(), r), { undo: `${r.name} deleted` })
}

const setDismissed = (label: string, message: string, change: (list: string[]) => string[]) => {
  const { settings } = useLedger.getState()
  save(label, [put('settings', { ...settings, dismissed: change(settings.dismissed) })], { undo: message })
}
export const ignoreSuggestion = (s: Suggestion) => setDismissed('Ignore suggestion', `${s.recurring.name} ignored`, (l) => [...new Set([...l, s.key])])
export const restoreSuggestions = (keys: string[]) =>
  setDismissed('Show ignored suggestions', 'Ignored suggestions are back', (l) => l.filter((k) => !keys.includes(k)))

export const saveReminder = (r: Reminder, isNew: boolean) => save(isNew ? 'Add reminder' : 'Edit reminder', [put('reminders', r)], { undo: isNew ? 'Reminder added' : 'Reminder saved' })
export const deleteReminder = (id: string) => save('Delete reminder', [del('reminders', id)], { undo: 'Reminder deleted' })
export const setReminderDone = (id: string, done: boolean) => {
  if (done && tooSoon()) return
  const r = useLedger.getState().reminders.find((x) => x.id === id)
  if (r && r.done !== done) save(done ? 'Complete reminder' : 'Reopen reminder', [put('reminders', { ...r, done })], { undo: done ? 'Reminder completed' : 'Reminder reopened' })
}
