import { addDays, daysInMonth } from '@/core/dates'
import type { Account, Activity, ActivityKind, Cents, ISODate, Split, Transaction } from '@/core/types'
import { dec } from '@/engine'
import type { SourceActivity, SourceTransaction } from '@/integrations/core'
import type { Classified, Classifier } from './classify'
import { same } from './equal'
import { cleanPayee, tidyText } from './text'
import type { Conflict, Edits, Reason, SourceValues } from './types'

export const isDate = (d: unknown): d is ISODate =>
  typeof d === 'string' && /^(19|20|21)\d\d-(0[1-9]|1[0-2])-\d\d$/.test(d) && Number(d.slice(8)) >= 1 && Number(d.slice(8)) <= daysInMonth(d.slice(0, 7))
export const isCents = (n: unknown): n is Cents => Number.isSafeInteger(n)

/** What is wrong with the values themselves, or null. */
export const problemOf = (t: SourceTransaction): string | null =>
  !isDate(t.date) ? 'The date is missing or not valid.' : !isCents(t.amount) ? 'The amount is missing or not valid.'
    : t.splits && t.splits.some((s) => !isCents(s.amount)) ? 'A split line has no valid amount.' : null
export const activityProblem = (a: SourceActivity): string | null =>
  !isDate(a.date) ? 'The date is missing or not valid.'
    : a.cash !== undefined && !isCents(a.cash) ? 'The amount is not valid.' : a.fee !== undefined && !isCents(a.fee) ? 'The fee is not valid.'
      : a.costBasis !== undefined && !isCents(a.costBasis) ? 'The cost is not valid.'
        : [a.quantity, a.price, a.ratio, a.multiplier].some((d) => d !== undefined && !dec(d)) ? 'The quantity, price or ratio is not a valid number.' : null

export const valuesOf = (t: SourceTransaction): SourceValues => {
  const memo = tidyText(t.memo)
  const check = tidyText(t.checkNumber, 30)
  return {
    date: t.date, amount: t.amount || 0, payee: cleanPayee(t.merchant, t.description),
    ...(t.pending ? { pending: true } : {}), ...(isDate(t.authorizedDate) && t.authorizedDate !== t.date ? { authorizedDate: t.authorizedDate } : {}),
    ...(check ? { checkNumber: check } : {}), ...(memo ? { memo } : {}),
  }
}

/** A row in our own terms. The category decides whether money in is income or a refund. */
export const buildTransaction = (t: SourceTransaction, v: SourceValues, account: Account, c: Classified, rules: Classifier, createId: () => string, transferTo?: string): Transaction => {
  const notes = v.memo ? [v.memo] : []
  const base = {
    id: createId(), date: v.date, payee: v.payee, tags: [], status: v.pending ? 'pending' as const : 'cleared' as const, createdAt: 0,
    ...(v.authorizedDate ? { authorizedDate: v.authorizedDate } : {}), ...(v.checkNumber ? { checkNumber: v.checkNumber } : {}), ...(c.classification ? { classification: c.classification } : {}),
  }
  const noted = () => (notes.length ? { notes: notes.join(' · ') } : {})
  if (transferTo) {
    const [from, to] = v.amount < 0 ? [account.id, transferTo] : [transferTo, account.id]
    return { ...base, type: 'transfer', amount: Math.abs(v.amount), accountId: from, toAccountId: to, ...noted() }
  }
  if (t.transferAccount) notes.push(`Transfer: ${tidyText(t.transferAccount, 60)}`)
  // A category from one of the user's rules replaces the file's split.
  const parts = c.source === 'rule' ? [] : (t.splits ?? []).map((s) => ({ ...s, found: rules.named(s.category) }))
  const kind = parts[0]?.found?.kind
  if (parts.length > 1 && kind && parts.every((p) => p.found?.kind === kind) && parts.reduce((n, p) => n + p.amount, 0) === v.amount) {
    const sign = kind === 'income' ? 1 : -1
    const splits = parts.map((p): Split => ({ id: createId(), categoryId: p.found!.id, amount: sign * p.amount || 0, ...(p.note ? { note: tidyText(p.note) } : {}) }))
    return { ...base, type: kind, amount: sign * v.amount || 0, accountId: account.id, splits, ...noted() }
  }
  if (parts.length) notes.push(`Split: ${parts.map((p) => `${tidyText(p.category) || 'Uncategorized'} ${(p.amount / 100).toFixed(2)}`).join(', ')}`)
  const category = rules.category(c.categoryId)
  const type = category?.kind ?? (v.amount > 0 ? 'income' : 'expense')
  return { ...base, type, amount: (type === 'income' ? v.amount : -v.amount) || 0, accountId: account.id, ...(category ? { categoryId: category.id } : {}), ...noted() }
}

