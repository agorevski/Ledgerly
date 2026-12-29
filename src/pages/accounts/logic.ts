import { addDays, diffDays } from '@/core/dates'
import { decimalOf, parseNumber as parse } from '@/core/number'
import { del, put, useLedger, type Change } from '@/core/store'
import { knownBalanceId } from '@/data/opening'
import type { Account, AccountKind, Cents, ISODate, LedgerData, Recurring, Rule, ScenarioItem, Transaction } from '@/core/types'
import { isDebt, register, trackedFrom, type RegisterRow, type Step } from '@/engine'

const ledgerLocale = () => useLedger.getState().settings.locale
/** parseNumber from core, reading ambiguous separators as the ledger locale does. */
export const parseNumber = (input: string, locale = ledgerLocale()): number | null => parse(input, decimalOf(locale))

/** A number as text that parseNumber reads back unchanged, for filling in a field. */
export const numberText = (n: number, locale = ledgerLocale()): string => {
  const s = String(n)
  return (s.includes('e') ? n.toFixed(12).replace(/\.?0+$/, '') : s).replace('.', decimalOf(locale))
}

/** Days for short ranges, weeks up to two years or so, then months. */
export const stepFor = (from: ISODate, to: ISODate): Step => {
  const days = diffDays(from, to)
  return days <= 120 ? 'day' : days <= 800 ? 'week' : 'month'
}

/**
 * First date to chart and compare from: the close of the day before the range, so that the first day's
 * activity counts as change, but never before the accounts have any history.
 */
export const baseDate = (data: LedgerData, start: ISODate, end: ISODate, match: (a: Account) => boolean = () => true): ISODate => {
  const ids = new Set(data.accounts.filter(match).map((a) => a.id))
  let first = end
  const tracked = trackedFrom(data, match)
  if (tracked && tracked < first) first = tracked
  for (const t of data.transactions) if (t.date < first && (ids.has(t.accountId) || (t.toAccountId && ids.has(t.toAccountId)))) first = t.date
  const before = addDays(start, -1)
  return before > first ? before : first
}

/** What a typed balance means for the ledger: debts are typed as a positive amount owed. */
export const signed = (kind: AccountKind, typed: Cents): Cents => (isDebt(kind) && typed ? -typed : typed)

export const isTransfer = (t: { type: string; toAccountId?: string }) => t.type === 'transfer' && !!t.toAccountId

/** What the account dialog edits. Amounts are typed as shown, `null` when left empty. */
export interface AccountForm {
  kind: AccountKind
  name: string
  institution: string
  color: string
  opening: Cents | null
  date: ISODate
  apr: number | null
  minimum: Cents | null
  limit: Cents | null
  dueDay: number | null
  tax: NonNullable<Account['taxTreatment']> | ''
  notes: string
}

/** Every field of `base` the dialog does not edit is kept, so fields added later survive an edit. */
export const toAccount = (form: AccountForm, base: Account | undefined, fresh: { id: string; order: number }): Account => {
  const { kind } = form
  const debt = isDebt(kind)
  const row: Account = {
    ...base,
    id: base?.id ?? fresh.id, order: base?.order ?? fresh.order, archived: base?.archived ?? false,
    name: form.name.trim(), kind, institution: kind === 'cash' || kind === 'asset' ? '' : form.institution.trim(), color: form.color,
    openingBalance: signed(kind, form.opening ?? 0), openingDate: form.date,
    apr: (debt || kind === 'savings') && form.apr !== null ? form.apr : undefined,
    minPayment: debt && form.minimum ? form.minimum : undefined,
    dueDay: debt && form.dueDay !== null ? form.dueDay : undefined,
    creditLimit: kind === 'credit' && form.limit ? form.limit : undefined,
    taxTreatment: kind === 'investment' && form.tax ? form.tax : undefined,
    notes: form.notes.trim() || undefined,
  }
  for (const k of ['apr', 'minPayment', 'dueDay', 'creditLimit', 'taxTreatment', 'notes'] as const) if (row[k] === undefined) delete row[k]
  return row
}

