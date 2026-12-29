import { Decimal as Big } from 'decimal.js'
import type { Cents, Decimal } from '@/core/types'

/** Enough digits that nothing read from a file is ever rounded by accident. */
const D = Big.clone({ precision: 60 })
export { D as Exact }

const BLANK = /^(?:-+|–|—|n\/?a|null|none|not available|unknown|\*+)?$/i
/** Placeholders banks print for "no value". */
export const isBlank = (s: string | undefined) => s === undefined || BLANK.test(s.trim())

const SYMBOLS: Record<string, string> = { '€': 'EUR', '£': 'GBP', '₹': 'INR', '₩': 'KRW', '₪': 'ILS', '₽': 'RUB', '₺': 'TRY', '₴': 'UAH', '₫': 'VND', '₱': 'PHP', '฿': 'THB' }
const DOLLARS: Record<string, string> = { US: 'USD', C: 'CAD', CA: 'CAD', A: 'AUD', AU: 'AUD', NZ: 'NZD', HK: 'HKD', S: 'SGD', R: 'BRL' }
const CODES = new Set('USD EUR GBP CAD AUD NZD CHF JPY CNY HKD SGD SEK NOK DKK PLN CZK HUF RON BGN TRY INR KRW TWD THB MYR IDR PHP VND MXN BRL ARS CLP COP PEN ZAR ILS AED SAR EGP NGN KES RUB UAH ISK'.split(' '))
export const isCurrency = (s: string) => CODES.has(s.toUpperCase())

/** The currency an amount names. A bare $ or ¥ is used by several countries, so it says nothing. */
export const currencyOf = (s: string): string | undefined => {
  const code = /(?:^|[^A-Za-z])([A-Z]{3})(?![A-Za-z])/.exec(s)?.[1]
  if (code && CODES.has(code)) return code
  const dollar = /(?:^|[^A-Za-z])([A-Z]{1,2})\$/.exec(s)?.[1]
  if (dollar) return DOLLARS[dollar]
  const symbol = /\p{Sc}/u.exec(s)?.[0]
  return symbol && SYMBOLS[symbol]
}

const AFFIX = String.raw`(?:[A-Z]{1,3}\$|\p{Sc}|(?:${[...CODES].join('|')})(?![A-Za-z])|kr\.?|zł|Kč|Ft)`
const LEAD = new RegExp(`^${AFFIX}\\s*`, 'u')
const TRAIL = new RegExp(`\\s*${AFFIX}$`, 'u')
const GROUPED = { '.': /^\d{1,3}(?:([,'’ ])\d{2,3})(?:\1\d{2,3})*(?<=\d{3})(?:\.\d*)?$/, ',': /^\d{1,3}(?:([.'’ ])\d{2,3})(?:\1\d{2,3})*(?<=\d{3})(?:,\d*)?$/ }
const PLAIN = { '.': /^(?:\d+\.?\d*|\.\d+)$/, ',': /^(?:\d+,?\d*|,\d+)$/ }

/**
 * Reads a printed number exactly. Null when the text is not wholly a number in the given style:
 * "12,34" is an error where the point is the decimal mark, never 1234.
 */
export const parseNumber = (input: string, decimal: '.' | ',' = '.'): Decimal | null => {
  let s = input.replace(/[\u00a0\u202f\u2007\u2009]/g, ' ').replace(/[−–‒]/g, '-').trim()
  if (!s || s.length > 60) return null
  if (/^[+-]?\d(?:\.\d+)?e[+-]?\d{1,2}$/i.test(s)) return new D(s).toFixed()
  let negative = false
  const parens = /^(.{0,5}?)\((.+)\)(.{0,5})$/.exec(s)
  if (parens) {
    negative = true
    s = `${parens[1].trim()}${parens[2].trim()}${parens[3].trim()}`
  }
  const suffix = /\s*(CR|DR)\.?$/i.exec(s)
  if (suffix) {
    s = s.slice(0, suffix.index)
    if (/dr/i.test(suffix[1])) negative = true
  }
  // One sign, before or after the currency, or trailing.
  let signs = 0
  const takeSign = () => {
    const m = /^([+-])\s*/.exec(s)
    if (!m) return
    signs++
    if (m[1] === '-') negative = true
    s = s.slice(m[0].length)
  }
  takeSign()
  s = s.replace(LEAD, '')
  takeSign()
  s = s.replace(TRAIL, '')
  const trailing = /\s*([+-])$/.exec(s)
  if (trailing) {
    signs++
    if (trailing[1] === '-') negative = true
    s = s.slice(0, trailing.index).replace(TRAIL, '')
  }
  if (signs > 1 || !(PLAIN[decimal].test(s) || GROUPED[decimal].test(s))) return null
  s = s.replace(decimal === '.' ? /[,'’ ]/g : /[.'’ ]/g, '').replace(',', '.')
  const value = new D(s)
  return (negative && !value.isZero() ? value.neg() : value).toFixed()
}