/** Dividends, interest, fees and contributions inside an investment account are investment activity, never both kinds of record. */
export const asActivity = (v: SourceValues, classification: string | undefined): ActivityKind | undefined =>
  classification === 'dividend' || classification === 'interest' || classification === 'fee' ? classification
    : classification === 'contribution' && v.amount > 0 ? 'contribution' : classification === 'distribution' && v.amount < 0 ? 'distribution' : undefined

/* Updates */

/** The fields of a ledger row that a changed source value touches. Amount carries its direction. */
export const sourceFields = (row: Transaction, accountId: string, before: SourceValues, after: SourceValues): Partial<Transaction> => {
  const next: Partial<Transaction> = {}
  if (before.date !== after.date) next.date = after.date
  if (before.payee !== after.payee) next.payee = after.payee
  if (before.authorizedDate !== after.authorizedDate) next.authorizedDate = after.authorizedDate
  if (before.checkNumber !== after.checkNumber) next.checkNumber = after.checkNumber
  if (before.memo !== after.memo) next.notes = after.memo
  if (!!before.pending !== !!after.pending) next.status = after.pending ? 'pending' : 'cleared'
  if (before.amount !== after.amount) {
    if (row.type === 'transfer') {
      const inward = row.toAccountId === accountId
      if (inward === after.amount > 0) next.amount = Math.abs(after.amount)
      else Object.assign(next, { amount: Math.abs(after.amount), accountId: row.toAccountId, toAccountId: row.accountId })
    } else if (row.categoryId || row.splits?.length || Math.sign(before.amount) === Math.sign(after.amount)) next.amount = (row.type === 'income' ? after.amount : -after.amount) || 0
    else Object.assign(next, { type: after.amount > 0 ? 'income' : 'expense', amount: Math.abs(after.amount) })
  }
  return next
}

const MONEY = ['type', 'amount', 'accountId', 'toAccountId']
export interface Merged<T> { row: T; base: T; conflicts: Conflict[] }
/**
 * Applies source changes to a row, except where the user changed the same field: that stays and is reported.
 * `base` is what the pipeline would have written, kept so that the user's edits are still recognised next time.
 */
export const mergeRow = <T extends { id: string }>(row: T, base: T | undefined, next: Partial<T>, chosen: string[] = [], locked: string[] = []): Merged<T> => {
  const out = { ...row }
  const applied = { ...(base ?? row) }
  const conflicts: Conflict[] = []
  const keys = Object.keys(next) as (keyof T & string)[]
  const clash = (k: keyof T & string) => (locked.includes(k) || chosen.includes(k) || (base !== undefined && !same(row[k], base[k]))) && !same(row[k], next[k])
  // Amount and direction only make sense together.
  const money = keys.some((k) => MONEY.includes(k) && clash(k))
  for (const k of keys) {
    if (money && MONEY.includes(k) ? !same(row[k], next[k]) : clash(k)) conflicts.push({ targetId: row.id, field: k, yours: row[k], theirs: next[k] })
    else set(out, k, next[k])
    set(applied, k, next[k])
  }
  return { row: out, base: applied, conflicts }
}
const set = <T, K extends keyof T>(o: T, k: K, v: T[K] | undefined) => {
  if (v === undefined) delete o[k]
  else o[k] = v
}

export const applyEdits = (row: Transaction, e: Edits | undefined, accountId: string, rules: Classifier): Transaction => {
  if (!e) return row
  const signed = row.type === 'transfer' ? (row.toAccountId === accountId ? row.amount : -row.amount) : row.type === 'income' ? row.amount : -row.amount
  const next: Transaction = {
    ...row, ...(e.payee !== undefined ? { payee: tidyText(e.payee) || row.payee } : {}), ...(isDate(e.date) ? { date: e.date } : {}),
    ...(e.notes !== undefined ? { notes: e.notes } : {}), ...(e.tags ? { tags: e.tags } : {}), ...(e.classification ? { classification: e.classification } : {}),
  }
  if (e.transferAccountId && e.transferAccountId !== accountId) {
    const { categoryId: _c, splits: _s, ...rest } = next
    const [from, to] = signed < 0 ? [accountId, e.transferAccountId] : [e.transferAccountId, accountId]
    return { ...rest, type: 'transfer', amount: Math.abs(signed), accountId: from, toAccountId: to }
  }
  if (e.categoryId !== undefined || (e.transferAccountId === null && row.type === 'transfer')) {
    const { categoryId: _c, splits: _s, toAccountId: _t, ...rest } = next
    const category = rules.category(e.categoryId ?? undefined)
    const type = category?.kind ?? (signed > 0 ? 'income' : 'expense')
    return { ...rest, type, amount: (type === 'income' ? signed : -signed) || 0, accountId, ...(category ? { categoryId: category.id } : {}) }
  }
  return next
}

