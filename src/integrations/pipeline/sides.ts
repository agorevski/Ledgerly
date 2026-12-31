import type { SourceRecord, Transaction } from '@/core/types'
import { txEffect } from '@/engine'
import { entryOf, isTxValues } from './applied'
import type { KnownRows } from './known'
import type { SourceValues } from './types'
import type { Work } from './work'

/** What is left of a transfer when only one of its two accounts still has it. `from` is what that account's source said. */
export const oneSide = (t: Transaction, accountId: string, from: Partial<SourceValues> | undefined): Transaction => {
  const amount = txEffect(t, accountId)
  const { toAccountId: _t, classification: _c, ...rest } = t
  return {
    ...rest, type: amount > 0 ? 'income' : 'expense', amount: Math.abs(amount), accountId, classification: 'transfer',
    ...(from?.payee ? { payee: from.payee, ...(from.date ? { date: from.date } : {}) } : {}),
  }
}

export interface OtherSide { accountId: string; records: SourceRecord[] }
/**
 * The two sides of a transfer come from different accounts. When one source changes or withdraws its side, the other
 * side still happened, so it stays as an entry of its own account. Undefined when no other source has it.
 */
export const otherSide = (work: Work, known: KnownRows, t: Transaction, accountId: string): OtherSide | undefined => {
  if (t.type !== 'transfer' || !t.toAccountId) return undefined
  const other = t.accountId === accountId ? t.toAccountId : t.accountId
  const feeds = new Set(work.all('sourceAccounts').filter((s) => s.accountId === accountId).map((s) => s.id))
  const records = (known.byTarget.get(t.id) ?? []).filter((r) => r.outcome !== 'review' && !feeds.has(r.sourceAccountId ?? ''))
  return records.length ? { accountId: other, records } : undefined
}
/** Leaves only the other side of a transfer. */
export const detach = (work: Work, t: Transaction, side: OtherSide) => {
  const from = side.records.map((r) => entryOf(r)?.source).findLast(isTxValues)
  const row = oneSide(t, side.accountId, from)
  work.put('transactions', row)
  // The pipeline did this, so it must not look like an edit by the user.
  for (const r of side.records) { const e = entryOf(r); if (e?.row) work.changeRecord(r, { ...r, applied: { ...e, row } }) }
}
