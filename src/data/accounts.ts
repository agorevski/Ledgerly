import { del, put, type Change } from '@/core/ledger'
import { plural } from '@/core/text'
import type { Account, ISODate, LedgerData, Recurring, Rule, ScenarioItem, Transaction } from '@/core/types'
import { isDebt, type ReconcileItem } from '@/engine'

/** A transfer with both sides in the ledger. */
const isTransfer = (t: { type: string; toAccountId?: string }) => t.type === 'transfer' && !!t.toAccountId

/** Accounts that can take over another account's history. An asset cannot, because its valuations set its value. */
export const moveTargets = (data: LedgerData, id: string): Account[] => {
  const source = data.accounts.find((a) => a.id === id)
  if (!source || source.kind === 'asset') return []
  const invested = data.holdings.some((h) => h.accountId === id) || data.activities.some((a) => a.accountId === id)
  return data.accounts.filter((a) => a.id !== id && !a.archived && a.kind !== 'asset' && (!invested || a.kind === 'investment'))
}

/** Rules limited to an account that goes away follow it, or go when it was their only one: without the limit they would apply everywhere. */
const rulesWithout = (rules: Rule[], id: string, targetId?: string): Change[] => rules.flatMap((r): Change[] => {
  const accountIds = r.when?.accountIds
  if (!accountIds?.includes(id)) return []
  const next = [...new Set(accountIds.flatMap((x) => (x !== id ? [x] : targetId ? [targetId] : [])))]
  return [next.length ? put('rules', { ...r, when: { ...r.when, accountIds: next } }) : del('rules', r.id)]
})

/**
 * Everything to change when an account is deleted, leaving no dangling references.
 * With a target, history moves there and the two balances are combined. Without one, history is deleted, and
 * transfers become plain income or expenses in the other account so that its balance stays the same.
 */
