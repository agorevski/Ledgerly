import { TABLES } from '@/core/store'
import type { Cents, Category, ColdTable, Connection, LedgerData, Rule, RuleConditions, TextTest, TxClass } from '@/core/types'
import { plural } from '@/core/text'
import { isActive, PAIRING_KEY } from '@/app/sync'
import type { IntegrationProvider } from '@/integrations/core'
import { orderRules, ruleKey } from '@/integrations/pipeline'

/** What the privacy text may claim: a bank that was connected once has already shared data. */
export const bankState = (connections: Connection[]): 'connected' | 'past' | 'never' =>
  connections.some(isActive) ? 'connected' : connections.length ? 'past' : 'never'

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0])
/** Empty while the providers load, or when one is unknown to this version. */
export const providerNames = (providers: Pick<IntegrationProvider, 'name'>[]) => listed(providers.map((p) => p.name)) ?? 'your provider'

type Described = Pick<IntegrationProvider, 'name' | 'setup' | 'wording'>
export const privacyText = (state: ReturnType<typeof bankState>, providers: Described[]): { title: string; text: string; link: string } => {
  const names = providerNames(providers)
  const own = 'What you enter or import yourself is not sent there.'
  if (state === 'connected') return {
    title: `You have connected a bank through ${names}.`, link: 'See your connections',
    // The first group of a provider's details says what is shared, and with whom.
    text: providers.map((p) => p.setup?.details[0]?.points.join(' ') ?? `${p.name} receives your data from that bank. ${own}`).join(' ') || `It receives your data from that bank. ${own}`,
  }
  if (state === 'past') return {
    title: 'No bank is connected now, but one was before.', link: 'See your connections',
    text: `The data from that bank came through ${names}, which may still keep what it had. ${own}`,
  }
  return {
    title: 'Nothing is sent anywhere unless you connect a bank or ask for fund data.', link: 'What that would share',
    text: 'Automatic updates are optional and off. If you turn them on, the provider that fetches them receives your data from the banks you connect. Getting published fund data shows the AI tool you choose the symbols and names of your holdings, not amounts.',
  }
}

/** Ends the pairing with the local service in this browser: the note about it and the key, which has a database of its own. */
export const forgetPairing = async () => {
  localStorage.removeItem(PAIRING_KEY)
  const { createKeyStore } = await import('@/integrations/providers/plaid/keys')
  await createKeyStore().clear()
}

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
    .filter(([k]) => u[k]).map(([k, one, many]) => plural(u[k], one, many))
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}

export type BudgetOutcome = 'none' | 'moved' | 'added' | 'removed'
/** What happens to the source's budget: moved over, added to one with the same period, or dropped for one with another period. */
export const budgetOutcome = (data: Pick<LedgerData, 'budgets'>, from: string, to: string): BudgetOutcome => {
  const source = data.budgets.find((b) => b.categoryId === from)
  const target = data.budgets.find((b) => b.categoryId === to)
  return !source ? 'none' : !target ? 'moved' : source.period === target.period ? 'added' : 'removed'
}

export const nameError = (categories: Category[], name: string, kind: Category['kind'], id?: string): string | null => {
  const key = name.trim().toLowerCase()
  if (!key) return 'Enter a name.'
  return categories.some((c) => c.id !== id && c.kind === kind && c.name.trim().toLowerCase() === key) ? 'You already have a category with this name.' : null
}

/* Rules */

/** A rule as the dialog edits it. 'any' looks in the payee and the original description. */
export interface RuleForm {
  where: 'any' | TextTest['op']
  text: string
  descriptionOp: 'contains' | 'equals' | 'starts'
  description: string
  min: Cents | null
  max: Cents | null
  direction: '' | 'in' | 'out'
  accountIds: string[]
  classification: TxClass | ''
  categoryId: string | null
}
export const ruleForm = (r?: Rule): RuleForm => {
  const { payee, description, amount, accountIds, direction } = r?.when ?? {}
  return {
    where: payee?.op ?? 'any', text: payee?.value ?? r?.match ?? '', descriptionOp: description && description.op !== 'merchant' ? description.op : 'contains', description: description?.value ?? '',
    min: amount?.min ?? null, max: amount?.max ?? null, direction: direction ?? '', accountIds: accountIds ?? [], classification: r?.classification ?? '', categoryId: r?.categoryId ?? null,
  }
}
export const buildRule = (f: RuleForm, id: string, order?: number): Rule => {
  const text = f.text.trim()
  const description = f.description.trim()
  const when: RuleConditions = {
    ...(text && f.where !== 'any' ? { payee: { op: f.where, value: text } } : {}), ...(description ? { description: { op: f.descriptionOp, value: description } } : {}),
    ...(f.min !== null || f.max !== null ? { amount: { ...(f.min !== null ? { min: f.min } : {}), ...(f.max !== null ? { max: f.max } : {}) } } : {}),
    ...(f.accountIds.length ? { accountIds: [...f.accountIds].sort() } : {}), ...(f.direction ? { direction: f.direction } : {}),
  }
  return {
    id, match: text, categoryId: f.categoryId ?? '', ...(Object.keys(when).length ? { when } : {}), ...(f.classification ? { classification: f.classification } : {}), ...(order !== undefined ? { order } : {}),
  }
}

export const ruleErrors = (rules: Rule[], f: RuleForm, id?: string): { text?: string; amount?: string; category?: string } => {
  const rule = buildRule(f, '')
  return {
    ...(!rule.match && !rule.when ? { text: 'Enter the text to look for, or add a condition.' } : rules.some((r) => r.id !== id && !r.learned && ruleKey(r) === ruleKey(rule)) ? { text: 'Another rule already looks for exactly this.' } : {}),
    ...(f.min !== null && f.max !== null && f.min > f.max ? { amount: 'The smallest amount is larger than the largest.' } : {}),
    ...(f.categoryId ? {} : { category: 'Choose a category.' }),
  }
}

/** Moves one of the user's rules up or down. All of them get a number, so that the order shown is the order used. */
export const moveRule = (rules: Rule[], id: string, step: -1 | 1): Rule[] => {
  const mine = orderRules(rules).filter((r) => !r.learned)
  const at = mine.findIndex((r) => r.id === id)
  const to = at + step
  if (at < 0 || to < 0 || to >= mine.length) return []
  ;[mine[at], mine[to]] = [mine[to], mine[at]]
  return mine.flatMap((r, order) => (r.order === order ? [] : [{ ...r, order }]))
}

export const TABLE_LABELS: Record<(typeof TABLES)[number], string> = {
  accounts: 'Accounts', transactions: 'Transactions', categories: 'Categories', budgets: 'Budgets', recurring: 'Recurring payments', goals: 'Goals',
  holdings: 'Holdings', trades: 'Trades', reminders: 'Reminders', rules: 'Payee rules', scenarios: 'Saved scenarios',
  institutions: 'Institutions', connections: 'Connections', sourceAccounts: 'Linked source accounts', securities: 'Securities', activities: 'Investment activity',
  balanceSnapshots: 'Balance records', retirementDetails: 'Retirement details', importBatches: 'Imports', importTemplates: 'Import templates', syncRuns: 'Sync history',
}
export const COLD_LABELS: Record<ColdTable, string> = { sourceRecords: 'Original imported rows', auditLog: 'Import log entries' }
export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`)
