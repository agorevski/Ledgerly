import { detectDelimiter, parseCsv } from '@/data/import/csv'
import { parseDate, tidy } from '@/data/import/shared'
import { checkCells, checkRows, ImportError } from './errors'
import type { Limits } from './errors'
import { categoryFromTitles, isKnownTitle, normalTitle } from './fields'
import { parseNumber } from './numbers'
import { countLines, countOf } from './text'

/** Rows of text from a CSV file or one sheet. Blank rows are left out; `lines` keeps the source numbering. */
export interface Table {
  rows: string[][]
  lines: number[]
  delimiter?: string
  encoding?: string
  sheets?: string[]
  sheet?: string
  /** Facts about reading the table that the user should know. */
  notes: string[]
  unterminated?: boolean
}

export const csvTable = (text: string, limits: Limits, delimiter?: string): Table => {
  // Quoted line breaks and delimiters make these overestimates, so they are only a first guard with some slack.
  const count = countLines(text)
  checkRows(count, limits.rows * 4)
  delimiter ??= detectDelimiter(text)
  checkCells(countOf(text, delimiter) + count, limits.cells * 2)
  const declared = /^\uFEFF?sep=.\r?\n/i.test(text)
  const t = parseCsv(text, delimiter)
  if (declared) { t.rows.shift(); t.lines.shift() }
  return checkTable({ rows: t.rows, lines: t.lines, delimiter: t.delimiter, notes: [], unterminated: t.unterminated }, limits)
}

export const checkTable = (table: Table, limits: Limits): Table => {
  if (!table.rows.length) throw new ImportError('empty', 'The file has no data.')
  checkRows(table.rows.length, limits.rows)
  if (table.rows.some((r) => r.length > limits.columns)) throw new ImportError('malformed', `The file has more than ${limits.columns} columns. Check the delimiter.`)
  checkCells(table.rows.reduce((n, r) => n + r.length, 0), limits.cells)
  return table
}

/** The value of a cell without padding, the ="001" wrapper or the apostrophe spreadsheets use to stop formulas. */
export const cellText = (row: string[], i: number | undefined): string => {
  if (i === undefined || i < 0) return ''
  const s = row[i] ?? ''
  const guarded = /^\s*="(.*)"\s*$/.exec(s)
  return tidy(guarded ? guarded[1] : s)
}

export const isDateText = (s: string) => (['mdy', 'dmy', 'ymd'] as const).some((o) => parseDate(s, o) !== null)
export const isNumberText = (s: string) => parseNumber(s, '.') !== null || parseNumber(s, ',') !== null

/** Titles do not start with a digit or contain one-off sentences. */
const couldBeTitle = (s: string) => s.length <= 80 && !/^[^\p{L}]*\d/u.test(s) || /^401/.test(s)

export interface Section { headerRow: number; end: number; titles: string[] }

const trimEnd = (row: string[]) => {
  let n = row.length
  while (n && !row[n - 1].trim()) n--
  return row.slice(0, n)
}
const headerTitles = (row: string[]): string[] | null => {
  let known = 0
  let filled = 0
  for (const c of row) {
    const s = c.trim()
    if (!s) continue
    if (!couldBeTitle(s)) return null
    filled++
    if (isKnownTitle(s)) known++
  }
  if (known < 2 || known * 3 < filled) return null
  const titles = trimEnd(row).map((c) => c.trim())
  return known >= 3 || categoryFromTitles(titles) ? titles : null
}
const filledCount = (row: string[]) => row.reduce((n, c) => n + (c.trim() ? 1 : 0), 0)

/** Finds every table in the file. A header repeated on each printed page continues the same table. */
export const findSections = (table: Table): Section[] => {
  const sections: Section[] = []
  table.rows.forEach((row, i) => {
    const titles = headerTitles(row)
    if (!titles) return
    const last = sections[sections.length - 1]
    const labelled = !!last && i - 1 > last.headerRow && filledCount(table.rows[i - 1]) === 1
    if (last && !labelled && tableSignature(last.titles) === tableSignature(titles)) return
    if (last) last.end = i
    sections.push({ headerRow: i, end: table.rows.length, titles })
  })
  return sections
}

/** A header in unknown words: text above a row that holds a date or a number. */
export const guessHeader = (table: Table): number => {
  for (let i = 0; i < Math.min(table.rows.length - 1, 30); i++) {
    const row = table.rows[i].map((c) => c.trim())
    const next = table.rows[i + 1]
    const filled = row.filter(Boolean)
    if (filled.length < 2 || new Set(filled).size !== filled.length || !filled.every(couldBeTitle)) continue
    if (filled.length >= filledCount(next) - 1 && next.some((c) => c.trim() && isDateText(c.trim())) && next.some((c) => c.trim() && isNumberText(c.trim()))) return i
  }
  return -1
}

/** Recognises the same layout again, whatever the delimiter or file type. */
export const tableSignature = (titles: string[]) => `titles:${trimEnd(titles).map(normalTitle).join('|')}`.slice(0, 2000)

/** Without titles, the kind of value in each column is all there is to compare. */
export const shapeSignature = (rows: string[][]) => {
  const sample = rows.slice(0, 40)
  const width = Math.max(0, ...sample.map((r) => trimEnd(r).length))
  const kinds = Array.from({ length: width }, (_, i) => {
    const values = sample.map((r) => (r[i] ?? '').trim()).filter(Boolean)
    if (!values.length) return '-'
    const most = (test: (s: string) => boolean) => values.filter(test).length > values.length * 0.8
    if (most(isDateText)) return 'date'
    if (most(isNumberText)) return 'number'
    return new Set(values).size === 1 && values[0].length < 4 && values.length > 2 ? `"${values[0]}"` : 'text'
  })
  return `shape:${kinds.join('|')}`
}