/** Whole cents, rounded half away from zero. `exact` is false when a fraction of a cent was lost. */
export const toCents = (value: Decimal | Big): { cents: Cents; exact: boolean } | null => {
  const hundredths = new D(value).times(100)
  const whole = hundredths.toDecimalPlaces(0, Big.ROUND_HALF_UP)
  const cents = whole.toNumber() || 0
  return Number.isSafeInteger(cents) ? { cents, exact: whole.eq(hundredths) } : null
}

export const abs = (d: Decimal): Decimal => new D(d).abs().toFixed()
export const isNegative = (d: Decimal | undefined) => !!d && d.startsWith('-')
export const isZero = (d: Decimal | undefined) => d !== undefined && new D(d).isZero()

/**
 * Decides from all numbers in a file whether the comma or the point is the decimal mark.
 * "1.234" alone proves nothing, so it is reported as ambiguous.
 */
export const detectDecimalMark = (values: Iterable<string>, commaDelimited = true): { decimal: '.' | ','; ambiguous: boolean } => {
  let comma = 0
  let point = 0
  let unclear = 0
  for (const v of values) {
    const s = v.replace(/[^\d.,]/g, '')
    if (!/[.,]/.test(s)) continue
    if (/^\d*,\d{1,2}$|^\d*,\d{4,}$|\d\.\d{3},\d|\d\.\d{3}\.\d{3}/.test(s)) comma++
    else if (/^\d*\.\d{1,2}$|^\d*\.\d{4,}$|\d,\d{3}\.\d|\d,\d{3},\d{3}|^0\.\d+$/.test(s)) point++
    // A quoted "1,234" in a comma-delimited file is an English thousand.
    else if (/^\d{1,3}\.\d{3}$/.test(s) || (/^\d{1,3},\d{3}$/.test(s) && !commaDelimited)) unclear++
  }
  if (comma && point) return { decimal: comma > point ? ',' : '.', ambiguous: true }
  if (comma || point) return { decimal: comma ? ',' : '.', ambiguous: false }
  return { decimal: '.', ambiguous: unclear > 0 }
}

/** Half of the last printed digit. Trailing zeros are gone by now, so at least `least` decimals are assumed. */
const half = (d: Decimal, least: number) => new D(10).pow(-Math.max(least, d.split('.')[1]?.length ?? 0)).div(2)

/**
 * Compares quantity × price with a stated total, allowing only for the rounding of the printed figures.
 * Bonds are quoted per 100 of face value and options per share of a 100-share contract.
 */
export const checkTotal = (quantity: Decimal, price: Decimal, total: Cents, extras: Cents[] = []): 'match' | 'per-hundred' | 'contract' | 'mismatch' => {
  const q = new D(quantity).abs()
  const p = new D(price).abs()
  const slack = q.times(half(price, 2)).plus(quantity.includes('.') ? p.times(half(quantity, 3)) : 0).plus('0.02')
  const stated = new D(Math.abs(total)).div(100)
  const extra = extras.reduce((s, e) => s.plus(new D(Math.abs(e)).div(100)), new D(0))
  // Fees raise the cost of a purchase and lower the proceeds of a sale, so either side is fine.
  const near = (value: Big, by: Big) => value.minus(stated).abs().minus(extra).abs().lte(by) || value.minus(stated).abs().lte(by)
  const value = q.times(p)
  if (near(value, slack)) return 'match'
  if (near(value.div(100), slack.div(100).plus('0.02'))) return 'per-hundred'
  if (near(value.times(100), slack.times(100))) return 'contract'
  return 'mismatch'
}
