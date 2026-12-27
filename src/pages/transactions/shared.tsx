import { useMemo } from 'react'
import { del, snapshot, useLedger } from '@/core/store'
import type { Account, Category, ISODate, Transaction, TxStatus } from '@/core/types'
import { openingChanges, planOpenings, type OpeningPlan } from '@/data/opening'
import { AccountIcon, CategoryIcon, confirm, type SelectOption } from '@/ui'
import type { Lookup } from './filters'

export const STATUS_LABEL: Record<TxStatus, string> = { pending: 'Pending', cleared: 'Cleared', reconciled: 'Reconciled' }
export const STATUS_OPTIONS = (Object.keys(STATUS_LABEL) as TxStatus[]).map((value) => ({ value, label: STATUS_LABEL[value] }))
export const TRANSFER_ICON = { icon: 'arrow-left-right', color: '#7d858c' }

export const count = (n: number, word = 'transaction') => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

export function useLookup(): Lookup {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  return useMemo(() => ({ accounts: new Map(accounts.map((a) => [a.id, a])), categories: new Map(categories.map((c) => [c.id, c])) }), [accounts, categories])
}

export const categoryOption = (c: Category, group?: string): SelectOption =>
  ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" />, group })
export const accountOption = (a: Account, group?: string): SelectOption =>
  ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" />, keywords: a.institution, group })

export const byOrder = (a: Account, b: Account) => a.order - b.order

/** Returns what was done to keep known balances, for the message. The shell reports a failed write. */
export const deleteTransactions = (label: string, list: Transaction[], today: ISODate): OpeningPlan[] => {
  const data = snapshot()
  const changes = list.map((before) => ({ before }))
  // Deleting never needs a choice: only a balance that was kept before is kept again.
  const plans = planOpenings(data, changes, today)
  useLedger.getState().commit(label, [...list.map((t) => del('transactions', t.id)), ...openingChanges(data, changes, plans)]).catch(() => undefined)
  return plans
}

/** Resolves true at once when nothing reconciled is involved. */
export const confirmReconciled = (n: number, total: number, verb: 'change' | 'delete'): Promise<boolean> =>
  n === 0 ? Promise.resolve(true) : confirm({
    title: verb === 'delete' ? 'Delete reconciled transactions?' : total === 1 ? 'Change a reconciled transaction?' : 'Change reconciled transactions?',
    message: `${total === 1 ? 'This transaction has' : n === total ? 'These transactions have' : `${n} of these ${total} transactions have`} been checked against a statement. Changing the amount, date or account means that statement may no longer match.`,
    confirmLabel: verb === 'delete' ? 'Delete anyway' : 'Change anyway', tone: verb === 'delete' ? 'danger' : 'default',
  })
