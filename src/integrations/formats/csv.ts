export interface CsvTable {
  delimiter: string
  rows: string[][]
  /** 1-based source line on which each row starts. */
  lines: number[]
  /** A quote was opened and never closed. */
  unterminated: boolean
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
