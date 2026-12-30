import { todayISO } from '@/core/dates'
import { del, snapshot } from '@/core/store'
import { plural } from '@/core/text'
import { openingChanges, openingResult, planOpenings, sentences } from '@/data/opening'
import { confirm } from '@/ui'
import { save } from './save'

export const confirmReconciled = (n: number, total: number, verb: 'change' | 'delete'): Promise<boolean> =>
  n === 0 ? Promise.resolve(true) : confirm({
    title: verb === 'delete' ? 'Delete reconciled transactions?' : total === 1 ? 'Change a reconciled transaction?' : 'Change reconciled transactions?',
    message: `${total === 1 ? 'This transaction has' : n === total ? 'These transactions have' : `${n} of these ${total} transactions have`} been checked against a statement. Changing the amount, date or account means that statement may no longer match.`,
    confirmLabel: verb === 'delete' ? 'Delete anyway' : 'Change anyway', tone: verb === 'delete' ? 'danger' : 'default',
  })

/** True once the edit is submitted; save handles persistence and the Undo notification. */
export const deleteTransactions = async (ids: string[], mode: 'single' | 'bulk' | 'duplicate' = 'single') => {
  const wanted = new Set(ids)
  const { transactions } = snapshot()
  const rows = transactions.filter((t) => wanted.has(t.id))
  if (!rows.length || (mode === 'duplicate' && rows.some((t) => t.type === 'transfer'))) return false
  const count = plural(rows.length, 'transaction')
  const reconciled = rows.filter((t) => t.status === 'reconciled').length
  if (reconciled) {
    if (!(await confirmReconciled(reconciled, rows.length, 'delete'))) return false
  } else if (mode === 'bulk' && !(await confirm({ title: `Delete ${count}?`, message: 'You can undo this afterwards.', confirmLabel: 'Delete', tone: 'danger' }))) return false

  const data = snapshot()
  // Do not delete a replacement row if the ledger changed during confirmation.
  if (transactions !== data.transactions) {
    const current = new Set(data.transactions)
    if (rows.some((t) => !current.has(t))) return false
  }
  const changes = rows.map((before) => ({ before }))
  const plans = planOpenings(data, changes, todayISO())
  const label = mode === 'duplicate' ? 'Delete duplicate transactions' : mode === 'bulk' ? 'Delete transactions' : 'Delete transaction'
  void save(label, [...rows.map((t) => del('transactions', t.id)), ...openingChanges(data, changes, plans)],
    { undo: sentences(`${mode === 'single' ? 'Transaction' : count} deleted`, openingResult(plans)) })
  return true
}
