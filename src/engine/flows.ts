import type { Account, AccountKind, Cents, Transaction } from '@/core/types'
import { isDebt, isLiquid } from './ledger'

type Movement = Pick<Transaction, 'type' | 'amount' | 'accountId' | 'toAccountId'>
export type KindOf = (accountId: string | undefined) => AccountKind | undefined

/** Account kind by id, archived accounts included. */
export const kindLookup = (accounts: Pick<Account, 'id' | 'kind'>[]): KindOf => {
  const kinds = new Map(accounts.map((a) => [a.id, a.kind]))
  return (id) => (id ? kinds.get(id) : undefined)
}

/** Checking and cash: what can be spent today. Savings are liquid but not spendable. */
export const isSpendable = (kind: AccountKind | undefined) => kind === 'checking' || kind === 'cash'
const cashLike = (kind: AccountKind | undefined) => isLiquid(kind) || kind === 'credit'

/**
 * What a transaction or recurring item means for everyday money (checking and cash):
 * - `debtPayment`: a transfer to a credit card or loan. Users see it as a bill, but it is never an expense.
 * - `saving`: a transfer away from everyday money, to savings or to investments and other assets.
 * - `withdrawal`: money coming back to everyday money from savings, investments or other assets.
 * - `transfer`: a move within the same group, such as checking to cash.
 */
export type FlowClass = 'income' | 'expense' | 'debtPayment' | 'saving' | 'withdrawal' | 'transfer'

export const classifyFlow = (kindOf: KindOf, f: Pick<Transaction, 'type' | 'accountId' | 'toAccountId'>): FlowClass => {
  if (f.type !== 'transfer') return f.type
  const from = kindOf(f.accountId)
  const to = kindOf(f.toAccountId)
  if (isDebt(to)) return 'debtPayment'
  if ((isSpendable(to) && !isSpendable(from)) || (isLiquid(to) && !isLiquid(from))) return 'withdrawal'
  if ((isSpendable(from) && !isSpendable(to)) || (isLiquid(from) && !isLiquid(to))) return 'saving'
  return 'transfer'
}

/** Expenses and card or loan payments: what users plan as bills. */
export const isBill = (c: FlowClass) => c === 'expense' || c === 'debtPayment'

export interface LiquidFlow {
  kind: 'income' | 'expense' | 'debt' | 'transfer' | 'internal'
  /** Signed change in liquid cash (checking, savings and cash). A card payment counts in full. */
  amount: Cents
  /** Signed part of the change that happens in savings, so checking and cash change by amount − savings. */
  savings: Cents
  /** A payment from liquid cash to a credit card, which mostly pays for purchases that already lowered cash. */
  cardPayment: boolean
}

/**
 * How a recurring item or transaction moves liquid cash, or null when it does not.
 * Card purchases lower cash on the day they are made, as the forecast assumes.
 */
export const liquidFlow = (kindOf: KindOf, m: Movement): LiquidFlow | null => {
  const from = kindOf(m.accountId)
  if (m.type !== 'transfer') {
    if (!cashLike(from)) return null
    const amount = m.type === 'income' ? m.amount : -m.amount
    return { kind: m.type, amount, savings: from === 'savings' ? amount : 0, cardPayment: false }
  }
  const to = kindOf(m.toAccountId)
  if (!from || !to || m.accountId === m.toAccountId) return null
  const savings = (to === 'savings' ? m.amount : 0) - (from === 'savings' ? m.amount : 0)
  const flow = (kind: LiquidFlow['kind'], amount: Cents, cardPayment = false): LiquidFlow => ({ kind, amount, savings, cardPayment })
  if (isLiquid(from) && isLiquid(to)) return flow('internal', 0)
  if (isLiquid(from) && to === 'credit') return flow('debt', -m.amount, true)
  if (cashLike(from) && to === 'loan') return flow('debt', -m.amount)
  if (cashLike(from) && !cashLike(to)) return flow('transfer', -m.amount)
  if (isLiquid(to)) return flow('transfer', m.amount)
  return null
}
