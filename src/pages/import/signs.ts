import type { AccountKind, Cents } from '@/core/types'
import type { ColumnMapping, Inspection } from '@/integrations/formats'
import { parseNumber, toCents } from '@/integrations/formats/numbers'
import { readSigns, type AmountSign, type SignRow } from '@/integrations/formats/signs'
import type { ImportPlan } from '@/integrations/pipeline'

/** A row to show in the question, with its amount as the file writes it. */
export interface SignExample { text: string; amount: Cents }

/** A few rows, with and without a minus where the file has both. Rows that name a payment or refund are the easiest to judge. */
export const signExamples = (rows: SignExample[]): SignExample[] => {
  const seen = new Set<string>()
  const usable = rows.filter((r) => { const key = `${r.text}|${Math.sign(r.amount)}`; return r.amount && !seen.has(key) && seen.add(key) })
  const plus = usable.filter((r) => r.amount > 0)
  const minus = usable.filter((r) => r.amount < 0).sort((a, b) => Number(/payment|refund|thank/i.test(b.text)) - Number(/payment|refund|thank/i.test(a.text)))
  const kept = new Set([...plus.slice(0, minus.length ? 2 : 3), ...minus.slice(0, plus.length ? 2 : 3)])
  return usable.filter((r) => kept.has(r))
}

const centsOf = (cell: string | undefined, mapping: ColumnMapping) => { const v = cell === undefined ? null : parseNumber(cell, mapping.decimal); return v === null ? undefined : toCents(v)?.cents }
/** Whether one column holds all amounts, so that only its signs tell money in from money out. */
export const hasSigns = (m: ColumnMapping | undefined): m is ColumnMapping & { sign: AmountSign } =>
  !!m && m.category === 'transactions' && m.columns.amount !== undefined && m.columns.debit === undefined && m.columns.credit === undefined && (m.sign === 'signed' || m.sign === 'inverted')

export const examplesOf = (i: Pick<Inspection, 'table' | 'mapping'>): SignExample[] => {
  const m = i.mapping!
  const at = m.columns.description ?? m.columns.merchant ?? m.columns.memo ?? -1
  return signExamples(i.table!.sample.map((r) => ({ text: r[at]?.trim() || 'No description', amount: centsOf(r[m.columns.amount ?? -1], m) ?? 0 })))
}

const SIDE: Partial<Record<AccountKind, 'credit' | 'asset'>> = { credit: 'credit', checking: 'asset', savings: 'asset', cash: 'asset' }

export interface SignQuestion { account: string; kind: AccountKind; examples: SignExample[] }
/**
 * The kind of account is chosen after the file was read, and can contradict how its amounts were taken: on a card, a list of
 * positive amounts is spending. Returns what to ask before anything is saved, or null when all fits.
 */
export const signDoubt = (inspection: Inspection | undefined, plan: ImportPlan, accounts: { id: string; name: string; kind: AccountKind }[]): SignQuestion | null => {
  const m = inspection?.mapping
  if (!hasSigns(m) || !inspection?.table) return null
  const { headers } = inspection.table
  const flip = m.sign === 'inverted' ? -1 : 1
  for (const place of plan.accounts) {
    const account = place.account ?? accounts.find((a) => a.id === place.accountId)
    const side = account && place.state !== 'ignored' ? SIDE[account.kind] : undefined
    if (!side) continue
    const rows = plan.batch.transactions.filter((t) => (t.account ?? '') === place.key || (!t.account && plan.accounts.length === 1)).slice(0, 2000).map((t): SignRow => {
      const cells = (t.original ?? {}) as Record<string, string>
      const cell = (f: 'type' | 'balance') => (m.columns[f] === undefined ? undefined : cells[headers[m.columns[f]!]])
      const balance = centsOf(cell('balance'), m)
      return { amount: t.amount * flip, text: [t.description, t.merchant, t.memo, t.category].filter(Boolean).join(' '), type: cell('type')?.trim(), ...(balance === undefined ? {} : { balance }) }
    })
    if (!rows.length) continue
    const found = readSigns(rows, side)
    const other = found.sign !== m.sign
    // A saved layout answers for itself unless the file speaks against it. Reversed amounts are unusual enough in a bank account to need proof each time.
    const fits = inspection.template && !(side === 'asset' && m.sign === 'inverted') ? !other || found.lead < 1.5 : !other && found.sure
    if (!fits) return { account: account!.name, kind: account!.kind, examples: signExamples(rows.map((r) => ({ text: r.text, amount: r.amount }))) }
  }
  return null
}
