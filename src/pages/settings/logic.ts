import { del, put, TABLES, type Change } from '@/core/store'
import type { Category, ColdTable, LedgerData, Rule, Transaction } from '@/core/types'

export interface Usage { transactions: number; budgets: number; recurring: number; rules: number }
const NONE: Usage = { transactions: 0, budgets: 0, recurring: 0, rules: 0 }

/** Rows that refer to each category. A split transaction counts once per category. */
export const categoryUsage = (data: Pick<LedgerData, 'transactions' | 'budgets' | 'recurring' | 'rules'>): Map<string, Usage> => {
  const map = new Map<string, Usage>()
  const add = (id: string | undefined, key: keyof Usage) => {
    if (!id) return
    const u = map.get(id) ?? { ...NONE }
    u[key]++
    map.set(id, u)
  }
  for (const t of data.transactions) for (const id of new Set([t.categoryId, ...(t.splits ?? []).map((s) => s.categoryId)])) add(id, 'transactions')
  for (const b of data.budgets) add(b.categoryId, 'budgets')
  for (const r of data.recurring) add(r.categoryId, 'recurring')
  for (const r of data.rules) add(r.categoryId, 'rules')
  return map
}
export const usageOf = (map: Map<string, Usage>, id: string) => map.get(id) ?? NONE
export const isUsed = (u: Usage) => u.transactions + u.budgets + u.recurring + u.rules > 0
export const usageText = (u: Usage) => {
  const parts = ([['transactions', 'transaction', 'transactions'], ['budgets', 'budget', 'budgets'], ['recurring', 'recurring payment', 'recurring payments'], ['rules', 'payee rule', 'payee rules']] as const)
    .filter(([k]) => u[k]).map(([k, one, many]) => `${u[k].toLocaleString('en-US')} ${u[k] === 1 ? one : many}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}

export type BudgetOutcome = 'none' | 'moved' | 'added' | 'removed'
/** What happens to the source's budget: moved over, added to one with the same period, or dropped for one with another period. */
export const budgetOutcome = (data: Pick<LedgerData, 'budgets'>, from: string, to: string): BudgetOutcome => {
  const source = data.budgets.find((b) => b.categoryId === from)
  const target = data.budgets.find((b) => b.categoryId === to)
  return !source ? 'none' : !target ? 'moved' : source.period === target.period ? 'added' : 'removed'
}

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
  const kept = new Set(data.rules.filter((r) => r.categoryId === to).map((r) => ruleKey(r.match)))
  for (const r of data.rules) {
    if (r.categoryId !== from) continue
    out.push(kept.has(ruleKey(r.match)) ? del('rules', r.id) : put('rules', { ...r, categoryId: to }))
    kept.add(ruleKey(r.match))
  }
  out.push(del('categories', from))
  return out
}

export const nameError = (categories: Category[], name: string, kind: Category['kind'], id?: string): string | null => {
  const key = name.trim().toLowerCase()
  if (!key) return 'Enter a name.'
  return categories.some((c) => c.id !== id && c.kind === kind && c.name.trim().toLowerCase() === key) ? 'You already have a category with this name.' : null
}

export const ruleKey = (match: string) => match.trim().toLowerCase()
export const ruleError = (rules: Rule[], match: string, id?: string): string | null => {
  if (!match.trim()) return 'Enter the text to look for.'
  return rules.some((r) => r.id !== id && ruleKey(r.match) === ruleKey(match)) ? 'Another rule already looks for this text.' : null
}

/** Uncategorised transactions a rule would fill in. The longest matching rule wins, as it does on import. */
export const ruleMatches = (data: Pick<LedgerData, 'transactions' | 'rules' | 'categories'>): { tx: Transaction; categoryId: string }[] => {
  const kinds = new Map(data.categories.map((c) => [c.id, c.kind]))
  const rules = data.rules.filter((r) => r.match.trim()).sort((a, b) => b.match.length - a.match.length)
  return data.transactions.flatMap((tx) => {
    if (tx.type === 'transfer' || tx.categoryId || tx.splits?.length) return []
    const payee = tx.payee.toLowerCase()
    const rule = rules.find((r) => payee.includes(ruleKey(r.match)) && kinds.get(r.categoryId) === tx.type)
    return rule ? [{ tx, categoryId: rule.categoryId }] : []
  })
}

export const TABLE_LABELS: Record<(typeof TABLES)[number], string> = {
  accounts: 'Accounts', transactions: 'Transactions', categories: 'Categories', budgets: 'Budgets', recurring: 'Recurring payments', goals: 'Goals',
  holdings: 'Holdings', trades: 'Trades', reminders: 'Reminders', rules: 'Payee rules', scenarios: 'Saved scenarios',
  institutions: 'Institutions', connections: 'Connections', sourceAccounts: 'Linked source accounts', securities: 'Securities', activities: 'Investment activity',
  balanceSnapshots: 'Balance records', retirementDetails: 'Retirement details', importBatches: 'Imports', importTemplates: 'Import templates', syncRuns: 'Sync history',
}
export const COLD_LABELS: Record<ColdTable, string> = { sourceRecords: 'Original imported rows', auditLog: 'Import log entries' }
export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`)