/* Deleting */

export interface AccountUse {
  transactions: number
  /** How many of those are transfers to or from other accounts. */
  transfers: number
  recurring: number
  holdings: number
  /** Trades and other investment activity. */
  activity: number
  /** Balances and retirement details from statements. */
  records: number
  goals: number
  scenarios: number
}
export const accountUse = (data: LedgerData, id: string): AccountUse => {
  const uses = (r: { accountId: string; toAccountId?: string }) => r.accountId === id || r.toAccountId === id
  const held = new Set(data.holdings.filter((h) => h.accountId === id).map((h) => h.id))
  const txs = data.transactions.filter(uses)
  return {
    transactions: txs.length, transfers: txs.filter(isTransfer).length, recurring: data.recurring.filter(uses).length,
    holdings: held.size, activity: data.trades.filter((t) => held.has(t.holdingId)).length + data.activities.filter((a) => a.accountId === id).length,
    records: data.balanceSnapshots.filter((s) => s.accountId === id && s.id !== knownBalanceId(id)).length + data.retirementDetails.filter((r) => r.accountId === id).length,
    goals: data.goals.filter((g) => g.accountId === id).length,
    scenarios: data.scenarios.filter((s) => s.items.some((i) => i.kind === 'extra-debt' && i.accountId === id)).length,
  }
}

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
export const planDelete = (data: LedgerData, id: string, targetId?: string): Change[] => {
  const source = data.accounts.find((a) => a.id === id)
  if (!source) return []
  const target = data.accounts.find((a) => a.id === targetId)
  const changes: Change[] = [del('accounts', id)]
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
  for (const t of data.transactions) {
    if (!uses(t)) {
      if (detach(t) !== t) changes.push(put('transactions', detach(t)))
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
    if (target) changes.push(put('holdings', { ...h, accountId: target.id }))
    else {
      changes.push(del('holdings', h.id))
      for (const t of data.trades) if (t.holdingId === h.id) changes.push(del('trades', t.id))
    }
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

  for (const s of data.scenarios) {
    const items = s.items.flatMap((i): ScenarioItem[] => {
      if (i.kind === 'extra-debt' && i.accountId === id) return target && isDebt(target.kind) ? [{ ...i, accountId: target.id }] : []
      if (i.kind === 'cancel-subscriptions' && i.recurringIds.some((r) => goneRecurring.has(r))) {
        const recurringIds = i.recurringIds.filter((r) => !goneRecurring.has(r))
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
  return changes
}

/* Reconciling */

export interface ReconcileItem { row: RegisterRow; tx: Transaction; ticked: boolean }
export interface ReconcileState {
  /** Opening balance, items reconciled earlier, and investment activity, which has no status of their own. */
  base: Cents
  items: ReconcileItem[]
  cleared: Cents
  /** Statement balance minus cleared balance. Zero when everything matches. */
  difference: Cents
}

/**
 * Compares ticked items with a statement. Balances are signed, and for investments they are the cash part.
 * A transfer has one status shared by two accounts, so one that the other account reconciled is still offered
 * here until this account's own statements have reached its date.
 */
export const reconcile = (data: LedgerData, accountId: string, statement: { date: ISODate; ending: Cents }, ticks: Record<string, boolean>): ReconcileState => {
  const account = data.accounts.find((a) => a.id === accountId)
  let base = account && account.openingDate <= statement.date ? account.openingBalance : 0
  const items: ReconcileItem[] = []
  for (const row of register(data, accountId)) {
    if (row.date > statement.date) break
    const { tx } = row
    const settled = !tx || (tx.status === 'reconciled' && !(isTransfer(tx) && row.date > (account?.reconciledThrough ?? '')))
    if (settled) base += row.effect
    else items.push({ row, tx, ticked: ticks[tx.id] ?? tx.status !== 'pending' })
  }
  const cleared = items.reduce((s, i) => s + (i.ticked ? i.row.effect : 0), base)
  return { base, items, cleared, difference: statement.ending - cleared }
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
