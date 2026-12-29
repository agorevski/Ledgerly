import type { Account, AccountKind, Category, Frequency, TxStatus } from '@/core/types'
import { AccountIcon, CategoryIcon } from './display'
import type { SelectOption } from './select'

export const KIND_LABEL: Record<AccountKind, string> = {
  checking: 'Checking', savings: 'Savings', cash: 'Cash', credit: 'Credit card', investment: 'Investment', loan: 'Loan', asset: 'Property or other asset',
}
export type GroupId = 'cash' | 'credit' | 'investment' | 'loan' | 'asset'
export const GROUPS: { id: GroupId; label: string; kinds: AccountKind[]; color: string }[] = [
  { id: 'cash', label: 'Cash and savings', kinds: ['checking', 'savings', 'cash'], color: 'var(--accent)' },
  { id: 'investment', label: 'Investments', kinds: ['investment'], color: 'var(--info)' },
  { id: 'asset', label: 'Property and other assets', kinds: ['asset'], color: '#8a6fd1' },
  { id: 'credit', label: 'Credit cards', kinds: ['credit'], color: 'var(--expense)' },
  { id: 'loan', label: 'Loans', kinds: ['loan'], color: '#c9568a' },
]

/** The order the user gave accounts, then by name. */
export const byOrder = (a: Account, b: Account) => a.order - b.order || a.name.localeCompare(b.name)
export const inOrder = (accounts: Account[]) => [...accounts].sort(byOrder)

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', quarterly: 'Every 3 months', yearly: 'Yearly',
}

export const STATUS_LABEL: Record<TxStatus, string> = { pending: 'Pending', cleared: 'Cleared', reconciled: 'Reconciled' }
export const STATUS_OPTIONS = (Object.keys(STATUS_LABEL) as TxStatus[]).map((value) => ({ value, label: STATUS_LABEL[value] }))

export const categoryOption = (c: Category, group?: string): SelectOption =>
  ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" />, group })
export const accountOption = (a: Account, group?: string): SelectOption =>
  ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" />, keywords: a.institution, group })
