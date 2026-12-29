import type { ExposureDimension } from '@/core/types'
import { isListed, problemsIn, SYMBOL, type FundFile } from './exposure-format.ts'
import { EXPOSURE_KEYS } from './exposure-keys.ts'

/**
 * Reads and writes data/exposure/stocks.csv and data/exposure/funds.csv, with one row for each symbol. Run by plain Node, like exposure-format.ts.
 * The only definition of their format: .github/skills/fund-data/scripts/table.py reads and writes them through this file.
 */
export const TABLES = ['stocks.csv', 'funds.csv'] as const
export type FundTableName = (typeof TABLES)[number]

const FIRST = ['symbol', 'name', 'local', 'asOf']
const ORIGIN = ['fetchedOn', 'updated_date', 'sourceUrl', 'data_source', 'note']
/** A company has one value for each of these, so the cell holds the key itself. */
const STOCK_BREAKDOWNS: ExposureDimension[] = ['region', 'country', 'sector', 'industry', 'currency']
const BREAKDOWNS = Object.keys(EXPOSURE_KEYS) as ExposureDimension[]

export const COLUMNS: Record<FundTableName, string[]> = {
  'stocks.csv': [...FIRST, 'company', ...STOCK_BREAKDOWNS, ...ORIGIN],
  // A breakdown has a column for each key, such as country:US, that holds a fraction. Blank is unknown.
  'funds.csv': [...FIRST, 'expenseRatio', 'basis', ...ORIGIN, 'companies', ...BREAKDOWNS.flatMap((d) => EXPOSURE_KEYS[d].map((k) => `${d}:${k.key}`))],
}

/** One row, or a whole table that cannot be used. */
export interface Entry {
  /** Where it is, for people: "funds.csv: VTI". */
  file: string
  /** Missing when the problem is with the whole table, or the row does not say which symbol it is about. */
  symbol?: string
  /** Kept out of the app, because it is about a fund that is not listed. */
  local?: true
  fund?: FundFile
  problems: string[]
}

/** Strict, so that a damaged file is reported and never half understood. */
const parseRows = (input: string): { cells: string[]; line: number }[] => {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rows: { cells: string[]; line: number }[] = []
  let at = 0
  let line = 1
  while (at < text.length) {
    const cells: string[] = []
    const start = line
    for (;;) {
      let cell = ''
      if (text[at] === '"') {
        for (;;) {
          const end = text.indexOf('"', at + 1)
          if (end < 0) throw new Error(`has a quote on line ${line} that is never closed`)
          const part = text.slice(at + 1, end)
          line += part.split('\n').length - 1
          cell += part
          at = end + 1
          if (text[at] !== '"') break
          cell += '"'
        }
        if (at < text.length && text[at] !== ',' && text[at] !== '\n') throw new Error(`has text after a closing quote on line ${line}`)
      } else {
        const start = at
        while (at < text.length && text[at] !== ',' && text[at] !== '\n') at++
        cell = text.slice(start, at)
      }
      cells.push(cell.trim())
      if (text[at] !== ',') break
      at++
    }
    at++
    line++
    if (cells.some((c) => c)) rows.push({ cells, line: start })
  }
  return rows
}

const NUMBER = /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i
const toNumber = (text: string) => (NUMBER.test(text) ? Number(text) : Number.NaN)

/** "NVIDIA=0.0838; Apple=0.0737" */
const parseCompanies = (text: string, problems: string[]) => {
  const out = new Map<string, number>()
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    const at = part.lastIndexOf('=')
    const name = (at < 0 ? part : part.slice(0, at)).trim()
    if (out.has(name)) problems.push(`lists companies "${name}" twice`)
    out.set(name, at < 0 ? Number.NaN : toNumber(part.slice(at + 1).trim()))
  }
  return Object.fromEntries(out)
}

