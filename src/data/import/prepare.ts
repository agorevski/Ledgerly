import { diffDays } from '@/core/dates'
import { newId } from '@/core/store'
import type { Account, Category, Cents, LedgerData, Rule, Split, Transaction } from '@/core/types'
import type { DraftTransaction, ImportFormat } from './shared'

/** Lower case, without punctuation, store numbers or reference codes. */
export const normalizePayee = (payee: string): string =>
  payee.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w && !/\d/.test(w)).join(' ')
  || payee.toLowerCase().trim()

/**
 * Fingerprints built only from what the bank states, so importing a file twice gives the same ids.
 * Identical rows are numbered, which keeps two equal purchases made on the same day.
 */
export const assignImportIds = (drafts: DraftTransaction[], accountId: string): string[] => {
  const seen = new Map<string, number>()
  return drafts.map((d) => {
    const key = d.fitId
      ? `fit|${accountId}|${d.fitId}|${d.amount}`
      : `row|${accountId}|${d.date}|${d.amount}|${d.payee.toLowerCase().replace(/\s+/g, ' ').trim()}`
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return `${key}|${n}`
  })
}

/** Effect of a transaction on one account, or null when it does not touch it. */
const signedFor = (t: Transaction, accountId: string): Cents | null =>
  t.accountId === accountId ? (t.type === 'income' ? t.amount : -t.amount) : t.toAccountId === accountId ? t.amount : null

const similarPayee = (a: string, b: string) => {
  const x = normalizePayee(a)
  const y = normalizePayee(b)
  if (x === y || x.includes(y) || y.includes(x)) return true
  const words = new Set(x.split(' ').filter((w) => w.length > 2))
  return y.split(' ').some((w) => words.has(w))
}

export type DuplicateResult = { status: 'new' } | { status: 'imported' | 'possible'; duplicateOf: string }

/**
 * `imported`: this exact row was imported before. `possible`: an entry with the same amount within
 * `windowDays`, such as one typed in by hand. Each existing transaction matches one row at most.
 */
export const findDuplicates = (
  drafts: DraftTransaction[], importIds: string[], existing: Transaction[], accountId: string, windowDays = 4,
): DuplicateResult[] => {
  const results: DuplicateResult[] = drafts.map(() => ({ status: 'new' }))
  const byImportId = new Map(existing.filter((t) => t.importId).map((t) => [t.importId!, t.id]))
  const taken = new Set<string>()
  importIds.forEach((importId, i) => {
    const id = byImportId.get(importId)
    if (!id) return
    results[i] = { status: 'imported', duplicateOf: id }
    taken.add(id)
  })
  const byAmount = new Map<Cents, Transaction[]>()
  for (const t of existing) {
    const amount = taken.has(t.id) ? null : signedFor(t, accountId)
    if (amount === null) continue
    const same = byAmount.get(amount)
    if (same) same.push(t)
    else byAmount.set(amount, [t])
  }
  const pairs: { i: number; id: string; score: number }[] = []
  drafts.forEach((d, i) => {
    if (results[i].status !== 'new') return
    for (const t of byAmount.get(d.amount) ?? []) {
      const gap = Math.abs(diffDays(t.date, d.date))
      // Another row of the same source on a different day is a separate purchase, not a duplicate.
      const sameSource = t.importId?.startsWith(`${importIds[i].split('|', 1)[0]}|${accountId}|`)
      if (gap > (sameSource ? 0 : windowDays)) continue
      pairs.push({ i, id: t.id, score: gap + (similarPayee(t.payee, d.payee) ? 0 : windowDays + 1) })
    }
  })
  pairs.sort((a, b) => a.score - b.score || a.i - b.i)
  for (const p of pairs) {
    if (results[p.i].status !== 'new' || taken.has(p.id)) continue
    results[p.i] = { status: 'possible', duplicateOf: p.id }
    taken.add(p.id)
  }
  return results
}

export type CategorySource = 'rule' | 'file' | 'history'
export interface CategoryMatch { categoryId: string; source: CategorySource }

/** Builds a lookup once so large files stay fast. Priority: rules, then the file's own category, then payee history. */
export const createCategorizer = (data: Pick<LedgerData, 'categories' | 'rules' | 'transactions'>) => {
  const byId = new Map(data.categories.map((c) => [c.id, c]))
  const byName = new Map(data.categories.map((c) => [c.name.toLowerCase(), c]))
  // The longest text is the most specific rule.
  const rules: Rule[] = data.rules.filter((r) => r.match.trim()).sort((a, b) => b.match.length - a.match.length)
  const history = new Map<string, Map<string, { count: number; last: string }>>()
  for (const t of data.transactions) {
    if (t.type === 'transfer' || !t.categoryId || t.splits?.length) continue
    const key = normalizePayee(t.payee)
    const seen = history.get(key) ?? new Map<string, { count: number; last: string }>()
    history.set(key, seen)
    const entry = seen.get(t.categoryId) ?? { count: 0, last: '' }
    seen.set(t.categoryId, { count: entry.count + 1, last: t.date > entry.last ? t.date : entry.last })
  }
  // Money in may be a refund of an expense category; money out is never income.
  const usable = (c: Category | undefined, amount: Cents): c is Category => !!c && !c.archived && (amount > 0 || c.kind === 'expense')

  return (d: Pick<DraftTransaction, 'payee' | 'amount' | 'category'>): CategoryMatch | null => {
    const payee = d.payee.toLowerCase()
    for (const r of rules) if (payee.includes(r.match.trim().toLowerCase()) && usable(byId.get(r.categoryId), d.amount)) return { categoryId: r.categoryId, source: 'rule' }
    const named = d.category?.toLowerCase()
    const fromFile = named ? byName.get(named) ?? byName.get(named.split(':').pop()!.trim()) ?? byName.get(named.split(':')[0].trim()) : undefined
    if (usable(fromFile, d.amount)) return { categoryId: fromFile.id, source: 'file' }
    const past = [...(history.get(normalizePayee(d.payee)) ?? [])]
      .filter(([id]) => usable(byId.get(id), d.amount))
      .sort(([a, x], [b, y]) =>
        // For money in, prefer a past income category over treating it as a refund.
        (d.amount > 0 ? Number(byId.get(b)!.kind === 'income') - Number(byId.get(a)!.kind === 'income') : 0)
        || y.count - x.count || (x.last < y.last ? 1 : -1))[0]
    return past ? { categoryId: past[0], source: 'history' } : null
  }
}

