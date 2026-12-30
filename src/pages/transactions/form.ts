import { parts } from '@/core/dates'
import { movement, newId, scheduleOf } from '@/core/ledger'
import type { Category, Cents, Frequency, ISODate, Recurring, Split, Transaction, TxStatus, TxType } from '@/core/types'
import { advance, payeeKey } from '@/engine'
import type { Classifier } from '@/integrations/pipeline/classify'

export interface FormSplit { id: string; categoryId: string; amount: Cents | null; note?: string }

export interface FormState {
  type: TxType
  /** Magnitude; `negative` marks a refund. Split amounts use the same direction. */
  amount: Cents | null
  negative: boolean
  payee: string
  categoryId: string
  accountId: string
  toAccountId: string
  date: ISODate
  status: TxStatus
  notes: string
  tags: string[]
  /** Text typed into the tag field but not yet added. */
  tagText: string
  splits: FormSplit[]
  repeat: Frequency | ''
  autopay: boolean
}

export const manualCopy = (t: Transaction, today: ISODate): Partial<Transaction> => ({
  ...movement(t.type, t.toAccountId), amount: t.amount, accountId: t.accountId, categoryId: t.categoryId,
  payee: t.payee, notes: t.notes, tags: [...t.tags], date: today, status: 'pending',
  splits: t.splits?.map((s) => ({ ...s, id: newId() })),
})

export const toForm = (t: Partial<Transaction>, fallback: { date: ISODate; accountId: string }): FormState => {
  const negative = t.type !== 'transfer' && (t.amount ?? 0) < 0
  const sign = negative ? -1 : 1
  return {
    type: t.type ?? 'expense', amount: t.amount ? sign * t.amount : null, negative,
    payee: t.payee ?? '', categoryId: t.categoryId ?? '', accountId: t.accountId ?? fallback.accountId, toAccountId: t.toAccountId ?? '',
    date: t.date ?? fallback.date, status: t.status ?? 'pending', notes: t.notes ?? '', tags: t.tags ?? [], tagText: '',
    splits: (t.splits ?? []).map((s) => ({ ...s, amount: sign * s.amount })), repeat: '', autopay: false,
  }
}

/** The category an import would give this entry, so typed and imported entries follow the same rules. */
export const usualCategory = (
  classify: Classifier['classify'], categories: ReadonlyMap<string, Category>, f: Pick<FormState, 'type' | 'amount' | 'negative' | 'payee' | 'accountId'>,
): Category | undefined => {
  if (f.type === 'transfer' || !f.payee.trim()) return undefined
  const amount = (f.amount || 1) * (f.type === 'income' ? 1 : -1) * (f.negative ? -1 : 1)
  const { categoryId } = classify({ payee: f.payee, description: f.payee, amount, accountId: f.accountId })
  const category = categoryId ? categories.get(categoryId) : undefined
  return category?.kind === f.type ? category : undefined
}

/** What the splits still have to account for. */
export const remainder = (f: Pick<FormState, 'amount' | 'splits'>): Cents => (f.amount ?? 0) - f.splits.reduce((s, x) => s + (x.amount ?? 0), 0)

export const mergeTags = (tags: string[], text: string): string[] => {
  const out = [...tags]
  for (const raw of text.split(',')) {
    const tag = raw.trim().replace(/^#/, '').replace(/\s+/g, ' ')
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag)
  }
  return out
}

export type FormErrors = Partial<Record<'amount' | 'payee' | 'account' | 'toAccount' | 'splits', string>>

export const validateForm = (f: FormState): FormErrors => {
  const e: FormErrors = {}
  if (!f.amount) e.amount = 'Enter an amount'
  if (!f.accountId) e.account = 'Choose an account'
  if (f.type === 'transfer') {
    if (!f.toAccountId) e.toAccount = 'Choose where the money goes'
    else if (f.toAccountId === f.accountId) e.toAccount = 'Choose a different account from the one the money leaves'
  } else {
    if (!f.payee.trim()) e.payee = f.type === 'income' ? 'Enter who paid you' : 'Enter a merchant'
    if (f.splits.length) {
      if (f.splits.some((s) => !s.categoryId)) e.splits = 'Choose a category for every line'
      else if (f.splits.some((s) => !s.amount)) e.splits = 'Enter an amount for every line'
      else if (remainder(f) !== 0) e.splits = 'The lines must add up to the full amount'
    }
  }
  return e
}

/** Expects a valid form. Fields the form does not show, such as importId, come from `base`. */
export const toTransaction = (
  f: FormState, base: Partial<Transaction>, o: { id: string; now: number; accountName: (id: string) => string | undefined },
): Transaction => {
  const { categoryId: _c, toAccountId: _t, splits: _s, notes: _n, ...rest } = base
  const transfer = f.type === 'transfer'
  const sign = f.negative && !transfer ? -1 : 1
  const splits: Split[] = transfer || f.splits.length < 2 ? [] : f.splits.map((s) => ({
    id: s.id, categoryId: s.categoryId, amount: sign * (s.amount ?? 0), ...(s.note ? { note: s.note } : {}),
  }))
  const categoryId = transfer || splits.length ? '' : f.splits[0]?.categoryId ?? f.categoryId
  const notes = f.notes.trim()
  return {
    ...rest, id: o.id, createdAt: base.createdAt ?? o.now,
    date: f.date, ...movement(f.type, f.toAccountId), amount: sign * (f.amount ?? 0), accountId: f.accountId, status: f.status, tags: mergeTags(f.tags, f.tagText),
    payee: f.payee.trim() || `Transfer to ${o.accountName(f.toAccountId) ?? 'account'}`,
    ...(categoryId ? { categoryId } : {}),
    ...(splits.length ? { splits } : {}), ...(notes ? { notes } : {}),
  }
}

/** A repeating item that starts with this transaction, so the next one due is the following occurrence. */
export const toRecurring = (t: Transaction, frequency: Frequency, autopay: boolean, id: string): Recurring => {
  const categoryId = t.splits?.length ? [...t.splits].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0].categoryId : t.categoryId
  const day = parts(t.date).d
  return advance({
    id, name: t.payee, ...movement(t.type, t.toAccountId), amount: t.amount, accountId: t.accountId, startDate: t.date, nextDate: t.date,
    ...(categoryId ? { categoryId } : {}), ...scheduleOf(frequency, frequency === 'semimonthly' ? (day <= 15 ? day + 15 : day - 15) : undefined),
    autopay, isSubscription: t.type === 'expense' && categoryId === 'subscriptions', paused: false,
  })
}

export interface KnownPayee { payee: string; key: string; count: number; last: ISODate }

/** Every payee once, most used first, spelled as it was most recently. */
export const knownPayees = (transactions: Transaction[]): KnownPayee[] => {
  const map = new Map<string, KnownPayee>()
  for (const t of transactions) {
    const key = payeeKey(t.payee)
    if (!key || t.type === 'transfer') continue
    const seen = map.get(key)
    if (!seen) map.set(key, { payee: t.payee.trim(), key, count: 1, last: t.date })
    else {
      seen.count++
      if (t.date > seen.last) { seen.last = t.date; seen.payee = t.payee.trim() }
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1))
}

/** Names that start with the text come before names that merely contain it. */
export const suggestPayees = (known: KnownPayee[], text: string, limit = 6): KnownPayee[] => {
  const q = payeeKey(text)
  if (!q) return []
  const hits = known.filter((k) => k.key.includes(q))
  return [...hits.filter((k) => k.key.startsWith(q)), ...hits.filter((k) => !k.key.startsWith(q))].slice(0, limit)
}
