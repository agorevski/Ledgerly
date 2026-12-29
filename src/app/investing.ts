import type { ActivityKind, AssetClass, ContributionSource, Decimal } from '@/core/types'
import { Dec, isPosition, type CostMethod, type Entry, type Term } from '@/engine'
import type { Tone } from '@/ui'

/** Labels for investment activity, shared by the accounts, investments, import, reports and exposure pages. */
export const CLASSES: Record<AssetClass, { label: string; color: string }> = {
  'us-stock': { label: 'US stocks', color: '#3b74d8' }, 'intl-stock': { label: 'International stocks', color: '#109c6c' }, bond: { label: 'Bonds', color: '#b98d14' },
  'real-estate': { label: 'Real estate', color: '#1b95a8' }, crypto: { label: 'Crypto', color: '#8a5fd3' }, cash: { label: 'Cash', color: '#7d8590' }, other: { label: 'Other', color: '#d4557d' },
}
export const shareText = (n: number | Decimal) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 })

export const KINDS: Record<ActivityKind, { label: string; description: string; group: string; tone: Tone }> = {
  buy: { label: 'Buy', description: 'Shares bought with cash in the account, or already owned', group: 'Trades', tone: 'info' },
  sell: { label: 'Sell', description: 'Shares sold for cash', group: 'Trades', tone: 'neutral' },
  dividend: { label: 'Dividend', description: 'Paid in cash', group: 'Income', tone: 'positive' },
  reinvest: { label: 'Reinvested dividend', description: 'Used to buy more shares', group: 'Income', tone: 'positive' },
  interest: { label: 'Interest', description: 'Earned, or charged as a negative amount', group: 'Income', tone: 'positive' },
  'return-of-capital': { label: 'Return of capital', description: 'Cash that lowers what your shares cost', group: 'Income', tone: 'neutral' },
  contribution: { label: 'Contribution', description: 'Money put in from outside Ledgerly, such as payroll', group: 'Money and shares in or out', tone: 'info' },
  distribution: { label: 'Distribution', description: 'Money taken out to somewhere outside Ledgerly', group: 'Money and shares in or out', tone: 'neutral' },
  'transfer-in': { label: 'Shares transferred in', description: 'From another broker or plan', group: 'Money and shares in or out', tone: 'info' },
  'transfer-out': { label: 'Shares transferred out', description: 'To another broker or plan', group: 'Money and shares in or out', tone: 'neutral' },
  fee: { label: 'Fee', description: 'An account or plan charge', group: 'Money and shares in or out', tone: 'warning' },
  split: { label: 'Stock split', description: 'Forward or reverse', group: 'Company events', tone: 'neutral' },
  merger: { label: 'Merger', description: 'Shares exchanged for another company', group: 'Company events', tone: 'neutral' },
  'spin-off': { label: 'Spin-off', description: 'Shares of a new company received', group: 'Company events', tone: 'neutral' },
  other: { label: 'Other', description: 'Anything else that moved cash', group: 'Company events', tone: 'neutral' },
}
export const SOURCES: Record<ContributionSource | 'unspecified', string> = {
  'employee-traditional': 'You, traditional', 'employee-roth': 'You, Roth', 'after-tax': 'You, after tax', 'employer-match': 'Employer match', 'employer-other': 'Employer, other', rollover: 'Rollover', unspecified: 'Source not stated',
}
export const TERMS: Record<Term, string> = { short: 'Short term', long: 'Long term', unknown: 'Not known' }
export const METHODS: Record<CostMethod, string> = { fifo: 'Oldest first', specific: 'Chosen lots', average: 'Average cost' }
/** Shares a statement shows were not transferred. They were there, and nobody recorded how they came. */
export const kindLabel = (e: Pick<Entry, 'kind' | 'cash'> & { id?: string }) => (e.id && isPosition(e.id) && e.kind === 'transfer-in' ? 'Shares on record' : e.id && isPosition(e.id) && e.kind === 'transfer-out' ? 'Shares no longer there' : e.kind === 'buy' && !e.cash ? 'Already owned' : KINDS[e.kind].label)

/** What a row says beyond its numbers. */
export const detailOf = (e: Entry): string => {
  const a = e.activity
  const parts: string[] = []
  if (e.kind === 'split') {
    const ratio = a?.ratio ? new Dec(a.ratio) : undefined
    const inverse = ratio?.gt(0) ? new Dec(1).div(ratio).toDecimalPlaces(9) : undefined
    if (ratio) parts.push(ratio.lt(1) && inverse?.isInteger() ? `1 for ${inverse}` : `${shareText(ratio.toString())} for 1`)
  }
  if (a?.contribution) parts.push(SOURCES[a.contribution])
  if (e.kind === 'transfer-in' && e.quantity && e.cost === undefined) parts.push('Cost not known')
  if (a?.lots?.length) parts.push('Chosen lots')
  if (a?.description) parts.push(a.description)
  return parts.join(' · ')
}

export const NOT_TAX_ADVICE = 'For your own tracking, not tax advice. Check gains and holding periods against the forms from your broker.'
