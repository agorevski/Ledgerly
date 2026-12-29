import { HIDDEN_AMOUNT } from '@/core/money'
import { useLedger } from '@/core/store'
import type { Issue, IssueCode } from '@/engine'
import { numberText } from '@/app'
import { usePrivacy } from '@/ui'

/** Still imported from here by the exposure page. */
export { CLASSES } from '@/app/investing'

/** Share prices can be fractions of a cent, so they keep more digits than Money shows. */
export function usePriceText() {
  const hidden = usePrivacy()
  const currency = useLedger((s) => s.settings.currency)
  const locale = useLedger((s) => s.settings.locale)
  return (cents: number) => (hidden ? HIDDEN_AMOUNT : new Intl.NumberFormat(locale, {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: cents && cents < 100 ? 6 : 4,
  }).format(cents / 100))
}
/** Average costs are computed, so round them to cents unless the price is tiny. */
export const roundCost = (cents: number) => (cents < 100 ? Number(cents.toPrecision(4)) : Math.round(cents))
export const priceInput = (cents: number) => numberText(Number((cents / 100).toFixed(8)))

const ISSUES: Record<IssueCode, string> = {
  oversold: 'More shares left than were recorded, so part of the gain is unknown. Add the missing purchase or transfer.',
  'missing-quantity': 'The number of shares is missing, so the shares were not changed.',
  'missing-amount': 'The amount is missing, so the income or gain is unknown.',
  'missing-ratio': 'The split has no ratio, so the shares were not changed.',
  'lots-short': 'The chosen lots do not cover every share. The oldest lots were used for the rest.',
  'merger-basis': 'Both cash and shares were received. Add what the new shares cost to work out the gain.',
  'merger-incomplete': 'The other side of this merger is missing or unclear, so the gain is unknown.',
  'merger-direction': 'It is not clear whether these shares came in or went out, so the shares were not changed. Edit the merger to say what you received.',
  'spin-off-basis': 'Add how much of the cost moved to the new shares. Until then, the cost of both holdings is unknown.',
  'spin-off-parent': 'The original holding is missing, so its cost was not lowered.',
  'cash-unexplained': 'This cash does not match any shares, so the gain on it is unknown.',
  'quantity-ignored': 'This kind of activity does not change shares, so the number of shares was ignored.',
}
export const issueText = (i: Pick<Issue, 'code'>) => ISSUES[i.code]
