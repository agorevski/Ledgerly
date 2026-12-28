import { CircleAlert, CircleHelp, FileSpreadsheet, FileText, Info, TriangleAlert } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { hideNumbers } from '@/core/money'
import { fmtDate } from '@/core/dates'
import type { SourceActivity } from '@/integrations/core'
import type { ItemKind } from '@/integrations/pipeline'
import { Masked, Money } from '@/ui'
import { KINDS, SOURCES } from '../investments/parts'
import { useWindowed } from '../transactions/useWindowed'
import { describe, originalFields, type Described, type SourceRow } from './logic'

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

export const activityLabel = (a: Pick<SourceActivity, 'kind' | 'quantity' | 'contribution'>) =>
  a.contribution ? `Contribution: ${SOURCES[a.contribution]}` : a.kind === 'transfer-in' && !a.quantity ? 'Transfer in' : a.kind === 'transfer-out' && !a.quantity ? 'Transfer out' : KINDS[a.kind].label
export const described = (kind: ItemKind, row: SourceRow): Described => describe(kind, row, activityLabel)

export function Notice({ tone = 'info', title, children, action }: { tone?: 'info' | 'warning' | 'error'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const Glyph = tone === 'error' ? CircleAlert : tone === 'warning' ? TriangleAlert : Info
  return (
    <div className={`im-notice is-${tone}`} role={tone === 'error' ? 'alert' : undefined}>
      <Glyph size={17} aria-hidden />
      <div className="grow">{title && <p className="strong">{title}</p>}{children}</div>
      {action}
    </div>
  )
}

/** Already said where it matters: the account step asks, and the balances say what is unknown. */
const SAID = /^The file does not say which account it belongs to|^The starting balance of .* is not known, so its balance counts only/

/** Many messages in little space: the first few, and the rest on request. */
export function Notes({ list, tone = 'warning' }: { list: string[]; tone?: 'info' | 'warning' }) {
  const unique = [...new Set(list)].filter((w) => !SAID.test(w))
  if (!unique.length) return null
  return (
    <Notice tone={tone}>
      {unique.slice(0, 3).map((w) => <p key={w}>{w}</p>)}
      {unique.length > 3 && <details><summary>{plural(unique.length - 3, 'more note')}</summary>{unique.slice(3, 60).map((w) => <p key={w}>{w}</p>)}</details>}
    </Notice>
  )
}

export function FileGlyph({ name }: { name: string }) {
  const Glyph = /\.(csv|tsv|xlsx?|txt)$/i.test(name) ? FileSpreadsheet : FileText
  return <span className="tile tile-md im-file-glyph" aria-hidden><Glyph size={18} strokeWidth={1.7} /></span>
}

export function Amount({ d, className = '' }: { d: Pick<Described, 'amount' | 'unknown'>; className?: string }) {
  if (d.amount !== undefined) return <Money value={d.amount} sign="always" tone="income" className={className} />
  return d.unknown ? <span className="im-unknown"><CircleHelp size={14} aria-hidden />{d.unknown}</span> : null
}

/** A long list that only draws what is on screen. */
export function WindowList<T>({ rows, height, tall, label, render, keyOf, className = '' }: {
  rows: T[]; height: number; /** Row height on a phone. */ tall?: number; label: string; keyOf: (row: T, i: number) => string; render: (row: T, i: number) => ReactNode; className?: string
}) {
  const h = tall && window.innerWidth <= 700 ? tall : height
  const { ref, start, end, before, after } = useWindowed<HTMLUListElement>(rows.length, h, 6)
  return (
    <div className={`im-scroll ${className}`} data-scroll tabIndex={rows.length * h > 420 ? 0 : -1} role="group" aria-label={label}>
      <ul ref={ref} style={{ paddingTop: before, paddingBottom: after, '--im-row': `${h}px` } as CSSProperties}>
        {rows.slice(start, end).map((r, i) => <li key={keyOf(r, start + i)} aria-setsize={rows.length} aria-posinset={start + i + 1}>{render(r, start + i)}</li>)}
      </ul>
    </div>
  )
}

/** Date, name, detail and amount of one row, laid out the same everywhere. */
export function Line({ d, sub, badge, lead, children }: { d: Described; sub?: ReactNode; badge?: ReactNode; lead?: ReactNode; children?: ReactNode }) {
  const detail = sub ?? d.detail.join(' · ')
  return (
    <div className="im-line">
      {lead}
      <span className="im-line-date num">{fmtDate(d.date)}</span>
      <span className="grow im-line-main">
        <span className="truncate strong" title={d.title}>{d.title}</span>
        <span className="hint truncate"><span className="im-line-day">{fmtDate(d.date)}{detail ? ' · ' : ''}</span>{detail}</span>
      </span>
      {badge && <span className="im-line-badge">{badge}</span>}
      <span className="im-line-amount"><Amount d={d} /></span>
      {children}
    </div>
  )
}

export function Original({ value, hidden }: { value: unknown; hidden: boolean }) {
  const fields = originalFields(value)
  if (!fields.length) return <p className="hint">The original values were not kept.</p>
  return (
    <dl className="im-fields">
      {fields.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd><Masked>{hidden ? hideNumbers(v) : v}</Masked></dd></div>)}
    </dl>
  )
}

export function Facts({ items }: { items: (readonly [string, ReactNode] | false | undefined | null)[] }) {
  return <dl className="im-facts">{items.map((f) => f && <div key={f[0]}><dt>{f[0]}</dt><dd>{f[1]}</dd></div>)}</dl>
}
