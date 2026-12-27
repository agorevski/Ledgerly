import { money, money0 } from '@/core/money'
import type { Cents, LedgerData } from '@/core/types'

/** Same mask as the UI's HIDDEN_AMOUNT, so generated sentences respect privacy mode. */
const HIDDEN = '•••••'
export const moneyText = (data: LedgerData) => {
  const hidden = data.settings.privacy
  return { whole: (c: Cents) => (hidden ? HIDDEN : money0(c)), exact: (c: Cents) => (hidden ? HIDDEN : money(c)) }
}
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
