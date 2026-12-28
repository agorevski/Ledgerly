import { HIDDEN_AMOUNT, money, money0 } from '@/core/money'
import type { Cents, LedgerData } from '@/core/types'

/** Generated sentences respect privacy mode. */
export const moneyText = (data: LedgerData) => {
  const hidden = data.settings.privacy
  return { whole: (c: Cents) => (hidden ? HIDDEN_AMOUNT : money0(c)), exact: (c: Cents) => (hidden ? HIDDEN_AMOUNT : money(c)) }
}
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
