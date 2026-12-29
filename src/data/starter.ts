import { defaultSettings, emptyData } from '@/core/ledger'
import type { LedgerData } from '@/core/types'
import { defaultCategories } from './categories'

export const createStarterData = (name: string, currency: string, locale: string): LedgerData => ({
  ...emptyData(),
  categories: defaultCategories(),
  settings: { ...defaultSettings(), name: name.trim(), currency, locale, onboarded: true, isSample: false },
})
