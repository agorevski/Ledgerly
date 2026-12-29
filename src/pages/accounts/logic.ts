import type { Account, AccountKind, Cents, ISODate } from '@/core/types'
import { isDebt } from '@/engine'

/** Kept for the investments and exposure pages, which still import them from here. */
export { baseDate, stepFor } from '@/engine'
export { numberText, parseNumber } from '@/app'

/** What a typed balance means for the ledger: debts are typed as a positive amount owed. */
export const signed = (kind: AccountKind, typed: Cents): Cents => (isDebt(kind) && typed ? -typed : typed)

/** What the account dialog edits. Amounts are typed as shown, `null` when left empty. */
export interface AccountForm {
  kind: AccountKind
  name: string
  institution: string
  color: string
  opening: Cents | null
  date: ISODate
  apr: number | null
  minimum: Cents | null
  limit: Cents | null
  dueDay: number | null
  tax: NonNullable<Account['taxTreatment']> | ''
  notes: string
}

/** Every field of `base` the dialog does not edit is kept, so fields added later survive an edit. */
export const toAccount = (form: AccountForm, base: Account | undefined, fresh: { id: string; order: number }): Account => {
  const { kind } = form
  const debt = isDebt(kind)
  const row: Account = {
    ...base,
    id: base?.id ?? fresh.id, order: base?.order ?? fresh.order, archived: base?.archived ?? false,
    name: form.name.trim(), kind, institution: kind === 'cash' || kind === 'asset' ? '' : form.institution.trim(), color: form.color,
    openingBalance: signed(kind, form.opening ?? 0), openingDate: form.date,
    apr: (debt || kind === 'savings') && form.apr !== null ? form.apr : undefined,
    minPayment: debt && form.minimum ? form.minimum : undefined,
    dueDay: debt && form.dueDay !== null ? form.dueDay : undefined,
    creditLimit: kind === 'credit' && form.limit ? form.limit : undefined,
    taxTreatment: kind === 'investment' && form.tax ? form.tax : undefined,
    notes: form.notes.trim() || undefined,
  }
  for (const k of ['apr', 'minPayment', 'dueDay', 'creditLimit', 'taxTreatment', 'notes'] as const) if (row[k] === undefined) delete row[k]
  return row
}
