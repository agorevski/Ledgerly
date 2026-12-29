import { HIDDEN_AMOUNT, moneyIn } from '@/core/money'
import type { Cents, LedgerData } from '@/core/types'

/** Generated sentences use the ledger's own currency and locale, and respect privacy mode. */
export const moneyText = (data: LedgerData) => {
  const hidden = data.settings.privacy
  const { money, money0 } = moneyIn(data.settings)
  return { whole: (c: Cents) => (hidden ? HIDDEN_AMOUNT : money0(c)), exact: (c: Cents) => (hidden ? HIDDEN_AMOUNT : money(c)) }
}
