import { del, put, type Change } from '@/core/ledger'
import type { Category, LedgerData } from '@/core/types'
import { ruleKey } from '@/integrations/pipeline/classify'

const expense = (id: string, name: string, icon: string, color: string): Category => ({ id, name, kind: 'expense', icon, color })
const income = (id: string, name: string, icon: string, color: string): Category => ({ id, name, kind: 'income', icon, color })

/** Ids are stable: backups, sample data and rules refer to them. */
const DEFAULTS: readonly Category[] = [
  expense('housing', 'Housing', 'house', '#3b74d8'),
  expense('groceries', 'Groceries', 'shopping-basket', '#109c6c'),
  expense('dining', 'Dining', 'utensils', '#d67b2a'),
  expense('utilities', 'Utilities', 'zap', '#b98d14'),
  expense('transport', 'Transport', 'car', '#1b95a8'),
  expense('shopping', 'Shopping', 'shopping-bag', '#d4557d'),
  expense('subscriptions', 'Subscriptions', 'repeat', '#8a5fd3'),
  expense('entertainment', 'Entertainment', 'clapperboard', '#c653b5'),
  expense('health', 'Health', 'heart-pulse', '#d9534f'),
  expense('insurance', 'Insurance', 'shield', '#5b7fa6'),
  expense('travel', 'Travel', 'plane', '#2f8fd0'),
  expense('personal', 'Personal care', 'sparkles', '#a8709a'),
  expense('pets', 'Pets', 'paw-print', '#a9743f'),
  expense('gifts', 'Gifts & donations', 'gift', '#e0685a'),
  expense('education', 'Education', 'graduation-cap', '#6673d6'),
  expense('interest-fees', 'Interest & fees', 'landmark', '#7d8590'),
  expense('taxes', 'Taxes', 'receipt', '#8f7f5c'),
  expense('other', 'Other', 'ellipsis', '#88868f'),
  income('salary', 'Salary', 'briefcase', '#109c6c'),
  income('freelance', 'Freelance', 'laptop', '#3b8fc4'),
  income('interest-income', 'Interest', 'percent', '#b98d14'),
  income('dividends', 'Dividends', 'trending-up', '#8a5fd3'),
  income('other-income', 'Other income', 'circle-dollar-sign', '#6b9440'),
]

export const defaultCategories = (): Category[] => DEFAULTS.map((c) => ({ ...c }))

/** Moves everything from one category to another and deletes the first, as one batch. */
export const mergeCategory = (data: LedgerData, from: string, to: string): Change[] => {
  const out: Change[] = []
  for (const t of data.transactions) {
    const inSplits = t.splits?.some((s) => s.categoryId === from)
    if (t.categoryId !== from && !inSplits) continue
    out.push(put('transactions', {
      ...t, ...(t.categoryId === from ? { categoryId: to } : {}),
      ...(inSplits ? { splits: t.splits!.map((s) => (s.categoryId === from ? { ...s, categoryId: to } : s)) } : {}),
    }))
  }
  for (const r of data.recurring) if (r.categoryId === from) out.push(put('recurring', { ...r, categoryId: to }))
  let target = data.budgets.find((b) => b.categoryId === to)
  for (const b of data.budgets.filter((x) => x.categoryId === from)) {
    if (!target) out.push(put('budgets', (target = { ...b, categoryId: to })))
    else {
      if (target.period === b.period) out.push(put('budgets', (target = { ...target, amount: target.amount + b.amount })))
      out.push(del('budgets', b.id))
    }
  }
  const kept = new Set(data.rules.filter((r) => r.categoryId === to).map((r) => ruleKey(r)))
  for (const r of data.rules) {
    if (r.categoryId !== from) continue
    out.push(kept.has(ruleKey(r)) ? del('rules', r.id) : put('rules', { ...r, categoryId: to }))
    kept.add(ruleKey(r))
  }
  out.push(del('categories', from))
  return out
}
