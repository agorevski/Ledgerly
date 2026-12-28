import type { ExposureDimension } from '@/core/types'
import { isListed, problemsIn, SYMBOL, type FundFile } from './exposure-format.ts'
import { EXPOSURE_KEYS } from './exposure-keys.ts'

/**
 * Reads data/exposure/stocks.csv and data/exposure/funds.csv, with one row for each symbol. Run by plain Node, like exposure-format.ts.
 * Only .github/skills/fund-data/scripts/table.py writes them.
 */
export const TABLES = ['stocks.csv', 'funds.csv'] as const
export type TableName = (typeof TABLES)[number]

const FIRST = ['symbol', 'name', 'local', 'asOf']
const ORIGIN = ['fetchedOn', 'updated_date', 'sourceUrl', 'data_source', 'note']
/** A company has one value for each of these, so the cell holds the key itself. */
const STOCK_BREAKDOWNS: ExposureDimension[] = ['region', 'country', 'sector', 'industry', 'currency']
const BREAKDOWNS = Object.keys(EXPOSURE_KEYS) as ExposureDimension[]

export const COLUMNS: Record<TableName, string[]> = {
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

const toFund = (table: TableName, cell: (column: string) => string, problems: string[]): FundFile => {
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

const readTable = (table: TableName, text: string, today: string): Entry[] => {
  const broken = (...problems: string[]): Entry[] => [{ file: table, problems }]
  let rows: ReturnType<typeof parseRows>
  try { rows = parseRows(text) } catch (e) { return broken((e as Error).message) }
  const header = rows.shift()?.cells ?? []
  if (!header.includes('symbol')) return broken('needs a first line with the names of the columns')
  const wrong = [
    ...header.filter((c) => !COLUMNS[table].includes(c)).map((c) => `has an unknown column "${c}"`),
    ...new Set(header.filter((c, i) => header.indexOf(c) !== i).map((c) => `has the column "${c}" twice`)),
  ]
  if (wrong.length) return broken(...wrong)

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
    return problems.length ? row : { ...row, fund }
  })
}

/** Every row of the tables given. A symbol that has several rows is a problem in each of them, because nothing says which is right. */
export const readTables = (texts: Partial<Record<TableName, string>>, today: string): Entry[] => {
  const entries = TABLES.flatMap((t) => (texts[t] === undefined ? [] : readTable(t, texts[t], today)))
  const rowsOf = new Map<string, number>()
  for (const { symbol } of entries) if (symbol) rowsOf.set(symbol, (rowsOf.get(symbol) ?? 0) + 1)
  return entries.map((e) => {
    if (!e.symbol || rowsOf.get(e.symbol) === 1) return e
    const { fund: _, ...rest } = e
    return { ...rest, problems: [...e.problems, 'has more than one row'] }
  })
}