const toFund = (table: FundTableName, cell: (column: string) => string, problems: string[]): FundFile => {
  const text = (column: string) => cell(column) || undefined
  const weights: FundFile['weights'] = {}
  let companies: Record<string, number> | undefined
  if (table === 'stocks.csv') {
    for (const d of STOCK_BREAKDOWNS) if (cell(d)) weights[d] = { [cell(d)]: 1 }
    if (cell('company')) companies = { [cell('company')]: 1 }
  } else {
    for (const d of BREAKDOWNS) {
      const rows = EXPOSURE_KEYS[d].flatMap(({ key }) => (cell(`${d}:${key}`) ? [[key, toNumber(cell(`${d}:${key}`))] as const] : []))
      if (rows.length) weights[d] = Object.fromEntries(rows)
    }
    if (cell('companies')) companies = parseCompanies(cell('companies'), problems)
  }
  const fund = {
    symbol: cell('symbol'), name: cell('name'), asOf: cell('asOf'), sourceUrl: cell('sourceUrl'), fetchedOn: cell('fetchedOn'), updated_date: text('updated_date'),
    data_source: cell('data_source').split('|').map((s) => s.trim()).filter(Boolean), basis: text('basis') as FundFile['basis'], note: text('note'),
    expenseRatio: cell('expenseRatio') ? toNumber(cell('expenseRatio')) : undefined, weights, companies,
  }
  return Object.fromEntries(Object.entries(fund).filter(([, v]) => v !== undefined)) as unknown as FundFile
}

export type Cells = Record<string, string>

/** The cells of each row by column, or what is wrong with the table as a whole. */
const parseTable = (table: FundTableName, text: string): { rows: { cells: string[]; line: number }[]; header: string[] } | { problems: string[] } => {
  let rows: ReturnType<typeof parseRows>
  try { rows = parseRows(text) } catch (e) { return { problems: [(e as Error).message] } }
  const header = rows.shift()?.cells ?? []
  if (!header.includes('symbol')) return { problems: ['needs a first line with the names of the columns'] }
  const wrong = [
    ...header.filter((c) => !COLUMNS[table].includes(c)).map((c) => `has an unknown column "${c}"`),
    ...new Set(header.filter((c, i) => header.indexOf(c) !== i).map((c) => `has the column "${c}" twice`)),
  ]
  return wrong.length ? { problems: wrong } : { rows, header }
}

/** `keep` keeps the fund of a row with problems too, so that the scripts can repair it. The app never uses such a row. */
const readTable = (table: FundTableName, text: string, today: string, keep: boolean): Entry[] => {
  const parsed = parseTable(table, text)
  if ('problems' in parsed) return [{ file: table, problems: parsed.problems }]
  const { rows, header } = parsed
  const at = new Map(header.map((c, i) => [c, i]))
  return rows.map(({ cells, line }) => {
    const cell = (column: string) => cells[at.get(column) ?? -1] ?? ''
    const symbol = SYMBOL.test(cell('symbol')) ? cell('symbol') : undefined
    const problems: string[] = []
    const row = { file: symbol ? `${table}: ${symbol}` : `${table}: line ${line}`, ...(symbol ? { symbol } : {}), ...(cell('local') ? { local: true as const } : {}), problems }
    // With a comma too many or too few, every later cell would be read as something else.
    if (cells.length !== header.length) { problems.push(`has ${cells.length} cells instead of ${header.length}`); return row }
    if (!['', 'yes'].includes(cell('local'))) problems.push('needs local to be yes or blank')
    if (symbol && !isListed(symbol) && !cell('local')) problems.push('is not a listed ticker, so it needs yes in the column local')
    const fund = toFund(table, cell, problems)
    problems.push(...problemsIn(fund, today))
    return problems.length && !keep ? row : { ...row, fund }
  })
}

/**
 * Every row of the tables given. A symbol that has several rows is a problem in each of them, because nothing says which is right.
 * Only a row without problems has a fund, unless `keep` is set.
 */
