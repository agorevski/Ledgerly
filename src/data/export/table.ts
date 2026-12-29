import { csvText } from './csv'

export type Value = string | number | null
export type ColumnKind = 'text' | 'date' | 'number' | 'percent' | 'money'
export interface Column<R> {
  key: string
  label: string
  /** Default 'text'. Money is cents, percent is a ratio, date is an ISO date. */
  kind?: ColumnKind
  value: (row: R) => Value
}
export interface Sort { key: string; dir: 1 | -1 }

/** Empty values stay last in both directions. */
export const sortRows = <R,>(rows: R[], columns: Column<R>[], sort: Sort | undefined): R[] => {
  const col = columns.find((c) => c.key === sort?.key)
  if (!col || !sort) return rows
  return [...rows].sort((a, b) => {
    const x = col.value(a)
    const y = col.value(b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return sort.dir * (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y))
  })
}

const csvValue = (v: Value, kind: ColumnKind = 'text') => {
  if (v === null) return ''
  if (typeof v === 'string') return kind === 'date' ? v : csvText(v)
  if (kind === 'money') return (v / 100).toFixed(2)
  if (kind === 'percent') return (v * 100).toFixed(1)
  return String(Math.round(v * 1e8) / 1e8)
}
/** Same columns, rows and order as on screen. */
export const tableCsv = <R,>(columns: Column<R>[], rows: R[], total?: Value[]): string => {
  const head = columns.map((c) => csvText(c.kind === 'percent' ? `${c.label} (%)` : c.label)).join(',')
  const body = rows.map((r) => columns.map((c) => csvValue(c.value(r), c.kind)).join(','))
  const foot = total ? [columns.map((c, i) => csvValue(total[i] ?? null, c.kind)).join(',')] : []
  return `\uFEFF${[head, ...body, ...foot].join('\r\n')}\r\n`
}
