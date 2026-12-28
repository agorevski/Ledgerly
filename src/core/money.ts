import { decimalOf, parseNumber } from './number'
import type { Cents } from './types'

let config = { currency: 'USD', locale: 'en-US' }
const cache = new Map<string, Intl.NumberFormat>()
export const configureMoney = (currency: string, locale: string) => {
  config = { currency, locale }
  cache.clear()
}
const nf = (key: string, o: Intl.NumberFormatOptions) => {
  let f = cache.get(key)
  if (!f) cache.set(key, (f = new Intl.NumberFormat(config.locale, { style: 'currency', currency: config.currency, ...o })))
  return f
}
const minus = (s: string) => s.replace('-', '−')

/** $1,234.56 */
export const money = (c: Cents) => minus(nf('full', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((c || 0) / 100))
/** $1,235 */
export const money0 = (c: Cents) => minus(nf('zero', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(Math.round((c || 0) / 100) || 0))
/** $1.2k, for axes and tight spaces */
export const moneyK = (c: Cents) =>
  minus(nf('k', { notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }).format((c || 0) / 100)).replace('K', 'k')
/** +$1.00 or −$1.00 */
export const moneySigned = (c: Cents) => (c > 0 ? '+' : '') + money(c)
/**
 * Stands for an amount in privacy mode. Text keeps this marker so that sentences can still be put together;
 * Masked in src/ui and SvgText in src/charts draw it as a blurred bar.
 */
export const HIDDEN_AMOUNT = '•••••'
/** Hides every number in text of unknown origin, such as a line from a statement. */
export const hideNumbers = (s: string) => s.replace(/\p{Sc}?\d(?:[\d.,’'/\u00a0\u202f-]*\d)?/gu, HIDDEN_AMOUNT)
export const pct = (ratio: number, digits = 0) => (Number.isFinite(ratio) ? minus(`${(ratio * 100).toFixed(digits)}%`) : '0%')
export const currencySymbol = () =>
  nf('full', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? '$'

/**
 * Parses typed input to cents: "1,234.5", "$12", "(4.00)", "-3", "1.234,56". Null when not a number.
 * `decimal` settles ambiguous input such as "1,234" and defaults to the ledger locale's.
 */
export const parseMoney = (input: string, decimal = decimalOf(config.locale)): Cents | null => {
  const s = input.trim().replace(/−/g, '-')
  const negative = /^\(.*\)$/.test(s) || /^[^\d]*-/.test(s) || /-$/.test(s)
  const n = parseNumber(s.replace(/[^\d.,]/g, ''), decimal)
  if (n === null) return null
  const cents = Math.round(n * 100 + 1e-7)
  return negative && cents ? -cents : cents
}