export const buildActivity = (a: SourceActivity, accountId: string, cash: Cents, holdingId: string | undefined, id: string): Activity => {
  const signed = dec(a.quantity)
  const q = signed?.abs()
  const direction = a.kind === 'merger' || a.kind === 'spin-off' || a.kind === 'split' ? a.direction ?? (signed?.isNegative() && !signed.isZero() ? 'out' as const : undefined) : undefined
  // Options are quoted per share but held per contract.
  const price = dec(a.price)?.times(dec(a.multiplier) ?? 1)
  const gain = a.capitalGain && `${a.capitalGain === 'unspecified' ? '' : `${a.capitalGain}-term `}capital gain`
  const description = [tidyText(a.description), gain && !/capital gain/i.test(a.description ?? '') ? gain : ''].filter(Boolean).join(' · ')
  return {
    id, accountId, date: a.date, kind: a.kind, fee: Math.abs(a.fee ?? 0), cash: cash || 0, createdAt: 0,
    ...(holdingId ? { holdingId } : {}), ...(isDate(a.settlementDate) ? { settlementDate: a.settlementDate } : {}),
    ...(q && !q.isZero() ? { quantity: q.toFixed() } : {}), ...(direction ? { direction } : {}), ...(price ? { price: price.toFixed() } : {}),
    ...(dec(a.ratio) ? { ratio: dec(a.ratio)!.toFixed() } : {}), ...(a.costBasis !== undefined ? { costBasis: a.costBasis } : {}),
    ...(a.contribution ? { contribution: a.contribution } : {}), ...(description ? { description } : {}),
  }
}

const INWARD: ActivityKind[] = ['buy', 'reinvest', 'transfer-in', 'contribution', 'spin-off']
/** Why it is not certain which way the shares of a source's row moved, or null. Nothing may add or remove shares on a guess. */
export const directionDoubt = (a: SourceActivity, row: Activity): string | null => {
  const q = dec(a.quantity)
  if (row.kind === 'merger' && a.security && !row.direction && !row.ratio && row.costBasis === undefined) return 'The source does not say whether these shares came in or went out.'
  if (row.kind === 'split' && row.quantity && !row.ratio && !row.direction) return 'The source does not say whether the split added or removed shares.'
  if (INWARD.includes(row.kind) && (row.direction === 'out' || (q?.isNegative() && !q.isZero()))) return 'This kind of activity adds shares, but the source says that shares went out.'
  return null
}

/** A stated opening balance is what was there before the day began, so it is filed under the day before. */
export const balanceDate = (b: { date: ISODate; role: 'opening' | 'closing' | 'current' }) => (b.role === 'opening' ? addDays(b.date, -1) : b.date)

const MESSAGES: Record<Reason, string> = {
  'same-id': 'Already imported.', 'same-row': 'Already imported.', 'same-entry': 'You already entered this.', 'transfer-side': 'The other side of a transfer you already have.',
  'pending-posted': 'This looks like the final version of a pending entry.', superseded: 'A newer version of this row is in the same data.', deleted: 'You deleted this after it was imported.',
  declined: 'You chose not to import this before.', waiting: 'Already waiting for your review.', possible: 'This may be the same as an entry you already have.',
  'new-id': 'Identical to an imported row, but the source gives it a different reference.', 'repeated-id': 'Two rows in this file share one reference.',
  'amount-changed': 'The source used this reference before with a different amount.', 'two-sources': 'Another source in this import has the same row.', uncertain: 'The source could not be read with certainty.',
  future: 'The date is more than a week away.', 'ignored-account': 'You chose not to import this account.', 'missing-cash': 'The source does not state the effect on cash.',
  sweep: 'This only moves money between cash and a cash fund.', invalid: 'This row is not valid.', currency: 'The currency is different from the account’s.', 'wrong-account': 'This kind of record does not belong in this type of account.',
  edited: 'You changed this entry, so it was not removed.', reconciled: 'This entry is reconciled, so it was not removed.', linked: 'Another source also has this entry, so it was not removed.',
  direction: 'It is not certain whether these shares came in or went out.',
  'unknown-id': 'The source removed something that was never imported.', 'balance-conflict': 'A different balance is already recorded for this day.',
}
export const messageOf = (reason: Reason) => MESSAGES[reason]
