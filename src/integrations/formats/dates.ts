import { daysInMonth, iso } from '@/core/dates'
import type { ISODate } from '@/core/types'

export type DateOrder = 'mdy' | 'dmy' | 'ymd'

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

/** Collapses whitespace and removes the apostrophe our own CSV export adds as a formula guard. */
export const tidy = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().replace(/^'(?=\s*[=+\-@＝＋－＠])/, '')

export const AMBIGUOUS_DATES = 'The dates could be read as month first or day first. Check the order before importing.'