export const planDelete = (data: LedgerData, id: string, targetId?: string): { changes: Change[]; effects: string[] } => {
  const source = data.accounts.find((a) => a.id === id)
  if (!source) return { changes: [], effects: [] }
  const target = data.accounts.find((a) => a.id === targetId)
  const changes: Change[] = [del('accounts', id)]
  const effects: string[] = []
  const effect = (count: number | undefined, noun: string, action: string, many?: string) => {
    if (count) effects.push(`${plural(count, noun, many)} will ${action}.`)
  }
  const uses = (r: { accountId: string; toAccountId?: string }) => r.accountId === id || r.toAccountId === id
  const reassign = <T extends Transaction | Recurring>(r: T, to: string): T | null => {
    const next = { ...r, accountId: r.accountId === id ? to : r.accountId }
    if (r.toAccountId) next.toAccountId = r.toAccountId === id ? to : r.toAccountId
    return next.type === 'transfer' && next.accountId === next.toAccountId ? null : next
  }

  const goneRecurring = new Set<string>()
  for (const r of data.recurring) {
    if (!uses(r)) continue
    const next = target ? reassign(r, target.id) : null
    if (!next) goneRecurring.add(r.id)
    changes.push(next ? put('recurring', next) : del('recurring', r.id))
  }

  const detach = (t: Transaction): Transaction => {
    if (!t.recurringId || !goneRecurring.has(t.recurringId)) return t
    const { recurringId: _, ...rest } = t
    return rest
  }
  let detached = 0
  for (const t of data.transactions) {
    if (!uses(t)) {
      const next = detach(t)
      if (next !== t) {
        changes.push(put('transactions', next))
        detached++
      }
      continue
    }
    let next: Transaction | null = null
    if (target) {
      next = reassign(t, target.id)
      if (next && next.status === 'reconciled' && (t.accountId === id || next.type === 'transfer')) next.status = 'cleared'
    } else if (isTransfer(t)) {
      const { toAccountId, ...rest } = t
      next = t.accountId === id ? { ...rest, type: 'income', accountId: toAccountId! } : { ...rest, type: 'expense' }
    }
    changes.push(next ? put('transactions', detach(next)) : del('transactions', t.id))
  }

  for (const h of data.holdings) {
    if (h.accountId !== id) continue
    changes.push(target ? put('holdings', { ...h, accountId: target.id }) : del('holdings', h.id))
  }

  for (const a of data.activities) if (a.accountId === id) changes.push(target ? put('activities', { ...a, accountId: target.id }) : del('activities', a.id))
  for (const r of data.retirementDetails) if (r.accountId === id) changes.push(target ? put('retirementDetails', { ...r, accountId: target.id }) : del('retirementDetails', r.id))
  // A stated balance belongs to one account and would not match two accounts added together.
  for (const s of data.balanceSnapshots) if (s.accountId === id || s.accountId === targetId) changes.push(del('balanceSnapshots', s.id))
  for (const s of data.sourceAccounts) {
    if (s.accountId !== id) continue
    const { accountId: _, ...rest } = s
    changes.push(put('sourceAccounts', target ? { ...rest, accountId: target.id } : rest))
  }
  for (const b of data.importBatches) {
    if (b.accountIds.includes(id)) changes.push(put('importBatches', { ...b, accountIds: [...new Set(b.accountIds.flatMap((x) => (x !== id ? [x] : target ? [target.id] : [])))] }))
  }

  changes.push(...rulesWithout(data.rules, id, target?.id))

  for (const g of data.goals) {
    if (g.accountId !== id) continue
    const { accountId: _, ...rest } = g
    changes.push(put('goals', target ? { ...g, accountId: target.id } : rest))
  }

  let debtPayments = 0
  let cancellations = 0
  const moveDebt = target && isDebt(target.kind)
  for (const s of data.scenarios) {
    const items = s.items.flatMap((i): ScenarioItem[] => {
      if (i.kind === 'extra-debt' && i.accountId === id) {
        debtPayments++
        return moveDebt ? [{ ...i, accountId: target.id }] : []
      }
      if (i.kind === 'cancel-subscriptions' && i.recurringIds.some((r) => goneRecurring.has(r))) {
        const recurringIds = i.recurringIds.filter((r) => !goneRecurring.has(r))
        cancellations += i.recurringIds.length - recurringIds.length
        return recurringIds.length ? [{ ...i, recurringIds }] : []
      }
      return [i]
    })
    if (items.length !== s.items.length || items.some((x, i) => x !== s.items[i])) changes.push(put('scenarios', { ...s, items }))
  }

  if (target) {
    changes.push(put('accounts', {
      ...target,
      openingBalance: target.openingBalance + source.openingBalance,
      openingDate: source.openingBalance && source.openingDate < target.openingDate ? source.openingDate : target.openingDate,
    }))
  }
  const updated: Partial<Record<Change['table'], number>> = {}
  const deleted: Partial<Record<Change['table'], number>> = {}
  for (const { table, row } of changes) {
    const counts = row ? updated : deleted
    counts[table] = (counts[table] ?? 0) + 1
  }
  const linked = (updated.transactions ?? 0) - detached
  const history = target ? 'move' : 'be deleted'
  if (target) {
    effects.push('The two balances are added together. If both are the same real account, cancel and use “Merge with another account” instead.')
    effect(linked, 'transaction', 'move')
    effect(deleted.transactions, 'transfer between these accounts', 'be removed because the two sides cancel out', 'transfers between these accounts')
    effect(updated.recurring, 'recurring payment', 'move')
  } else {
    effect(deleted.transactions, 'transaction', 'be deleted')
    effect(linked, 'transfer', 'become uncategorized income or spending in the other account, so that its balance stays right')
  }
  effect(detached, 'transaction', 'be unlinked from a recurring payment')
  effect(deleted.recurring, 'recurring payment', 'be deleted')
  const affected = target ? updated : deleted
  effect(affected.holdings, 'holding', history)
  effect(affected.activities, 'investment entry', history, 'investment entries')
  effect(affected.retirementDetails, 'retirement record', history)
  effect(deleted.balanceSnapshots, 'stated balance', target ? 'be deleted because old balances do not describe the combined account' : 'be deleted')
  effect(updated.sourceAccounts, 'source account', target ? 'link to the new account' : 'be unlinked')
  effect(updated.importBatches, 'import record', target ? 'list the new account instead' : 'no longer list this account')
  effect(updated.goals, 'savings goal', target ? 'link to the new account' : 'be unlinked. The money saved is kept')
  effect(deleted.rules, 'rule', 'be deleted')
  effect(updated.rules, 'rule', target ? 'use the new account instead' : 'keep applying only to the remaining accounts')
  effect(debtPayments, 'extra debt payment', moveDebt ? 'move to the new account in saved scenarios' : 'be removed from saved scenarios')
  effect(cancellations, 'subscription cancellation', 'be removed from saved scenarios')
  return { changes, effects }
}

/** Marks ticked items reconciled and records the statement date. `openings` are the changes that keep a known balance as it was. */
export const finishReconcile = (account: Account, date: ISODate, items: ReconcileItem[], adjustment?: Transaction, openings: Change[] = []): Change[] => [
  ...items.flatMap(({ tx, ticked }) => {
    const status = ticked ? 'reconciled' : tx.status === 'reconciled' ? 'cleared' : tx.status
    return status === tx.status ? [] : [put('transactions', { ...tx, status })]
  }),
  ...(adjustment ? [put('transactions', adjustment)] : []),
  ...openings.filter((c) => c.table !== 'accounts'),
  put('accounts', { ...account, ...(openings.find((c) => c.table === 'accounts' && c.id === account.id)?.row as Account | undefined), reconciledThrough: account.reconciledThrough && account.reconciledThrough > date ? account.reconciledThrough : date }),
]
