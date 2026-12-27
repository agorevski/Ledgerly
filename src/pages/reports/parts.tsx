import { ArrowDown, ArrowDownRight, ArrowRight, ArrowUp, ArrowUpRight, ChartNoAxesColumn, FileDown, FileSpreadsheet, Printer } from 'lucide-react'
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { href, navigate, openTransaction } from '@/app'
import { fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import { snapshot, useLedger } from '@/core/store'
import type { Account, Cents, ISODate, LedgerData } from '@/core/types'
import type { Filter } from '@/engine'
import { Button, Card, EmptyState, Menu, Money, Stat, toast, usePrivacy } from '@/ui'
import { fmtSpan, sortRows, tableCsv, type Column, type Comparison, type Sort, type Span, type Value } from './logic'

/** Stable while nothing in the ledger changes, so it can be a memo dependency. */
export const useData = (): LedgerData => {
  const s = useLedger()
  return useMemo(
    () => snapshot(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.accounts, s.categories, s.transactions, s.recurring, s.budgets, s.goals, s.holdings, s.trades, s.activities, s.balanceSnapshots, s.retirementDetails, s.institutions, s.reminders, s.rules, s.scenarios, s.settings],
  )
}

export interface ReportContext {
  data: LedgerData
  today: ISODate
  span: Span
  account?: Account
  accountId?: string
  /** Range and account, ready for the engine. */
  filter: Filter
  compare: Comparison
  /** Set only when the earlier period can be compared fairly. */
  before: Filter | null
  /** Account select and similar, shown beside Export. */
  controls: ReactNode
  /** Link to the transactions behind a figure. Defaults to the report's range and account. */
  drill: (query?: Record<string, string | null | undefined>) => string
}

export const drillTo = (query: Record<string, string | null | undefined>) => href('transactions', [], query)
/** URL value for a category, where null means uncategorised. */
export const categoryParam = (id: string | null) => id ?? 'none'

export const download = (name: string, text: string, type: string) => {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/* Tables */

export interface TableColumn<R> extends Column<R> {
  /** Custom cell. The export still uses value(). */
  cell?: (row: R) => ReactNode
  tone?: 'auto' | 'income'
  sign?: 'always'
  muted?: boolean
}
export interface ReportTable<R> {
  id: string
  title: string
  /** Shows the title even when this is the only table. */
  heading?: boolean
  columns: TableColumn<R>[]
  rows: R[]
  rowKey: (row: R) => string
  /** Makes rows open this address. */
  link?: (row: R) => string | null
  total?: Value[]
  note?: ReactNode
  /** Shown in place of an empty table. */
  empty?: string
}
// Rows are only read through the table's own columns, so the row type can be erased for a mixed list.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTable = ReportTable<any>
export const defineTable = <R,>(t: ReportTable<R>): AnyTable => t

const Cell = <R,>({ column: c, value, row }: { column: TableColumn<R>; value: Value; row?: R }) => {
  if (row !== undefined && c.cell) return <>{c.cell(row)}</>
  if (value === null) return <span className="text-3">–<span className="sr-only">Not available</span></span>
  if (typeof value === 'string') return <>{c.kind === 'date' && row !== undefined ? fmtDate(value) : value}</>
  if (c.kind === 'money') return <Money value={value} tone={c.tone} sign={c.sign} />
  if (c.kind === 'percent') return <>{c.sign === 'always' && value > 0 ? '+' : ''}{pct(value, 1)}</>
  return <>{value.toLocaleString('en-US', { maximumFractionDigits: 4 })}</>
}
const right = (c: Column<never>) => c.kind === 'money' || c.kind === 'percent' || c.kind === 'number'

function DataTable({ table, rows, sort, onSort }: { table: AnyTable; rows: unknown[]; sort?: Sort; onSort: (key: string) => void }) {
  const follow = (e: MouseEvent, to: string) => {
    if ((e.target as HTMLElement).closest('a, button') || getSelection()?.toString()) return
    navigate(to)
  }
  return (
    <div className="table-wrap">
      <table className="table rp-table">
        <caption className="sr-only">{table.title}</caption>
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c.key} scope="col" className={right(c) ? 't-right' : ''} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                <button type="button" className="th-sort" onClick={() => onSort(c.key)}>
                  {c.label}{sort?.key === c.key && (sort.dir === 1 ? <ArrowUp size={14} aria-hidden /> : <ArrowDown size={14} aria-hidden />)}
                </button>
                {/* Browsers leave buttons out of the headings they repeat on each printed page. */}
                <span className="rp-print-only" aria-hidden>{c.label}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const to = table.link?.(r)
            return (
              <tr key={table.rowKey(r)} className={to ? 'row-click' : ''} onClick={to ? (e) => follow(e, to) : undefined}>
                {table.columns.map((c, i) => {
                  const body = <Cell column={c} value={c.value(r)} row={r} />
                  return (
                    <td key={c.key} className={`${right(c) ? 't-right' : ''} ${c.muted ? 'text-2' : ''} ${i ? '' : 'rp-lead'}`}>
                      {i === 0 && to ? <a href={to}>{body}</a> : body}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
        {table.total && (
          <tfoot><tr>{table.columns.map((c, i) => <td key={c.key} className={right(c) ? 't-right' : ''}>{table.total![i] === null || table.total![i] === undefined ? null : <Cell column={c} value={table.total![i]} />}</td>)}</tr></tfoot>
        )}
      </table>
    </div>
  )
}

/* Printing */

const nextFrame = () => new Promise((r) => requestAnimationFrame(r))
/** Charts measure their container, so the page takes its printed width before the dialog opens. Paper is always light. */
const enterPrint = () => {
  setPrintLayout()
  // The browser's own print command leaves no time to redraw, so existing drawings are scaled instead.
  for (const svg of document.querySelectorAll<SVGSVGElement>('.rp-report .lc-frame > svg, .rp-report .lc-year svg'))
    if (!svg.hasAttribute('viewBox')) {
      svg.setAttribute('viewBox', `0 0 ${svg.width.baseVal.value} ${svg.height.baseVal.value}`)
      svg.dataset.rpScaled = ''
    }
}
const setPrintLayout = () => {
  const root = document.documentElement
  if (root.classList.contains('rp-printing')) return
  root.classList.add('rp-printing')
  root.dataset.rpTheme = root.dataset.theme ?? 'light'
  root.dataset.theme = 'light'
}
const leavePrint = () => {
  const root = document.documentElement
  if (!root.classList.contains('rp-printing')) return
  root.classList.remove('rp-printing')
  root.dataset.theme = root.dataset.rpTheme
  delete root.dataset.rpTheme
  for (const svg of document.querySelectorAll<SVGSVGElement>('svg[data-rp-scaled]')) {
    svg.removeAttribute('viewBox')
    delete svg.dataset.rpScaled
  }
}
const print = async () => {
  setPrintLayout()
  await nextFrame()
  await nextFrame()
  window.print()
  leavePrint()
}
export function usePrintLayout() {
  useEffect(() => {
    window.addEventListener('beforeprint', enterPrint)
    window.addEventListener('afterprint', leavePrint)
    return () => {
      leavePrint()
      window.removeEventListener('beforeprint', enterPrint)
      window.removeEventListener('afterprint', leavePrint)
    }
  }, [])
}

/* Frame */

export function CompareNote({ compare, what = 'history' }: { compare: Comparison; what?: string }) {
  if (compare.status === 'full') return <>Compared with {fmtSpan(compare)}.</>
  if (!compare.first) return <>Nothing to compare with yet.</>
  return <>No comparison with {fmtSpan(compare)}, because your {what} starts on {fmtDate(compare.first)}.</>
}

/** Heading, filters, export and print, followed by the report's charts and its tables. */
export function Report({ ctx, id, title, subtitle, note, tables, empty, children }: {
  ctx: ReportContext
  id: string
  title: string
  subtitle?: ReactNode
  /** Comparison and method, under the subtitle. */
  note?: ReactNode
  tables: AnyTable[]
  /** Replaces the content when there is nothing to show. */
  empty?: ReactNode
  children?: ReactNode
}) {
  const [sorts, setSorts] = useState<Record<string, Sort | undefined>>({})
  const privacy = usePrivacy()
  const shown = tables.map((table) => ({ table, rows: sortRows(table.rows as unknown[], table.columns, sorts[table.id]) }))
  const exportable = empty ? [] : shown.filter((s) => s.rows.length)
  const onSort = (table: AnyTable, key: string) => setSorts((all) => {
    const now = all[table.id]
    const text = !right(table.columns.find((c) => c.key === key)!)
    const first = text ? 1 : -1
    const next: Sort | undefined = now?.key !== key ? { key, dir: first } : now.dir === first ? { key, dir: first === 1 ? -1 : 1 } : undefined
    return { ...all, [table.id]: next }
  })
  const save = ({ table, rows }: (typeof shown)[number]) => {
    download(`ledgerly-${id}-${table.id}-${ctx.span.from}-to-${ctx.span.to}.csv`, tableCsv(table.columns, rows, table.total), 'text/csv')
    toast(privacy ? 'CSV downloaded. It contains the real amounts.' : 'CSV downloaded')
  }
  return (
    <article className="rp-report">
      <header className="page-head">
        <div className="rp-heading">
          <h2>{title}</h2>
          <p>{subtitle ?? fmtSpan(ctx.span)}<span className="rp-print-only">{ctx.account ? `, ${ctx.account.name} only` : ', all accounts'}</span></p>
          {note && !empty && <p className="hint">{note}</p>}
        </div>
        <div className="rp-tools no-print">
          {ctx.controls}
          <Menu
            label="Export" trigger={<Button icon={<FileDown size={17} strokeWidth={1.75} aria-hidden />} disabled={!!empty}>Export</Button>}
            items={[
              ...exportable.map((s) => ({ label: `${s.table.title} (CSV)`, icon: <FileSpreadsheet size={17} />, onSelect: () => save(s) })),
              exportable.length > 0 && 'separator' as const,
              { label: 'Print or save as PDF', icon: <Printer size={17} />, onSelect: () => void print() },
            ]}
          />
        </div>
      </header>
      {empty ? <Card>{empty}</Card> : (
        <div className="stack">
          {children}
          {shown.map(({ table, rows }) => (
            <Card key={table.id} padded={false} title={shown.length > 1 || table.heading ? table.title : undefined} className={`rp-table-card ${rows.length > 24 ? 'is-long' : ''}`}>
              {rows.length
                ? <DataTable table={table} rows={rows} sort={sorts[table.id]} onSort={(key) => onSort(table, key)} />
                : <EmptyState compact title={table.empty ?? 'Nothing to list for this period'} />}
              {table.note && rows.length > 0 && <p className="hint rp-table-note">{table.note}</p>}
            </Card>
          ))}
          <p className="rp-print-only hint">Ledgerly report, printed {fmtDate(ctx.today)}.</p>
        </div>
      )}
    </article>
  )
}

export function NoActivity({ children, title = 'Nothing in this period' }: { title?: string; children?: ReactNode }) {
  const any = useLedger((s) => s.transactions.length > 0)
  return any
    ? <EmptyState icon={<ChartNoAxesColumn size={22} />} title={title}>{children ?? 'Choose a longer date range or another account.'}</EmptyState>
    : (
      <EmptyState icon={<ChartNoAxesColumn size={22} />} title="Reports need a few transactions" action={<Button variant="primary" onClick={() => openTransaction()}>Add a transaction</Button>}>
        Add or import your transactions, and this report fills in by itself.
      </EmptyState>
    )
}

/* Figures */

export function Delta({ now, before, good = 'up', unit = 'money', text = 'vs before' }: {
  now: number | null
  before: number | null | undefined
  /** Which direction is good news. */
  good?: 'up' | 'down' | 'neutral'
  unit?: 'money' | 'points' | 'count'
  text?: string
}) {
  if (now === null || before === null || before === undefined) return null
  const d = now - before
  const flat = unit === 'points' ? Math.abs(d) < 0.0005 : d === 0
  if (flat) return <span className="rp-delta"><ArrowRight size={14} aria-hidden />No change {text}</span>
  const tone = good === 'neutral' ? '' : (d > 0) === (good === 'up') ? 'text-positive' : 'text-negative'
  return (
    <span className="rp-delta">
      <span className={tone}>
        {d > 0 ? <ArrowUpRight size={14} aria-hidden /> : <ArrowDownRight size={14} aria-hidden />}
        <span className="sr-only">{d > 0 ? 'Up' : 'Down'}</span>
        {unit === 'money' ? <Money value={Math.abs(d)} precision="whole" /> : unit === 'points' ? `${Math.abs(d * 100).toFixed(1)} pts` : Math.abs(d)}
      </span> {text}
    </span>
  )
}

export function Figures({ children, legend }: { children: ReactNode; legend?: ReactNode }) {
  return <div className="rp-figures">{children}{legend && <div className="rp-legend">{legend}</div>}</div>
}
export function Figure({ label, value, tone, sub }: { label: string; value: Cents | string; tone?: 'auto' | 'positive' | 'negative'; sub?: ReactNode }) {
  return <Stat size="lg" label={label} value={typeof value === 'string' ? value : <Money value={value} precision="whole" tone={tone} />} sub={sub} />
}

export interface BarRow { key: string; label: string; value: Cents; share?: number; icon?: ReactNode; color?: string; href?: string | null }
/** Ranked amounts as horizontal bars. */
export function RankedBars({ rows, label }: { rows: BarRow[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <ul className="rp-bars" aria-label={label}>
      {rows.map((r) => {
        const body = (
          <>
            {r.icon}
            <span className="grow">
              <span className="between"><span className="truncate">{r.label}</span><span className="rp-bar-value">{r.share !== undefined && <span className="text-3 text-sm">{pct(r.share)}</span>}<Money value={r.value} precision="whole" /></span></span>
              <span className="rp-bar" style={{ '--w': `${Math.max(0, r.value / max) * 100}%`, '--c': r.color ?? 'var(--accent)' } as CSSProperties} />
            </span>
          </>
        )
        return <li key={r.key}>{r.href ? <a href={r.href}>{body}</a> : <div>{body}</div>}</li>
      })}
    </ul>
  )
}
