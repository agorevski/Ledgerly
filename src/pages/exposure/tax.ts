import type { Account } from '@/core/types'
import type { SelectOption } from '@/ui'

export type TaxChoice = NonNullable<Account['taxTreatment']> | 'unset'
export const TAX_OPTIONS: SelectOption<TaxChoice>[] = [
  { value: 'unset', label: 'Not set' },
  { value: 'taxable', label: 'Taxable', description: 'Ordinary brokerage accounts, including ESPP shares' },
  { value: 'tax-deferred', label: 'Tax-deferred', description: 'Taxed when you withdraw, such as a traditional IRA or 401(k)' },
  { value: 'tax-free', label: 'Tax-free', description: 'Qualified withdrawals are not taxed, such as a Roth IRA or HSA' },
]
export const withTax = (account: Account, choice: TaxChoice): Account => {
  const { taxTreatment: _, ...rest } = account
  return choice === 'unset' ? rest : { ...rest, taxTreatment: choice }
}