/** A preview row. The UI may change `selected`, `categoryId` and `transferAccountId` before converting. */
export interface ImportRow {
  draft: DraftTransaction
  importId: string
  status: DuplicateResult['status']
  duplicateOf?: string
  /** New rows start selected; duplicates do not. */
  selected: boolean
  categoryId?: string
  categorySource?: CategorySource
  /** Turns the row into a transfer with this account. */
  transferAccountId?: string
}

export const prepareImport = (
  drafts: DraftTransaction[], accountId: string, data: Pick<LedgerData, 'accounts' | 'categories' | 'rules' | 'transactions'>,
): ImportRow[] => {
  const importIds = assignImportIds(drafts, accountId)
  const duplicates = findDuplicates(drafts, importIds, data.transactions, accountId)
  const categorize = createCategorizer(data)
  const accountByName = new Map<string, Account>(data.accounts.map((a) => [a.name.toLowerCase(), a]))
  return drafts.map((draft, i) => {
    const duplicate = duplicates[i]
    const other = draft.transferAccount ? accountByName.get(draft.transferAccount.toLowerCase()) : undefined
    const transfer = other && other.id !== accountId ? other.id : undefined
    const match = transfer || draft.splits ? null : categorize(draft)
    return {
      draft, importId: importIds[i], status: duplicate.status, selected: duplicate.status === 'new',
      ...('duplicateOf' in duplicate ? { duplicateOf: duplicate.duplicateOf } : {}),
      ...(match ? { categoryId: match.categoryId, categorySource: match.source } : {}),
      ...(transfer ? { transferAccountId: transfer } : {}),
    }
  })
}

export interface ConvertOptions {
  accountId: string
  categories: Category[]
  /** Epoch milliseconds. Rows get increasing values so file order is kept. */
  now: number
  createId?: () => string
}

/** Converts the selected rows. */
export const toTransactions = (rows: ImportRow[], { accountId, categories, now, createId = newId }: ConvertOptions): Transaction[] => {
  const byId = new Map(categories.map((c) => [c.id, c]))
  const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]))
  const find = (name: string | undefined) => {
    const key = name?.toLowerCase()
    return key ? byName.get(key) ?? byName.get(key.split(':').pop()!.trim()) ?? byName.get(key.split(':')[0].trim()) : undefined
  }
  return rows.filter((r) => r.selected).map((row, i): Transaction => {
    const { draft: d } = row
    const base = { id: createId(), date: d.date, payee: d.payee, tags: [], status: 'cleared' as const, importId: row.importId, createdAt: now + i }
    const notes = [d.memo, d.checkNumber && `Check ${d.checkNumber}`].filter(Boolean) as string[]
    const withNotes = () => (notes.length ? { notes: notes.join(' · ') } : {})
    if (row.transferAccountId && row.transferAccountId !== accountId) {
      const [from, to] = d.amount < 0 ? [accountId, row.transferAccountId] : [row.transferAccountId, accountId]
      return { ...base, type: 'transfer', amount: Math.abs(d.amount), accountId: from, toAccountId: to, ...withNotes() }
    }
    if (d.transferAccount) notes.push(`Transfer: ${d.transferAccount}`)

    // A category chosen by the user replaces the file's split.
    const parts = row.categoryId ? [] : (d.splits ?? []).map((s) => ({ ...s, found: find(s.category) }))
    const kind = parts[0]?.found?.kind
    if (parts.length && kind && parts.every((p) => p.found?.kind === kind)) {
      const sign = kind === 'income' ? 1 : -1
      const splits: Split[] = parts.map((p) => ({ id: createId(), categoryId: p.found!.id, amount: sign * p.amount || 0, ...(p.note ? { note: p.note } : {}) }))
      return { ...base, type: kind, amount: sign * d.amount, accountId, splits, ...withNotes() }
    }
    if (parts.length) notes.push(`Split: ${parts.map((p) => `${p.category ?? 'Uncategorized'} ${(p.amount / 100).toFixed(2)}`).join(', ')}`)

    const category = row.categoryId ? byId.get(row.categoryId) : undefined
    const type = category?.kind ?? (d.amount > 0 ? 'income' : 'expense')
    return { ...base, type, amount: type === 'income' ? d.amount : -d.amount, accountId, ...(category ? { categoryId: category.id } : {}), ...withNotes() }
  })
}

export const detectFormat = (name: string, text: string): ImportFormat => {
  const head = text.slice(0, 4000)
  if (/OFXHEADER|<\?OFX|<OFX>/i.test(head)) return 'ofx'
  if (/^\uFEFF?\s*!(type|account|option|clear)/i.test(head)) return 'qif'
  const extension = name.toLowerCase().split('.').pop()
  return extension === 'ofx' || extension === 'qfx' ? 'ofx' : extension === 'qif' ? 'qif' : 'csv'
}
