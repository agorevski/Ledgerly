import { AMBIGUOUS_DATES, compactDraft, detectDateOrder, detectDecimal, parseAmount, parseDate, tidy } from './shared'
import type { DateOrder, DraftTransaction, ParsedImport, RowError } from './shared'

export interface CsvTable {
  delimiter: string
  rows: string[][]
  /** 1-based source line on which each row starts. */
  lines: number[]
  /** A quote was opened and never closed. */
  unterminated: boolean
}

/** Column indexes into the table, plus how to read them. */
export interface CsvMapping {
  /** Index of the header row, or -1 when the file has none. Rows up to and including it are skipped. */
  headerRow: number
  date: number
  payee: number
  /** Single signed column. Ignored when debit or credit is set. */
  amount?: number
  debit?: number
  credit?: number
  memo?: number
  category?: number
  /** Column holding words such as Debit or Credit, for files whose amounts are unsigned. */
  type?: number
  dateOrder: DateOrder
  decimal: '.' | ','
  /** Flip every sign: some card exports list purchases as positive. */
  invert: boolean
}

export interface CsvAnalysis {
  table: CsvTable
  /** Column titles, or "Column 1" and so on. */
  headers: string[]
  mapping: CsvMapping
  dateOrderAmbiguous: boolean
  /** Amounts are mostly positive in a single column, so the user may want `invert`. */
  suggestInvert: boolean
  /** The required columns were found. When false the user has to choose them. */
  complete: boolean
}

const DELIMITERS = [',', ';', '\t', '|']

export const parseCsv = (input: string, delimiter = detectDelimiter(input)): CsvTable => {
  const text = input.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  const lines: number[] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  const endRow = () => {
    row.push(cell)
    if (row.some((c) => c.trim())) {
      rows.push(row)
      lines.push(rowLine)
    }
    row = []
    cell = ''
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (c === '"' && !cell.trim()) {
      cell = ''
      quoted = true
    } else if (c === delimiter) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') continue
      endRow()
      rowLine = line
    } else cell += c
  }
  endRow()
  return { delimiter, rows, lines, unterminated: quoted }
}

/** Picks the delimiter that gives the most rows with the same number of columns. */
export function detectDelimiter(input: string): string {
  const text = input.replace(/^\uFEFF/, '')
  const declared = /^sep=(.)\r?\n/i.exec(text)
  if (declared) return declared[1]
  let sample = text
  if (text.length > 20000) sample = text.slice(0, text.lastIndexOf('\n', 20000) + 1 || 20000)
  let best = ','
  let bestScore = 0
  for (const d of DELIMITERS) {
    const widths = new Map<number, number>()
    for (const r of parseCsv(sample, d).rows) if (r.length > 1) widths.set(r.length, (widths.get(r.length) ?? 0) + 1)
    for (const [width, count] of widths) {
      const score = count * 100 + width
      if (score > bestScore) { bestScore = score; best = d }
    }
  }
  return best
}

type Field = 'date' | 'payee' | 'amount' | 'debit' | 'credit' | 'memo' | 'category' | 'type'
/** Best match first. */
const TITLES: Record<Field, string[]> = {
  date: ['transaction date', 'trans date', 'date', 'purchase date', 'booking date', 'posting date', 'posted date', 'post date', 'date posted', 'value date', 'completed date', 'started date', 'datum', 'fecha'],
  payee: ['payee', 'merchant', 'merchant name', 'name', 'description', 'transaction description', 'original description', 'details', 'transaction details', 'narrative', 'counterparty', 'beneficiary', 'memo', 'reference'],
  amount: ['amount', 'transaction amount', 'amount usd', 'value', 'net amount', 'betrag', 'importe', 'sum'],
  debit: ['debit', 'debit amount', 'withdrawal', 'withdrawals', 'withdrawal amount', 'money out', 'paid out', 'amount debit', 'outflow', 'charges'],
  credit: ['credit', 'credit amount', 'deposit', 'deposits', 'deposit amount', 'money in', 'paid in', 'amount credit', 'inflow', 'payments'],
  memo: ['memo', 'notes', 'note', 'extended description', 'additional info', 'comment', 'comments', 'reference', 'description', 'details'],
  category: ['category', 'categories', 'category name'],
  type: ['type', 'transaction type', 'debit credit', 'credit debit', 'dr cr', 'cr dr', 'debit or credit', 'credit or debit', 'credit debit indicator'],
}
const normalTitle = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^\p{L}\d]+/gu, ' ').trim()

