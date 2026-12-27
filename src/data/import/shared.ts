import { daysInMonth, iso } from '@/core/dates'
import type { Cents, ISODate } from '@/core/types'

export type ImportFormat = 'csv' | 'ofx' | 'qif'
export type DateOrder = 'mdy' | 'dmy' | 'ymd'

export interface DraftSplit { category?: string; amount: Cents; note?: string }

/** One parsed row. `amount` is signed from the account's point of view: negative leaves the account. */
export interface DraftTransaction {
  /** 1-based line in the source file. */
  line: number
  date: ISODate
  amount: Cents
  payee: string
  memo?: string
  /** Category name exactly as written in the file. */
  category?: string
  /** Name of the other account when the file marks the row as a transfer (QIF). */
  transferAccount?: string
  splits?: DraftSplit[]
  /** Bank-assigned id (OFX FITID). */
  fitId?: string
  checkNumber?: string
  /** Account name or number, when the file holds more than one. */
  sourceAccount?: string
}

export interface RowError { line: number; message: string; raw: string }

export interface ParsedImport {
  format: ImportFormat
  drafts: DraftTransaction[]
  /** Rows that could not be used. The remaining rows are still importable. */
  errors: RowError[]
  warnings: string[]
  /** Accounts named in the file. More than one means `sourceAccount` should be used to choose. */
  sourceAccounts: string[]
  /** True when no date shows whether the day or the month comes first; `dateOrder` is then a guess. */
  dateOrderAmbiguous: boolean
  dateOrder: DateOrder
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const fullYear = (y: string) => (y.length > 2 ? Number(y) : Number(y) + (Number(y) < 70 ? 2000 : 1900))
const valid = (y: number, m: number, d: number): ISODate | null =>
  y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(iso(y, m, 1).slice(0, 7)) ? iso(y, m, d) : null

const TIME = /[T\s,]+\d{1,2}:\d{2}.*$/i
const clean = (s: string) => s.trim().replace(TIME, '').replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '')
/** The three numbers of a purely numeric date. Quicken writes 1/ 2'26. */
const numeric = (s: string) => /^(\d{1,4})\s*[/.\-'\s]\s*(\d{1,2})\s*[/.\-'\s]\s*(\d{1,4})$/.exec(clean(s))

export const parseDate = (input: string, order: DateOrder): ISODate | null => {
  const s = clean(input)
  const compact = /^(\d{8})$/.exec(s)
  if (compact) {
    const n = (from: number, to: number) => Number(s.slice(from, to))
    const ymd = valid(n(0, 4), n(4, 6), n(6, 8))
    if (ymd && order === 'ymd') return ymd
    return (order === 'dmy' ? valid(n(4, 8), n(2, 4), n(0, 2)) : order === 'mdy' ? valid(n(4, 8), n(0, 2), n(2, 4)) : null) ?? ymd
  }
  const m = numeric(s)
  if (m) {
    const [, a, b, c] = m
    if (a.length > 2) return a.length === 4 ? valid(Number(a), Number(b), Number(c)) : null
    if (c.length === 3 || c.length === 1) return null
    if (order === 'ymd') return c.length === 2 ? valid(fullYear(a), Number(b), Number(c)) : null
    return order === 'dmy' ? valid(fullYear(c), Number(b), Number(a)) : valid(fullYear(c), Number(a), Number(b))
  }
  const words = /^(\d{1,2})[\s\-/.]+([a-z]{3,9})\.?[\s\-/.,]+(\d{4}|\d{2})$/i.exec(s)
  const american = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}|\d{2})$/i.exec(s)
  if (!words && !american) return null
  const [day, name, year] = words ? [words[1], words[2], words[3]] : [american![2], american![1], american![3]]
  return valid(fullYear(year), MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1, Number(day))
}

/** Looks at every date in the file: a number above 12 can only be a day. */
export const detectDateOrder = (values: string[], fallback: 'mdy' | 'dmy' = 'mdy'): { order: DateOrder; ambiguous: boolean } => {
  let ambiguous = false
  let mdy = 0
  let dmy = 0
  let ymd = 0
  for (const v of values) {
    const s = clean(v)
    const compact = /^\d{8}$/.test(s)
    if (compact && parseDate(s, 'ymd')) { ymd++; continue }
    const m = compact ? [s, s.slice(0, 2), s.slice(2, 4), s.slice(4)] : numeric(s)
    if (!m) continue
    const a = Number(m[1])
    const b = Number(m[2])
    if (m[1].length === 4) ymd++
    else if (a > 31 && m[3].length <= 2) ymd++
    else if (a > 12 && a <= 31 && b <= 12) dmy++
    else if (b > 12 && b <= 31 && a <= 12) mdy++
    else if (a !== b) ambiguous = true
  }
  const best = Math.max(mdy, dmy, ymd)
  if (!best) return { order: fallback, ambiguous }
  return { order: best === ymd ? 'ymd' : best === mdy ? 'mdy' : 'dmy', ambiguous: mdy > 0 && dmy > 0 }
}

/** Decides from a whole column whether "1.234" or "1,234" groups thousands. */
export const detectDecimal = (values: string[]): '.' | ',' => {
  let score = 0
  for (const v of values) {
    const s = v.replace(/[^\d.,]/g, '')
    if (/,\d{1,2}$/.test(s) || /\.\d{3},/.test(s)) score--
    else if (/\.\d{1,2}$/.test(s) || /,\d{3}\./.test(s)) score++
  }
  return score < 0 ? ',' : '.'
}

/** Uses the file's own number format, never the ledger locale. Text that merely contains digits is not an amount. */
export const parseAmount = (input: string, decimal: '.' | ',' = '.'): Cents | null => {
  let s = input.trim().replace(/[−–]/g, '-')
  const suffix = /\s*(CR|DR)\.?$/i.exec(s)
  if (suffix) s = s.slice(0, suffix.index)
  s = s.replace(/^([-+(]?)\s*[A-Z]{3}\s*/, '$1').replace(/\s*[A-Z]{3}(\)?)$/, '$1')
  if (!/^[-+(]*\s*[^\w\s.,()+-]{0,3}\s*[-+]?\s*\d[\d.,'’\s]*[^\w\s.,()+-]{0,3}\s*[-+)]?$|^[-+(]*\s*[^\w\s.,()+-]{0,3}\s*[-+]?[.,]\d+\)?$/.test(s)) return null
  s = decimal === ',' ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  if ((s.match(/\./g) ?? []).length > 1) return null
  const size = Math.round(Number(s.replace(/[^\d.]/g, '')) * 100 + 1e-7)
  if (!Number.isSafeInteger(size)) return null
  const value = size && (/^\(.*\)$/.test(s) || /^\D*-/.test(s) || /-$/.test(s)) ? -size : size
  return suffix && /dr/i.test(suffix[1]) ? -Math.abs(value) || 0 : value
}

/** Collapses whitespace and removes the apostrophe our own CSV export adds as a formula guard. */
export const tidy = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().replace(/^'(?=\s*[=+\-@＝＋－＠])/, '')

/** Drops keys that are undefined or empty so drafts stay small and comparable. */
export const compactDraft = (d: DraftTransaction): DraftTransaction =>
  Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined && v !== '')) as unknown as DraftTransaction

export const AMBIGUOUS_DATES = 'The dates could be read as month first or day first. Check the order before importing.'
