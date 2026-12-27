import type { Activity, Decimal, Holding, Security, Trade } from '@/core/types'
import { Dec, dec } from '@/engine'
import type { SourceSecurity } from '@/integrations/core'
import { securityKey, tidyText } from './text'

const eq = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase()

/** Identifiers first, because names and tickers are reused. */
export const findSecurity = (s: SourceSecurity, list: Security[]): Security | undefined =>
  list.find((x) => eq(s.cusip, x.cusip)) ?? list.find((x) => eq(s.isin, x.isin))
  ?? list.find((x) => eq(s.symbol, x.symbol) && !(s.cusip && x.cusip) && !(s.isin && x.isin)) ?? (s.symbol ? undefined : list.find((x) => eq(s.name, x.name) && !(s.cusip && x.cusip)))

export const findHolding = (s: SourceSecurity, accountId: string, holdings: Holding[], securities: Security[]): Holding | undefined => {
  const mine = holdings.filter((h) => h.accountId === accountId)
  if (!mine.length) return undefined
  const known = findSecurity(s, securities)
  const symbols = [s.symbol, known?.symbol, s.cusip, s.isin].filter(Boolean)
  return mine.find((h) => symbols.some((x) => eq(x, h.symbol))) ?? mine.find((h) => (!h.symbol || !s.symbol) && (eq(h.name, s.name) || eq(h.name, known?.name)))
}

const CLASS: Partial<Record<Security['kind'], Holding['assetClass']>> = { bond: 'bond', crypto: 'crypto', cash: 'cash' }
/** Only what follows from the identifiers. Whether a fund holds US or foreign shares is not known, so it stays 'other'. */
const assetClassOf = (s: SourceSecurity) => s.assetClass ?? (s.kind && CLASS[s.kind]) ?? (s.kind === 'stock' && /^US/i.test(s.isin ?? '') ? 'us-stock' as const : 'other' as const)

const COLORS = ['#3b74d8', '#109c6c', '#d67b2a', '#8a5fd3', '#1b95a8', '#d4557d', '#b98d14', '#6673d6']
export const newHolding = (s: SourceSecurity, accountId: string, count: number, id: string): Holding => ({
  id, accountId, symbol: tidyText(s.symbol ?? s.cusip ?? s.isin ?? '', 40).toUpperCase(), name: tidyText(s.name, 200) || s.symbol || 'Unnamed security',
  assetClass: assetClassOf(s), color: COLORS[count % COLORS.length], prices: [],
})
export const newSecurity = (s: SourceSecurity, id: string): Security => ({
  id, name: tidyText(s.name, 200) || s.symbol || 'Unnamed security', kind: s.kind ?? 'other',
  ...(s.symbol ? { symbol: tidyText(s.symbol, 40) } : {}), ...(s.cusip ? { cusip: tidyText(s.cusip, 20) } : {}), ...(s.isin ? { isin: tidyText(s.isin, 20) } : {}),
  ...(s.currency ? { currency: s.currency } : {}), ...(s.assetClass ? { assetClass: s.assetClass } : {}),
})
/** Fills identifiers that were missing. Never replaces what is known. */
export const completeSecurity = (known: Security, s: SourceSecurity): Security => {
  const next = { ...known }
  for (const k of ['symbol', 'cusip', 'isin', 'currency', 'assetClass'] as const) if (next[k] === undefined && s[k] !== undefined) (next as Record<string, unknown>)[k] = s[k]
  if (next.kind === 'other' && s.kind) next.kind = s.kind
  return next
}

export const plain = (d: Decimal | undefined) => dec(d)?.abs().toFixed()
/** Rows with equal shares of one security, or with equal cash, may be the same event. */
export const shareBucket = (key: string, quantity: Decimal | undefined, cash: number | undefined) => {
  const q = dec(quantity)
  return q && !q.isZero() && key ? key.replaceAll('|', ' ') + '|' + q.abs().toFixed() : 'cash|' + (cash ?? '?')
}
export const holdingKey = (h: Holding | undefined, s?: SourceSecurity) => (h ? (h.symbol || h.name).trim().toUpperCase() : securityKey(s))
export const activityBucket = (a: Activity, h: Holding | undefined) => shareBucket(holdingKey(h), a.quantity, a.cash)
export const tradeBucket = (t: Trade, h: Holding | undefined) => shareBucket(holdingKey(h), new Dec(t.shares).toFixed(), 0)

/** Cash that an activity states without naming it: shares times price, with the fee. Undefined when anything is missing. */
export const impliedCash = (a: { kind: Activity['kind']; quantity?: Decimal; price?: Decimal; multiplier?: Decimal; fee?: number }): number | undefined => {
  const q = dec(a.quantity)?.abs()
  if (a.kind === 'split' || (q && (a.kind === 'transfer-in' || a.kind === 'transfer-out'))) return 0
  const p = dec(a.price)?.times(dec(a.multiplier) ?? 1)
  if (!q || !p || (a.kind !== 'buy' && a.kind !== 'sell')) return undefined
  const gross = q.times(p).times(100).toDecimalPlaces(0).toNumber()
  return a.kind === 'buy' ? -gross - (a.fee ?? 0) : gross - (a.fee ?? 0)
}
