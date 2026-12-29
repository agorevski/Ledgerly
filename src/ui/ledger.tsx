import { ArrowDownRight, ArrowUpRight, CircleAlert, Info } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { pct } from '@/core/money'
import type { Cents } from '@/core/types'
import { Money } from './display'
import { useRovingRadio } from './keyboard'
import { Masked } from './masked'
import './ledger.css'

/** Arrow, amount and percentage. For debts, going up is bad. */
export function Change({ value, ratio, goodWhen = 'up', precision = 'whole', children }: {
  value: Cents; ratio?: number | null; goodWhen?: 'up' | 'down'; precision?: 'whole' | 'cents'; children?: ReactNode
}) {
  const good = value === 0 ? '' : (value > 0) === (goodWhen === 'up') ? 'text-positive' : 'text-negative'
  return (
    <span className="wl-change">
      <span className={good}>
        {value !== 0 && (value > 0 ? <ArrowUpRight size={15} aria-hidden /> : <ArrowDownRight size={15} aria-hidden />)}
        <span className="sr-only">{value > 0 ? 'Up ' : value < 0 ? 'Down ' : ''}</span>
        <Money value={value} sign="never" precision={precision} />{ratio != null && Number.isFinite(ratio) && ` (${pct(Math.abs(ratio), 1)})`}
      </span>
      {children && <span className="text-3">{children}</span>}
    </span>
  )
}

/** Belongs under every chart that has estimated values. */
export function EstimateNote({ color = 'var(--accent)', what = 'values' }: { color?: string; what?: string }) {
  return (
    <p className="hint wl-estimate">
      <span className="lc-swatch lc-swatch-dotted" style={{ '--c': color } as CSSProperties} aria-hidden />
      <span>Dotted: earlier prices are not known, so these {what} use the nearest known price. Add or import a price to replace them.</span>
    </p>
  )
}
/** Value that came into view during a period, shown beside the change it is not part of. */
export function TrackedNote({ value, children }: { value: Cents; children?: ReactNode }) {
  if (!value) return null
  return <span className="hint wl-tracked"><Money value={value} sign="always" precision="whole" /> newly tracked{children ?? '. It was there before, so it is not counted as a change.'}</span>
}

export const COLORS: [string, string][] = [
  ['#3b74d8', 'Blue'], ['#2f8fd0', 'Sky'], ['#1b95a8', 'Teal'], ['#109c6c', 'Green'], ['#6b9440', 'Olive'], ['#b98d14', 'Gold'],
  ['#d67b2a', 'Orange'], ['#d9534f', 'Red'], ['#d4557d', 'Pink'], ['#8a5fd3', 'Purple'], ['#6673d6', 'Indigo'], ['#7d8590', 'Gray'],
]
export function ColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const options = (COLORS.some(([c]) => c === value) ? COLORS : [[value, 'Current'] as [string, string], ...COLORS]).map(([c, name]) => ({ value: c, name }))
  const { group, radio } = useRovingRadio(value, onChange, options)
  return (
    <div className="field span">
      <span className="field-label">Color</span>
      <div {...group} aria-label="Color" className="wl-colors">
        {options.map((o, i) => (
          <button key={o.value} {...radio(o, i)} aria-label={o.name} style={{ '--c': o.value } as CSSProperties} />
        ))}
      </div>
    </div>
  )
}

/** Inline message, as on the goals, simulator and cash flow pages. */
export function Callout({ tone = 'info', title, action, children }: {
  tone?: 'info' | 'warning' | 'negative'
  title?: string
  action?: ReactNode
  children?: ReactNode
}) {
  const Glyph = tone === 'info' ? Info : CircleAlert
  return (
    <div className={`cf-callout tone-${tone}`} role={tone === 'info' ? undefined : 'status'}>
      <Glyph size={18} aria-hidden />
      <div className="grow">{title && <b><Masked>{title}</Masked></b>}{children && <div><Masked>{children}</Masked></div>}</div>
      {action}
    </div>
  )
}