const matchHeader = (row: string[]): Partial<Record<Field, number>> => {
  const titles = row.map(normalTitle)
  const found: Partial<Record<Field, number>> = {}
  const used = new Set<number>()
  for (const field of ['date', 'debit', 'credit', 'amount', 'payee', 'category', 'type', 'memo'] as Field[]) {
    for (const title of TITLES[field]) {
      const i = titles.findIndex((t, at) => t === title && !used.has(at))
      if (i < 0) continue
      found[field] = i
      used.add(i)
      break
    }
  }
  return found
}

const isDate = (s: string) => (['mdy', 'dmy', 'ymd'] as const).some((o) => parseDate(s, o))
const isAmount = (s: string) => parseAmount(s, '.') !== null || parseAmount(s, ',') !== null
const DEBIT_WORD = /^(debit|dr|d|withdrawal|purchase|sale|payment out|expense|fee|out)$/i
const CREDIT_WORD = /^(credit|cr|c|deposit|refund|return|payment|income|in)$/i

/** For files without a header row, decides from the values. */
const inferColumns = (rows: string[][]): Partial<Record<Field, number>> => {
  const sample = rows.slice(0, 50)
  const width = Math.max(0, ...sample.map((r) => r.length))
  const share = (i: number, test: (s: string) => boolean) => {
    const filled = sample.map((r) => r[i]?.trim() ?? '').filter(Boolean)
    return filled.length ? filled.filter(test).length / filled.length : 0
  }
  const columns = Array.from({ length: width }, (_, i) => i)
  const date = columns.find((i) => share(i, isDate) > 0.7)
  const numbers = columns.filter((i) => i !== date && share(i, isAmount) > 0.7)
  const amount = numbers.find((i) => share(i, (s) => /[.,]\d{1,2}\D*$/.test(s)) > 0.5) ?? numbers[0]
  const length = (i: number) => sample.reduce((s, r) => s + (r[i]?.trim().length ?? 0), 0)
  const payee = columns.filter((i) => i !== date && !numbers.includes(i)).sort((a, b) => length(b) - length(a))[0]
  return { date, amount, payee }
}

export const analyzeCsv = (text: string, options: { delimiter?: string; fallbackDateOrder?: 'mdy' | 'dmy' } = {}): CsvAnalysis => {
  const table = parseCsv(text, options.delimiter)
  // Banks often put account details above the header.
  const scores = table.rows.slice(0, 25).map((r) => {
    const f = matchHeader(r)
    return f.date !== undefined && (f.amount ?? f.debit ?? f.credit ?? f.payee) !== undefined ? Object.keys(f).length : 0
  })
  const top = Math.max(0, ...scores)
  const headerRow = top >= 2 ? scores.indexOf(top) : -1
  const body = table.rows.slice(headerRow + 1)
  const columns = headerRow >= 0 ? matchHeader(table.rows[headerRow]) : inferColumns(body)
  const width = Math.max(0, ...table.rows.map((r) => r.length))
  const headers = Array.from({ length: width }, (_, i) => (headerRow >= 0 && table.rows[headerRow][i]?.trim()) || `Column ${i + 1}`)
  const column = (i: number | undefined) => (i === undefined ? [] : body.map((r) => r[i] ?? ''))

  const { order, ambiguous } = detectDateOrder(column(columns.date), options.fallbackDateOrder)
  const hasPair = columns.debit !== undefined || columns.credit !== undefined
  const decimal = detectDecimal([columns.amount, columns.debit, columns.credit].flatMap(column))
  const amounts = hasPair ? [] : column(columns.amount).map((v) => parseAmount(v, decimal)).filter((v): v is number => !!v)
  const positive = amounts.filter((v) => v > 0).length
  const words = column(columns.type).filter((v) => DEBIT_WORD.test(v.trim()) || CREDIT_WORD.test(v.trim())).length
  const useType = !hasPair && words > body.length / 2 && positive === amounts.length
  const mapping: CsvMapping = {
    headerRow, date: columns.date ?? -1, payee: columns.payee ?? -1, dateOrder: order, decimal, invert: false,
    ...(hasPair ? {} : { amount: columns.amount }),
    ...(columns.debit !== undefined ? { debit: columns.debit } : {}),
    ...(columns.credit !== undefined ? { credit: columns.credit } : {}),
    ...(columns.memo !== undefined ? { memo: columns.memo } : {}),
    ...(columns.category !== undefined ? { category: columns.category } : {}),
    ...(useType ? { type: columns.type } : {}),
  }
  return {
    table, headers, mapping, dateOrderAmbiguous: ambiguous,
    suggestInvert: !useType && amounts.length > 2 && positive / amounts.length > 0.7,
    complete: mapping.date >= 0 && mapping.payee >= 0 && (hasPair || mapping.amount !== undefined),
  }
}

