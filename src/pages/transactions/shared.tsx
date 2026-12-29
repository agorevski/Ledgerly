import { useMemo } from 'react'
import { del, snapshot, useLedger } from '@/core/store'
import type { ISODate, Transaction } from '@/core/types'
import { plural } from '@/core/text'
import { openingChanges, planOpenings, type OpeningPlan } from '@/data/opening'
import { confirm } from '@/ui'
import { save } from '@/app'
import type { Lookup } from './filters'

export const TRANSFER_ICON = { icon: 'arrow-left-right', color: '#7d858c' }

export const count = (n: number) => plural(n, 'transaction')

export function useLookup(): Lookup {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  return useMemo(() => ({ accounts: new Map(accounts.map((a) => [a.id, a])), categories: new Map(categories.map((c) => [c.id, c])) }), [accounts, categories])
}


/** `undo` words the message from what was done to keep known balances. */
export const deleteTransactions = (label: string, list: Transaction[], today: ISODate, undo: (plans: OpeningPlan[]) => string) => {
  const data = snapshot()
  const changes = list.map((before) => ({ before }))
  // Deleting never needs a choice: only a balance that was kept before is kept again.
  const plans = planOpenings(data, changes, today)
  save(label, [...list.map((t) => del('transactions', t.id)), ...openingChanges(data, changes, plans)], { undo: undo(plans) })
}

/** Resolves true at once when nothing reconciled is involved. */
export const confirmReconciled = (n: number, total: number, verb: 'change' | 'delete'): Promise<boolean> =>
  n === 0 ? Promise.resolve(true) : confirm({
    title: verb === 'delete' ? 'Delete reconciled transactions?' : total === 1 ? 'Change a reconciled transaction?' : 'Change reconciled transactions?',
    message: `${total === 1 ? 'This transaction has' : n === total ? 'These transactions have' : `${n} of these ${total} transactions have`} been checked against a statement. Changing the amount, date or account means that statement may no longer match.`,
    confirmLabel: verb === 'delete' ? 'Delete anyway' : 'Change anyway', tone: verb === 'delete' ? 'danger' : 'default',
  })