export const readTables = (texts: Partial<Record<FundTableName, string>>, today: string, keep = false): Entry[] => {
  const entries = TABLES.flatMap((t) => (texts[t] === undefined ? [] : readTable(t, texts[t], today, keep)))
  const rowsOf = new Map<string, number>()
  for (const { symbol } of entries) if (symbol) rowsOf.set(symbol, (rowsOf.get(symbol) ?? 0) + 1)
  return entries.map((e) => {
    if (!e.symbol || rowsOf.get(e.symbol) === 1) return e
    const { fund, ...rest } = e
    return { ...rest, ...(keep && fund ? { fund } : {}), problems: [...e.problems, 'has more than one row'] }
  })
}

// Writing

const quoted = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)
/** At most six decimals, without trailing zeros: 0.0838, 1. */
const numberText = (n: number) => n.toFixed(6).replace(/\.?0+$/, '')

/** A table with these rows in this order. Cells of other columns are left out, and missing ones are blank. */
export const writeTable = (table: FundTableName, rows: Cells[]): string =>
  [COLUMNS[table], ...rows.map((r) => COLUMNS[table].map((c) => r[c] ?? ''))].map((r) => `${r.map(quoted).join(',')}\n`).join('')

/** The cells of a fund. Throws for what the table has no place for, rather than losing it. */
export const fundCells = (table: FundTableName, fund: FundFile, local: boolean): Cells => {
  const row: Cells = { local: local ? 'yes' : '' }
  for (const f of ['symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'updated_date', 'basis', 'note'] as const) if (fund[f]) row[f] = fund[f]
  const sources = fund.data_source ?? []
  const odd = sources.find((s) => s.includes('|'))
  if (odd) throw new Error(`a source may not contain "|": ${odd}`)
  row.data_source = sources.join(' | ')
  if (fund.expenseRatio !== undefined && fund.expenseRatio !== null) row.expenseRatio = numberText(fund.expenseRatio)
  const weights = Object.entries(fund.weights).filter(([, rows]) => rows && Object.keys(rows).length) as [string, Record<string, number>][]
  const companies = fund.companies ?? {}
  if (table === 'stocks.csv') {
    for (const [field, rows] of [...weights, ['company', companies] as [string, Record<string, number>]]) {
      const values = Object.values(rows)
      if (!values.length) continue
      if (values.length !== 1 || values[0] !== 1) throw new Error(`${table} holds one value for ${field}, which counts for all of the company`)
      row[field] = Object.keys(rows)[0]
    }
  } else {
    for (const [d, rows] of weights) for (const [key, weight] of Object.entries(rows)) row[`${d}:${key}`] = numberText(weight)
    const name = Object.keys(companies).find((n) => n.includes(';'))
    if (name) throw new Error(`a company name may not contain ";": ${name}`)
    row.companies = Object.entries(companies).map(([n, w]) => `${n}=${numberText(w)}`).join('; ')
  }
  const unknown = Object.entries(row).filter(([column, cell]) => cell && !COLUMNS[table].includes(column)).map(([column]) => column)
  if (unknown.length) throw new Error(`${table} has no column for ${unknown.join(', ')} (${fund.symbol})`)
  return row
}

/**
 * Both tables with the row of `fund` in `table`, in order of symbol, and every other row as it was. A code that is not a listed ticker is always
 * local. Throws when a table cannot be read as a whole.
 */
export const putRow = (texts: Record<FundTableName, string>, table: FundTableName, fund: FundFile, local: boolean): { texts: Record<FundTableName, string>; row: Cells } => {
  const row = fundCells(table, fund, local || !isListed(fund.symbol))
  const out = {} as Record<FundTableName, string>
  for (const t of TABLES) {
    const parsed = parseTable(t, texts[t])
    if ('problems' in parsed) throw new Error(`${t} ${parsed.problems.join('; ')}. Repair it first, see git diff`)
    const rows = parsed.rows.map(({ cells, line }) => {
      if (cells.length !== parsed.header.length) throw new Error(`${t} has a row with the wrong number of cells (line ${line}). Repair it first, see git diff`)
      return Object.fromEntries(parsed.header.map((c, i) => [c, cells[i]]))
    }).filter((r) => r.symbol !== fund.symbol)
    if (t === table) rows.push(row)
    out[t] = writeTable(t, rows.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)))
  }
  return { texts: out, row }
}
