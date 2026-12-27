import type { Transaction } from '@/core/types'
import { txEffect } from '@/engine'
import type { SourceValues } from './types'

/** What is left of a transfer when only one of its two accounts still has it. `from` is what that account's source said. */
export const oneSide = (t: Transaction, accountId: string, from: Partial<SourceValues> | undefined): Transaction => {
  const amount = txEffect(t, accountId)
  const { toAccountId: _t, classification: _c, ...rest } = t
  return {
    ...rest, type: amount > 0 ? 'income' : 'expense', amount: Math.abs(amount), accountId, classification: 'transfer',
    ...(from?.payee ? { payee: from.payee, ...(from.date ? { date: from.date } : {}) } : {}),
  }
}
