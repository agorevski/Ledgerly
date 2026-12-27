import type { WorkSheet, WorkBook, CellObject, ParsingOptions } from 'xlsx'
import { iso } from '@/core/dates'
import { ImportError } from './errors'
import type { Limits } from './errors'
import { GROUP } from './fields'
import { Exact } from './numbers'
import { checkTable } from './table'
import type { Table } from './table'

/** Stops zip bombs before the workbook library sees them. Sizes in the archive can lie, so the data is really inflated and counted. */
const checkArchive = async (bytes: Uint8Array, max: number) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const broken = () => new ImportError('malformed', 'The workbook is damaged. Open it in a spreadsheet app, save it again and retry.')
  const bomb = () => new ImportError('too-large', 'The workbook is too large once unpacked.')
  let end = bytes.length - 22
  while (end >= 0 && end > bytes.length - 65_600 && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw broken()
  const entries = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (entries > 5000) throw bomb()
  let total = 0
  let sheets = false
  for (let i = 0; i < entries; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw broken()
    const method = view.getUint16(at + 10, true)
    const packed = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    if (/^xl[\\/]/i.test(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)))) sheets = true
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    if (local + 30 > bytes.length) throw broken()
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    if (start + packed > bytes.length) throw broken()
    if (method === 0) total += packed
    else if (method === 8) {
      const reader = new Blob([bytes.slice(start, start + packed)]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      for (;;) {
        const { done, value } = await reader.read().catch(() => { throw broken() })
        if (done) break
        total += value.length
        if (total > max) {
          await reader.cancel().catch(() => undefined)
          throw bomb()
        }
      }
    } else throw broken()
    if (total > max) throw bomb()
  }
  if (!sheets) throw new ImportError('unsupported', 'This archive is not an Excel workbook. Unzip it and import the files inside.')
}

type Library = typeof import('xlsx')

const text = (X: Library, cell: CellObject | undefined, date1904: boolean): string => {
  if (!cell || cell.v === undefined || cell.v === null) return ''
  if (cell.t === 'n') {
    const n = cell.v as number
    if (cell.z && X.SSF.is_date(String(cell.z))) {
      const d = X.SSF.parse_date_code(n, { date1904 })
      // Day 0 and below is a time of day, not a date.
      if (d && n >= 1) return iso(d.y, d.m, d.d)
    }
    // Excel keeps 15 significant digits. The rest is binary noise such as 12.340000000000002.
    return Number.isFinite(n) ? new Exact(n).toSignificantDigits(15).toFixed() : ''
  }
  if (cell.t === 'd') {
    const d = cell.v instanceof Date ? cell.v.toISOString() : String(cell.v)
    return d.slice(0, 10)
  }
  if (cell.t === 'e') return cell.w ?? '#ERROR'
  return String(cell.v)
}