/** Applies a mapping, which the user may have adjusted. */
export const csvToDrafts = (table: CsvTable, mapping: CsvMapping): Pick<ParsedImport, 'drafts' | 'errors'> => {
  const drafts: DraftTransaction[] = []
  const errors: RowError[] = []
  const rows = table.rows.slice(mapping.headerRow + 1)
  const pair = mapping.debit !== undefined || mapping.credit !== undefined
  const read = (row: string[], i: number | undefined) => (i === undefined || i < 0 ? '' : (row[i] ?? '').trim())
  // A debit column may list withdrawals as 12.00 or -12.00. If any are positive, a negative one is a reversal.
  const debitsPositive = rows.some((r) => (parseAmount(read(r, mapping.debit), mapping.decimal) ?? 0) > 0)

  rows.forEach((row, i) => {
    const line = table.lines[mapping.headerRow + 1 + i]
    const fail = (message: string) => void errors.push({ line, message, raw: row.join(table.delimiter) })
    const rawDate = read(row, mapping.date)
    const date = parseDate(rawDate, mapping.dateOrder)
    if (!date) return fail(rawDate ? `"${rawDate}" is not a valid date` : 'The date is missing')

    let amount: number | null
    if (pair) {
      const rawDebit = read(row, mapping.debit)
      const rawCredit = read(row, mapping.credit)
      const debit = rawDebit ? parseAmount(rawDebit, mapping.decimal) : 0
      const credit = rawCredit ? parseAmount(rawCredit, mapping.decimal) : 0
      if (!rawDebit && !rawCredit) return fail('Both the debit and credit amounts are empty')
      if (debit === null || credit === null) return fail(`"${debit === null ? rawDebit : rawCredit}" is not a valid amount`)
      amount = credit - (debitsPositive ? debit : -debit)
    } else {
      const raw = read(row, mapping.amount)
      amount = parseAmount(raw, mapping.decimal)
      if (amount === null) return fail(raw ? `"${raw}" is not a valid amount` : 'The amount is missing')
      if (mapping.type !== undefined && DEBIT_WORD.test(read(row, mapping.type))) amount = -Math.abs(amount)
    }
    if (!amount) return fail('The amount is zero')
    if (mapping.invert) amount = -amount

    const memo = tidy(read(row, mapping.memo))
    const payee = tidy(read(row, mapping.payee)) || memo || 'Unknown payee'
    drafts.push(compactDraft({ line, date, amount, payee, memo: memo === payee ? '' : memo, category: tidy(read(row, mapping.category)) }))
  })
  if (table.unterminated) errors.push({ line: table.lines[table.lines.length - 1] ?? 1, message: 'A quoted value is never closed, so rows after this one may be missing', raw: '' })
  return { drafts, errors }
}

export const parseCsvImport = (text: string, options?: { mapping?: CsvMapping; delimiter?: string; fallbackDateOrder?: 'mdy' | 'dmy' }): ParsedImport => {
  const analysis = analyzeCsv(text, options)
  const mapping = options?.mapping ?? analysis.mapping
  const complete = !!options?.mapping || analysis.complete
  const ambiguous = analysis.dateOrderAmbiguous && !options?.mapping
  const warnings: string[] = []
  if (!analysis.table.rows.length) warnings.push('The file is empty.')
  else if (!complete) warnings.push('Choose which columns hold the date, payee and amount.')
  if (ambiguous) warnings.push(AMBIGUOUS_DATES)
  if (analysis.suggestInvert && !mapping.invert) warnings.push('Most amounts are positive. If this is a card statement, turn on "Reverse signs".')
  return {
    format: 'csv', ...(complete ? csvToDrafts(analysis.table, mapping) : { drafts: [], errors: [] }),
    warnings, sourceAccounts: [], dateOrder: mapping.dateOrder, dateOrderAmbiguous: ambiguous,
  }
}
