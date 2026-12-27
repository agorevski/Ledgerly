import type { AssetClass } from '@/core/types'
import { useLedger } from '@/core/store'
import { HIDDEN_AMOUNT, usePrivacy } from '@/ui'
import { numberText } from '../accounts/logic'

export const CLASSES: Record<AssetClass, { label: string; color: string }> = {
  'us-stock': { label: 'US stocks', color: '#3b74d8' }, 'intl-stock': { label: 'International stocks', color: '#109c6c' }, bond: { label: 'Bonds', color: '#b98d14' },
  'real-estate': { label: 'Real estate', color: '#1b95a8' }, crypto: { label: 'Crypto', color: '#8a5fd3' }, cash: { label: 'Cash', color: '#7d8590' }, other: { label: 'Other', color: '#d4557d' },
}
export const shareText = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 })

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
