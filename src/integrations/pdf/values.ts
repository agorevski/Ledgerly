import { Decimal } from 'decimal.js'
import { addDays, daysInMonth, iso } from '@/core/dates'
import type { Cents, Decimal as DecimalText, ISODate } from '@/core/types'

export type DecimalMark = '.' | ','
export type DayOrder = 'mdy' | 'dmy'
export interface Money { cents: Cents; /** How the sign was printed; undefined when the amount carries none. */ sign?: '-' | '+' | 'CR' | 'DR' }

const MONEY = /^([-+]?)(\(?)([-+]?)([$£€]?)([-+]?)(\d{1,3}(?:,\d{3}){1,4}|\d{1,12})?\.(\d{2})(\)?)([-+]?)(CR|DR)?$/i
const NUMBER = /^([-+]?)(\(?)([$£€]?)([-+]?)(\d{1,3}(?:,\d{3}){1,6}|\d{1,20})?(\.\d{1,10})?(\)?)([-+]?)$/

export const normal = (text: string, mark: DecimalMark) => {
  const s = text.replace(/[−–—]/g, '-').replace(/\s/g, '')
  return mark === '.' ? s : s.replace(/[.,]/g, (c) => (c === '.' ? ',' : '.'))
}

/** Only amounts printed with two decimals. Anything else is not assumed to be money. */
export const parseMoney = (text: string, mark: DecimalMark = '.'): Money | null => {
  const m = MONEY.exec(normal(text, mark))
  if (!m || (m[2] === '(') !== (m[8] === ')')) return null
  const signs = [m[1], m[3], m[5], m[9]].filter(Boolean)
  if (signs.length > 1) return null
  const magnitude = Number((m[6] ?? '0').replace(/,/g, '') + m[7])
  if (!Number.isSafeInteger(magnitude)) return null
  const sign = m[10] ? (m[10].toUpperCase() as 'CR' | 'DR') : m[2] || signs[0] === '-' ? '-' : signs[0] === '+' ? '+' : undefined
  if (m[10] && (signs.length || m[2])) return null
  return { cents: (sign === '-' || sign === 'DR') && magnitude ? -magnitude : magnitude, ...(sign ? { sign } : {}) }
}

export const parseNumber = (text: string, mark: DecimalMark = '.'): DecimalText | null => {
  const m = NUMBER.exec(normal(text, mark))
  if (!m || (!m[5] && !m[6]) || (m[2] === '(') !== (m[7] === ')')) return null
  const negative = m[2] || [m[1], m[4], m[8]].includes('-')
  return new Decimal(`${negative ? '-' : ''}${(m[5] ?? '0').replace(/,/g, '')}${m[6] ?? ''}`).toFixed()
}

/** Whole or two-decimal currency amount in a column known to hold money. */
export const parseColumnMoney = (text: string, mark: DecimalMark = '.'): Cents | null => {
  const money = parseMoney(text, mark)
  if (money) return money.cents
  const n = parseNumber(text, mark)
  if (n === null) return null
  const cents = new Decimal(n).times(100)
  return cents.isInteger() && Number.isSafeInteger(cents.toNumber()) ? cents.toNumber() : null
}

const decimalsOf = (text: string) => /\.(\d+)$/.exec(text)?.[1].length ?? 0

/** Whether quantity x price explains the value once rounding of every printed figure is allowed for. */
export const quantityPriceGap = (quantity: DecimalText, price: DecimalText, printedPrice: string, value: Cents) => {
  const q = new Decimal(quantity).abs()
  const p = new Decimal(price).abs()
  const product = q.times(p).times(100)
  const half = (digits: number) => new Decimal(10).pow(-digits).div(2)
  const slack = q.times(half(decimalsOf(printedPrice))).plus(p.times(half(Math.max(3, decimalsOf(quantity))))).times(100).plus(1)
  const difference = new Decimal(Math.abs(value)).minus(product)
  return { agrees: difference.abs().lte(slack), expected: product.round().toNumber(), difference: difference.round().toNumber() }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const monthNumber = (name: string) => {
  const s = name.toLowerCase()
  const i = MONTHS.indexOf(s.slice(0, 3))
  return i >= 0 && (s === MONTHS[i] || s === NAMES[i] || s === 'sept') ? i + 1 : 0
}

/** A date as printed. `a` and `b` are used when the text does not say which is the day. */
export interface PrintedDate { year?: number; month?: number; day?: number; a?: number; b?: number }

const year4 = (s: string | undefined) => (s === undefined ? undefined : s.length === 4 ? Number(s) : 2000 + Number(s))

export const readDate = (text: string): PrintedDate | null => {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text)
  if (m) return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }
  m = /^(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}|\d{2}))?$/.exec(text) ?? /^(\d{1,2})(\.)(\d{1,2})\.(\d{4}|\d{2})$/.exec(text)
  if (m) return { a: Number(m[1]), b: Number(m[3]), ...(m[4] ? { year: year4(m[4]) } : {}) }
  m = /^([a-z]{3,9})\.?[\s-]?(\d{1,2})(?:st|nd|rd|th)?(?:,|,?\s(\d{4}))?$/i.exec(text)
  if (m && monthNumber(m[1])) return { month: monthNumber(m[1]), day: Number(m[2]), ...(m[3] ? { year: Number(m[3]) } : {}) }
  m = /^(\d{1,2})(?:st|nd|rd|th)?([\s-]?)([a-z]{3,9})\.?,?(?:[\s-](\d{4}|\d{2}))?$/i.exec(text)
  if (m && monthNumber(m[3])) return { month: monthNumber(m[3]), day: Number(m[1]), ...(m[4] ? { year: year4(m[4]) } : {}) }
  return null
}

const make = (y: number, m: number, d: number): ISODate | null =>
  y >= 1980 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(iso(y, m, 1).slice(0, 7)) ? iso(y, m, d) : null

export const monthDay = (p: PrintedDate, order: DayOrder): { month: number; day: number } =>
  p.month !== undefined ? { month: p.month, day: p.day! } : order === 'mdy' ? { month: p.a!, day: p.b! } : { month: p.b!, day: p.a! }

export const isPossible = (p: PrintedDate, order: DayOrder) => {
  const { month, day } = monthDay(p, order)
  return make(p.year ?? 2024, month, day) !== null
}

export interface Period { from?: ISODate; to?: ISODate }

/**
 * Dates without a year take the latest year that does not put them after the statement ends,
 * so 12/28 on a statement ending 01/15/2026 is 2025. Without a statement date the year stays unknown.
 */
export const resolveDate = (p: PrintedDate, order: DayOrder, period: Period): ISODate | null => {
  const { month, day } = monthDay(p, order)
  if (p.year !== undefined) return make(p.year, month, day)
  if (!period.to) return null
  const latest = addDays(period.to, 5)
  const y = Number(period.to.slice(0, 4))
  for (const year of [y + 1, y, y - 1]) {
    const d = make(year, month, day)
    if (d && d <= latest) return d
  }
  return null
}
