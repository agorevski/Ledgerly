import { useMemo } from 'react'
import { useLedger } from '@/core/store'
import { plural } from '@/core/text'
import type { Lookup } from './filters'

export const TRANSFER_ICON = { icon: 'arrow-left-right', color: '#7d858c' }

export const count = (n: number) => plural(n, 'transaction')

export function useLookup(): Lookup {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  return useMemo(() => ({ accounts: new Map(accounts.map((a) => [a.id, a])), categories: new Map(categories.map((c) => [c.id, c])) }), [accounts, categories])
}
