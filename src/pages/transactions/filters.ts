import type { Account, Category, Cents, Transaction, TxStatus, TxType } from '@/core/types'
import { matchesTerms, searchTerms, signedAmount } from '@/core/text'
import { compareTx, payeeKey, txEffect } from '@/engine'

/** Category filter value for transactions without a category. */
export const NO_CATEGORY = 'none'

/** Query keys that narrow the list, including dates from a link. */
export const FILTER_KEYS = ['q', 'category', 'account', 'type', 'status', 'tags', 'min', 'max', 'payee', 'from', 'to'] as const

export interface Filters {
  q: string
  category: string
  account: string
  /** Exact merchant, ignoring case. Reports link with it. */
  payee: string
  type: TxType | ''
  status: TxStatus | ''
  /** Any of these. */
  tags: string[]
  /** Compared with the size of the amount, whatever its sign. */
  min: Cents | null
  max: Cents | null
}

const oneOf = <T extends string>(v: string | null, list: readonly T[]): T | '' => list.find((x) => x === v) ?? ''
const cents = (v: string | null): Cents | null => (v && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) : null)

/** Dates from a link, inclusive. They take the place of the range picker until it is used. */
export const linkedDates = (query: URLSearchParams) => {
  const date = (key: string) => {
    const v = query.get(key) ?? ''
    return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) ? v : undefined
  }
  return { from: date('from'), to: date('to') }
}

/** Reads the hash query. Ids that no longer exist are ignored, so an old link still shows a list. */
export const parseFilters = (query: URLSearchParams, accounts: Pick<Account, 'id'>[], categories: Pick<Category, 'id'>[]): Filters => {
  const category = query.get('category') ?? ''
  const account = query.get('account') ?? ''
  return {
    q: query.get('q') ?? '',
    category: category === NO_CATEGORY || categories.some((c) => c.id === category) ? category : '',
    account: accounts.some((a) => a.id === account) ? account : '',
    payee: query.get('payee') ?? '',
    type: oneOf(query.get('type'), ['expense', 'income', 'transfer']),
    status: oneOf(query.get('status'), ['pending', 'cleared', 'reconciled']),
    tags: (query.get('tags') ?? '').split(',').filter(Boolean),
    min: cents(query.get('min')),
    max: cents(query.get('max')),
  }
}

export interface Lookup { accounts: Map<string, Account>; categories: Map<string, Category> }

const searchText = (t: Transaction, { accounts, categories }: Lookup) =>
  [
    t.payee, t.notes, ...t.tags, accounts.get(t.accountId)?.name, accounts.get(t.toAccountId ?? '')?.name,
    categories.get(t.categoryId ?? '')?.name, ...(t.splits ?? []).flatMap((s) => [categories.get(s.categoryId)?.name, s.note]),
    (Math.abs(t.amount) / 100).toFixed(2), t.type === 'transfer' ? 'transfer' : '',
  ].filter(Boolean).join('\n').toLowerCase()

export const createMatcher = (f: Filters, lookup: Lookup) => {
  const terms = searchTerms(f.q)
  const tags = new Set(f.tags)
  const payee = payeeKey(f.payee)
  return (t: Transaction): boolean => {
    if (f.type && t.type !== f.type) return false
    if (f.status && t.status !== f.status) return false
    if (f.account && t.accountId !== f.account && t.toAccountId !== f.account) return false
    if (payee && payeeKey(t.payee) !== payee) return false
    if (f.category) {
      if (t.type === 'transfer') return false
      const ids = t.splits?.length ? t.splits.map((s) => s.categoryId) : [t.categoryId || NO_CATEGORY]
      if (!ids.includes(f.category)) return false
    }
    const size = Math.abs(t.amount)
    if ((f.min !== null && size < f.min) || (f.max !== null && size > f.max)) return false
    if (tags.size && !t.tags.some((x) => tags.has(x))) return false
    if (!terms.length) return true
    return matchesTerms(searchText(t, lookup), terms)
  }
}

export type SortKey = 'date' | 'payee' | 'category' | 'account' | 'status' | 'amount'
export interface Sort { key: SortKey; desc: boolean }

/** Amount as the register shows it. A transfer has a direction only when seen from one account. */
export const shownAmount = (t: Transaction, accountId = ''): Cents =>
  t.type === 'transfer' && accountId ? txEffect(t, accountId) : signedAmount(t)

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const STATUS_ORDER: Record<TxStatus, number> = { pending: 0, cleared: 1, reconciled: 2 }

export const sortTransactions = (list: Transaction[], sort: Sort, lookup: Lookup, accountId = ''): Transaction[] => {
  const dir = sort.desc ? -1 : 1
  if (sort.key === 'date') return [...list].sort((a, b) => dir * compareTx(a, b))
  const label = (t: Transaction) =>
    sort.key === 'payee' ? t.payee
    : sort.key === 'account' ? lookup.accounts.get(t.accountId)?.name ?? ''
    : t.type === 'transfer' ? 'Transfer' : lookup.categories.get(t.splits?.[0]?.categoryId ?? t.categoryId ?? '')?.name ?? 'Uncategorised'
  const number = sort.key === 'amount' || sort.key === 'status'
  const rows = list.map((t) => ({
    t, n: sort.key === 'amount' ? shownAmount(t, accountId) : number ? STATUS_ORDER[t.status] : 0, s: number ? '' : label(t),
  }))
  // Newest first within equal values, whichever way the column is sorted.
  rows.sort((a, b) => dir * (number ? a.n - b.n : collator.compare(a.s, b.s)) || -compareTx(a.t, b.t))
  return rows.map((r) => r.t)
}

/** Tags by how often they are used. */
export const allTags = (transactions: Transaction[]): string[] => {
  const count = new Map<string, number>()
  for (const t of transactions) for (const tag of t.tags) count.set(tag, (count.get(tag) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0])).map(([tag]) => tag)
}

/** Transactions that can take a category: no transfers or splits, and the same type as the category. */
export const categorisable = (list: Transaction[], category: Category) =>
  list.filter((t) => t.type === category.kind && !t.splits?.length)
