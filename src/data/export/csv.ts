import type { LedgerData, Transaction } from '@/core/types'

const HEADER = ['Date', 'Type', 'Payee', 'Category', 'Amount', 'Account', 'To account', 'Status', 'Tags', 'Notes', 'Transaction ID']

/**
 * Text that a spreadsheet would run as a formula gets a leading apostrophe. Our importer removes it.
 * Always quoted, so separators and line breaks inside values are safe.
 */
export const csvText = (value: string): string => {
  const guarded = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/.test(value) ? `'${value}` : value
  return `"${guarded.replace(/"/g, '""')}"`
}
const decimal = (cents: number) => {
  const abs = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** One line per split, so amounts add up by category. Money leaving the account is negative. */
export const transactionsToCsv = (data: Pick<LedgerData, 'accounts' | 'categories' | 'transactions'>, transactions: Transaction[] = data.transactions): string => {
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]))
  const categories = new Map(data.categories.map((c) => [c.id, c.name]))
  const lines = transactions.flatMap((t) => {
    const sign = t.type === 'income' ? 1 : -1
    const parts = t.splits?.length ? t.splits : [{ categoryId: t.categoryId, amount: t.amount, note: undefined }]
    return parts.map((p) => [
      t.date, t.type, csvText(t.payee), csvText(categories.get(p.categoryId ?? '') ?? ''), decimal(sign * p.amount),
      csvText(accounts.get(t.accountId) ?? ''), csvText(accounts.get(t.toAccountId ?? '') ?? ''), t.status,
      csvText(t.tags.join(', ')), csvText([t.notes, p.note].filter(Boolean).join(' · ')), csvText(t.id),
    ].join(','))
  })
  // The byte order mark makes Excel read UTF-8.
  return `\uFEFF${[HEADER.join(','), ...lines].join('\r\n')}\r\n`
}