/** Repeats merged headings over the cells they cover, so a two-line heading becomes "Employee / Roth". */
const mergeHeadings = (grid: string[][], merges: NonNullable<WorkSheet['!merges']>) => {
  for (let r = 0; r < Math.min(grid.length - 1, 40); r++) {
    const top = grid[r]
    const below = grid[r + 1]
    const here = merges.filter((m) => m.s.r === r && m.e.r <= r + 1 && (m.e.c > m.s.c || m.e.r > r))
    // A banner across the page is one filled cell and is not a heading.
    if (!here.length || top.filter((c) => c?.trim()).length < 2) continue
    const across = [...top]
    const down = [...below]
    const covered = new Set<number>()
    for (const m of here) for (let c = m.s.c; c <= Math.min(m.e.c, 400); c++) {
      across[c] = top[m.s.c] ?? ''
      if (m.e.r > r) { down[c] = across[c]; covered.add(c) }
    }
    const filled = down.filter((c) => c?.trim())
    if (filled.length < 2 || filled.some((c) => /^\W*\d/.test(c.trim()) && !/^401/.test(c.trim()))) continue
    grid[r + 1] = Array.from({ length: Math.max(across.length, down.length) }, (_, c) => {
      const [a, b] = [across[c]?.trim() ?? '', down[c]?.trim() ?? '']
      return covered.has(c) ? b : a && b ? `${a}${GROUP}${b}` : a || b
    })
    grid[r] = []
    r++
  }
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b
const isOle = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf

/** Reads one sheet. Formulas are never evaluated: only the results saved in the file are used. */
export const readSheet = async (source: Uint8Array | string, limits: Limits, choice?: string): Promise<Table> => {
  const isText = typeof source === 'string'
  if (!isText && isZip(source)) await checkArchive(source, limits.unzippedBytes)
  const X = await import('xlsx')
  // Older .xls files store text in a national code page.
  if (!isText && isOle(source)) X.set_cptable(await import('xlsx/dist/cpexcel.full.mjs'))
  const read = (options: ParsingOptions): WorkBook => {
    try {
      return X.read(source, { type: isText ? 'string' : 'array', ...options })
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      if (/password|encrypt/i.test(message)) throw new ImportError('encrypted', 'The workbook is protected by a password. Remove the password and try again.')
      throw new ImportError('malformed', 'The workbook could not be read. Open it in a spreadsheet app, save it again and retry.')
    }
  }
  const sheets = read({ bookSheets: true }).SheetNames ?? []
  if (!sheets.length) throw new ImportError('empty', 'The workbook has no sheets.')
  if (choice !== undefined && !sheets.includes(choice)) throw new ImportError('malformed', `The workbook has no sheet named "${choice}".`)

  const load = (name: string): Table | null => {
    const book = read({ sheets: name, dense: true, cellDates: false, cellNF: true, cellFormula: true, cellHTML: false, raw: true, sheetRows: limits.rows + 2 })
    const sheet = book.Sheets[name] as (WorkSheet & { '!data'?: (CellObject | undefined)[][] }) | undefined
    const data = sheet?.['!data']
    if (!sheet || !data) return null
    const date1904 = !!book.Workbook?.WBProps?.date1904
    const grid: string[][] = []
    const notes: string[] = []
    let unsaved = 0
    for (let r = 0; r < data.length; r++) {
      const row = data[r] ?? []
      if (row.length > limits.columns * 20) throw new ImportError('malformed', `The sheet has more than ${limits.columns} columns.`)
      grid.push(Array.from(row, (cell) => {
        if (cell?.f && (cell.v === undefined || cell.v === null)) unsaved++
        return text(X, cell, date1904)
      }))
    }
    if (unsaved) notes.push(`${unsaved} ${unsaved === 1 ? 'cell has a formula' : 'cells have formulas'} without a saved result and ${unsaved === 1 ? 'was' : 'were'} left empty. Open and save the file in a spreadsheet app to fill them.`)
    mergeHeadings(grid, sheet['!merges'] ?? [])
    const rows: string[][] = []
    const lines: number[] = []
    grid.forEach((row, i) => {
      let n = row.length
      while (n && !row[n - 1].trim()) n--
      if (!n) return
      rows.push(row.slice(0, n))
      lines.push(i + 1)
    })
    return rows.length ? { rows, lines, sheets, sheet: name, notes } : null
  }

  if (choice !== undefined) {
    const table = load(choice)
    if (!table) throw new ImportError('empty', `The sheet "${choice}" has no data.`)
    return checkTable(table, limits)
  }
  // Cover sheets are common, so the first sheet that holds several rows and columns is preferred.
  let fallback: Table | null = null
  for (const name of sheets.slice(0, 20)) {
    const table = load(name)
    if (!table) continue
    fallback ??= table
    if (table.rows.length > 1 && table.rows.some((r) => r.filter((c) => c.trim()).length > 2)) {
      if (sheets.length > 1) table.notes.push(`Only the sheet "${name}" was read. The workbook has ${sheets.length} sheets.`)
      return checkTable(table, limits)
    }
  }
  if (!fallback) throw new ImportError('empty', 'The workbook has no data.')
  return checkTable(fallback, limits)
}
