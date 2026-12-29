import { ChevronRight, Pencil } from 'lucide-react'
import { Fragment, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { href } from '@/app'
import { PALETTE } from '@/charts'
import { pct } from '@/core/money'
import type { Account, AssetClass, Cents, ISODate, LedgerData } from '@/core/types'
import type { ExposureOptions, ExposureReport, ExposureView } from '@/engine'
import { AccountIcon, Button, MerchantAvatar, Money } from '@/ui'
import { CLASSES } from '../investments/parts'
import { classifyLabel, isSimilar, type Limits, type Row, type Source } from './logic'
import { oldReport } from './published'

export interface PageContext {
  data: LedgerData
  today: ISODate
  report: ExposureReport
  scope: ExposureOptions['scope']
  account?: Account
  limits: Limits
  setLimits: (limits: Limits) => void
  /** Opens the classify dialog for a holding. */
  classify: (holdingId: string) => void
  /** Address of another view with the same scope and account. */
  to: (view?: ExposureView | 'concentration' | 'overlap' | 'costs') => string
  /** Account filter. */
  filter: ReactNode
}

/* Colours */

const SERIES = [...PALETTE.slice(0, 7), '#6b9440', '#d4557d']
/** SVG pattern id. See HatchDefs. */
const HATCH = 'exp-hatch'
export const colorsFor = (view: ExposureView, rows: Row[], data: LedgerData): Map<string, string> =>
  new Map(rows.map((r, i) => [r.key,
    r.kind === 'unknown' ? `url(#${HATCH})`
    : r.kind === 'tail' ? 'var(--border-strong)'
    : r.kind === 'na' ? '#7d8590'
    : (view === 'assetClass' ? CLASSES[r.key as AssetClass]?.color : view === 'account' ? data.accounts.find((a) => a.id === r.key)?.color : undefined) ?? SERIES[i % SERIES.length],
  ]))

/** Diagonal lines mark value that nobody has classified, in charts and bars alike. */
export const HatchDefs = () => (
  <svg width="0" height="0" className="exp-defs" aria-hidden>
    <pattern id={HATCH} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="6" height="6" fill="var(--sunken)" /><rect width="2" height="6" fill="var(--text-3)" opacity=".55" />
    </pattern>
  </svg>
)
const cssColor = (r: Row, color?: string) => (r.kind === 'unknown' ? undefined : ({ '--c': color } as CSSProperties))
export const Dot = ({ row, color }: { row: Row; color?: string }) => <i aria-hidden className={`exp-dot ${row.kind === 'unknown' ? 'is-unknown' : ''}`} style={cssColor(row, color)} />

export interface Part { key: string; label: string; share: number; color?: string; unknown?: boolean }
/** One bar for the whole, split into its parts. */
export function StackedBar({ parts, label }: { parts: Part[]; label: string }) {
  const shown = parts.filter((p) => p.share > 0)
  return (
    <div className="exp-stack" role="img" aria-label={`${label}: ${shown.map((p) => `${p.label} ${pct(p.share, 1)}`).join(', ')}`}>
      {shown.map((p) => <span key={p.key} className={p.unknown ? 'is-unknown' : ''} style={{ flexGrow: p.share, '--c': p.color } as CSSProperties} />)}
    </div>
  )
}

/** Short ranked list for the overview. */
export function MiniBars({ rows, colors }: { rows: Row[]; colors: Map<string, string> }) {
  const max = Math.max(...rows.map((r) => r.share), 0.0001)
  return (
    <ul className="exp-mini">
      {rows.map((r) => (
        <li key={r.key}>
          <span className="between"><span className={`truncate ${r.kind === 'unknown' || r.kind === 'na' ? 'text-3' : ''}`}>{r.kind === 'na' ? 'Not applicable' : r.label}</span><span className="exp-mini-end"><Money value={r.value} precision="whole" className="text-3" /><b className="num">{pct(r.share, 1)}</b></span></span>
          <span className={`exp-bar ${r.kind === 'unknown' ? 'is-unknown' : ''}`} style={{ '--w': `${(r.share / max) * 100}%`, '--c': colors.get(r.key) } as CSSProperties}><i /></span>
        </li>
      ))}
    </ul>
  )
}

/* Ranked table */

function SourceRow({ source, base, unknown, ctx, action }: { source: Source; base: Cents; unknown: boolean; ctx: PageContext; action?: (s: Source) => ReactNode }) {
  const holding = ctx.data.holdings.find((h) => h.id === source.id)
  const account = ctx.data.accounts.find((a) => a.id === (holding?.accountId ?? source.id))
  const old = oldReport(holding?.exposure, ctx.today)
  return (
    <tr className="exp-source">
      <td>
        <span className="exp-source-name">
          {holding ? <MerchantAvatar name={holding.symbol || holding.name} color={holding.color} size="sm" /> : <AccountIcon account={account} size="sm" />}
          <span className="grow">
            <a className="wl-link truncate exp-block" href={holding ? href('investments', holding.id) : account ? href('accounts', account.id) : undefined}>{source.label}</a>
            {holding && account && <span className="hint truncate exp-block">{account.name}</span>}
            {holding && isSimilar(holding) && <span className="hint exp-block"><span className="text-warning">Uses figures of a similar fund</span></span>}
            {old && <span className="hint exp-block"><span className="text-warning">Uses a {old.form} more than a year old</span></span>}
          </span>
          {action ? action(source) : unknown && holding && <Button size="sm" icon={<Pencil size={14} aria-hidden />} aria-label={`${classifyLabel(holding)} ${source.label}`} onClick={() => ctx.classify(holding.id)}>{classifyLabel(holding)}</Button>}
        </span>
      </td>
      <td className="t-right text-2"><Money value={source.value} /></td>
      <td className="t-right text-2">{pct(base ? source.value / base : 0, 1)}</td>
    </tr>
  )
}

const Subhead = ({ children }: { children: ReactNode }) => <tr className="exp-subhead"><td colSpan={3}>{children}</td></tr>

export function SliceTable({ ctx, rows, base, colors, nameLabel, shareLabel, caption, active, onActive, initial, unknownAction, detail, childTitle, total = true }: {
  ctx: PageContext
  rows: Row[]
  base: Cents
  colors: Map<string, string>
  nameLabel: string
  shareLabel: string
  caption: string
  active?: string | null
  onActive?: (key: string | null) => void
  /** Row to open at first. */
  initial?: string
  /** Replaces the Classify button on unknown rows. */
  unknownAction?: (s: Source) => ReactNode
  /** Second line under a name. */
  detail?: (row: Row) => string
  /** Heading above the rows inside a known row, such as the industries of a sector. */
  childTitle?: string
  total?: boolean
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initial ? [initial] : []))
  const max = Math.max(...rows.map((r) => r.share), 0.0001)
  const toggle = (id: string) => setOpen((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const render = (r: Row, parent?: string): ReactNode => {
    const nested = parent !== undefined
    const id = nested ? `${parent}/${r.key}` : r.key
    const isOpen = open.has(id)
    const color = nested ? 'var(--border-strong)' : colors.get(r.key)
    const can = r.sources.length > 0 || !!r.children
    const click = (e: MouseEvent) => { if (can && !(e.target as HTMLElement).closest('a, button') && !getSelection()?.toString()) toggle(id) }
    return (
      <Fragment key={id}>
        <tr
          className={`${can ? 'row-click' : ''} ${nested ? 'exp-nested' : ''} ${active === r.key && !nested ? 'is-active' : ''}`} onClick={click}
          onPointerEnter={nested ? undefined : () => onActive?.(r.key)} onPointerLeave={nested ? undefined : () => onActive?.(null)}
        >
          <td>
            <button type="button" className="exp-toggle" aria-expanded={can ? isOpen : undefined} disabled={!can} onClick={() => toggle(id)}>
              <ChevronRight size={16} aria-hidden /><Dot row={r} color={color} />
              <span className="exp-toggle-text">
                <span className={r.kind === 'unknown' || r.kind === 'na' ? 'text-2' : 'strong'}>{r.label}</span>{detail && r.kind === 'known' && <span className="hint">{detail(r)}</span>}
                <span className={`exp-bar ${r.kind === 'unknown' ? 'is-unknown' : ''}`} style={{ '--w': `${Math.min(1, r.share / max) * 100}%`, '--c': color } as CSSProperties}><i /></span>
              </span>
            </button>
          </td>
          <td className="t-right"><Money value={r.value} /></td>
          <td className="t-right strong">{pct(r.share, 1)}</td>
        </tr>
        {isOpen && r.children && r.kind === 'known' && childTitle && <Subhead>{childTitle}</Subhead>}
        {isOpen && r.children?.map((c) => render(c, id))}
        {isOpen && r.children && r.kind === 'known' && r.sources.length > 0 && <Subhead>Comes from</Subhead>}
        {isOpen && r.sources.map((s) => <SourceRow key={`${id}/${s.id}`} source={s} base={base} unknown={r.kind === 'unknown'} ctx={ctx} action={r.kind === 'unknown' ? unknownAction : undefined} />)}
      </Fragment>
    )
  }
  return (
    <div className="table-wrap">
      <table className="table exp-table">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col">{nameLabel}</th><th scope="col" className="t-right">Value</th><th scope="col" className="t-right">{shareLabel}</th></tr></thead>
        <tbody>{rows.map((r) => render(r))}</tbody>
        {total && <tfoot><tr><td>Total</td><td className="t-right"><Money value={base} /></td><td className="t-right">{base ? '100.0%' : '0%'}</td></tr></tfoot>}
      </table>
    </div>
  )
}
