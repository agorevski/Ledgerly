import { useState, type CSSProperties } from 'react'
import { addMonths, diffDays, fmtMonthYear, monthOf, monthsBetween } from '../core/dates'
import type { ISODate } from '../core/types'
import { Masked } from '../ui/masked'
import { Swatch, Tooltip, activate, clamp, cx, formatters, useDismiss, useHidden, useSize, useSvgId, type ValueProps } from './common'
import { linePath, lineRuns, type Pt } from './scale'

export interface SparklineProps extends ValueProps {
  values: readonly number[]
  /** For each value, whether it is only an estimate. */
  estimated?: readonly boolean[]
  /** Accessible name; the start, end, low and high are added to it. */
  label: string
  height?: number
  color?: string
  area?: boolean
  endDot?: boolean
  className?: string
}

export function Sparkline({ values, estimated, label, height = 36, color = 'var(--accent)', area = true, endDot = true, formatValue, hideValues: hideProp, className }: SparklineProps) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, { width: W }] = useSize<HTMLDivElement>()
  const id = useSvgId()
  const { say } = formatters(formatValue, hideValues)
  const v = values.filter(Number.isFinite)
  const guessed = values.flatMap((x, i) => (Number.isFinite(x) ? [!!estimated?.[i]] : []))
  const lo = v.reduce((a, b) => Math.min(a, b), Infinity)
  const hi = v.reduce((a, b) => Math.max(a, b), -Infinity)
  const pad = 5
  const pts: Pt[] = v.map((n, i) => [
    v.length > 1 ? pad + (i / (v.length - 1)) * (W - pad * 2) : W / 2,
    hi > lo ? pad + ((hi - n) / (hi - lo)) * (height - pad * 2) : height / 2,
  ])
  const text = !v.length ? 'No data' : hideValues ? 'Amounts hidden' : `From ${say(v[0])} to ${say(v[v.length - 1])}, low ${say(lo)}, high ${say(hi)}`
  const last = pts[pts.length - 1]
  return (
    <div ref={ref} className={cx('lc-spark', className)} style={{ height }} role="img" aria-label={`${label}. ${text}${guessed.includes(true) ? '. Some values are estimated' : ''}`}>
      {W > pad * 2 && (
        <svg width={W} height={height} aria-hidden="true">
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop className="lc-area-stop" offset="0" stopColor={color} />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
          {!v.length && <line className="lc-grid" x1={pad} x2={W - pad} y1={height / 2} y2={height / 2} />}
          {area && v.length > 1 && <path d={`${linePath(pts)}L${last[0]},${height}L${pts[0][0]},${height}Z`} fill={`url(#${id})`} />}
          {lineRuns(pts, guessed).map((r, i) => <path key={i} className={r.estimated ? 'lc-stroke lc-estimated' : 'lc-stroke'} d={r.d} stroke={color} />)}
          {last && (endDot || v.length === 1) && <circle cx={last[0]} cy={last[1]} r={3} fill={color} />}
        </svg>
      )}
    </div>
  )
}

export interface LegendItem<K extends string = string> {
  key: K
  label: string
  color: string
  shape?: 'dot' | 'line' | 'dashed'
  value?: number
}
export interface LegendProps<K extends string = string> extends ValueProps {
  items: readonly LegendItem<K>[]
  /** 'list' puts one item per row with the value at the end. */
  layout?: 'row' | 'list'
  activeKey?: string | null
  onActiveChange?: (key: K | null) => void
  onSelect?: (key: K) => void
  className?: string
}

export function Legend<K extends string = string>({ items, layout = 'row', activeKey, onActiveChange, onSelect, formatValue, hideValues: hideProp, className }: LegendProps<K>) {
  const hideValues = useHidden(hideProp, formatValue)
  const { show } = formatters(formatValue, hideValues)
  return (
    <ul className={cx('lc-legend', `lc-legend-${layout}`, className)}>
      {items.map((it) => {
        const body = (
          <>
            <Swatch color={it.color} shape={it.shape} />
            <span className="lc-legend-label">{it.label}</span>
            {it.value !== undefined && <span className="lc-legend-value"><Masked>{show(it.value)}</Masked></span>}
          </>
        )
        return (
          <li key={it.key} className={cx(activeKey && activeKey !== it.key && 'lc-dim')} onPointerEnter={() => onActiveChange?.(it.key)} onPointerLeave={() => onActiveChange?.(null)}>
            {onSelect
              ? <button type="button" onClick={() => onSelect(it.key)} onFocus={() => onActiveChange?.(it.key)} onBlur={() => onActiveChange?.(null)}>{body}</button>
              : <span>{body}</span>}
          </li>
        )
      })}
    </ul>
  )
}

export interface GoalShiftRowProps {
  label: string
  /** Finish date today; null when the goal is never reached. */
  before: ISODate | null
  /** Finish date with the plan applied. */
  after: ISODate | null
  /** Shared by every row so they line up. See goalShiftDomain(). */
  domain: readonly [ISODate, ISODate]
  beforeLabel?: string
  afterLabel?: string
  onSelect?: () => void
  className?: string
}

/** Common range for a set of rows, from today to a little past the latest finish. */
export function goalShiftDomain(rows: readonly { before: ISODate | null; after: ISODate | null }[], today: ISODate): [ISODate, ISODate] {
  const last = rows.flatMap((r) => [r.before, r.after]).reduce<ISODate>((a, d) => (d && d > a ? d : a), addMonths(today, 6))
  return [today, addMonths(last, Math.max(1, Math.round(monthsBetween(monthOf(today), monthOf(last)) * 0.08)))]
}

export function GoalShiftRow({ label, before, after, domain, beforeLabel = 'Today’s path', afterLabel = 'With this plan', onSelect, className }: GoalShiftRowProps) {
  const [ref, size] = useSize<HTMLDivElement>()
  const [on, setOn] = useState(false)
  useDismiss(ref, on, () => setOn(false))
  const W = size.width
  const say = (d: ISODate | null) => (d ? fmtMonthYear(monthOf(d)) : 'Not reached')
  const months = before && after ? monthsBetween(monthOf(before), monthOf(after)) : before === after ? 0 : after ? -Infinity : Infinity
  const change = months === 0 ? 'No change' : months === -Infinity ? 'Now reached' : months === Infinity ? 'No longer reached' : `${Math.abs(months)} mo ${months > 0 ? 'later' : 'sooner'}`
  const tone = months === 0 ? 'var(--text-3)' : months > 0 ? 'var(--negative)' : 'var(--positive)'
  const span = Math.max(1, diffDays(domain[0], domain[1]))
  const X = (d: ISODate | null) => (d ? clamp(diffDays(domain[0], d) / span, 0, 1) : 1) * (W - 16) + 8
  const [a, b] = [X(before), X(after)]
  const y = 12
  return (
    <div
      className={cx('lc-shift', onSelect && 'lc-click', className)} tabIndex={0} role={onSelect ? 'button' : 'group'}
      aria-label={`${label}. ${beforeLabel}: ${say(before)}. ${afterLabel}: ${say(after)}. ${change}`}
      onPointerEnter={() => setOn(true)} onPointerLeave={(e) => e.pointerType === 'mouse' && setOn(false)}
      onFocus={() => setOn(true)} onBlur={() => setOn(false)} onClick={onSelect} onKeyDown={(e) => activate(e, onSelect)}
    >
      <div className="lc-shift-row">
        <span className="lc-shift-name">{label}</span>
        <div className="lc-shift-track" ref={ref} aria-hidden="true">
          {W > 0 && (
            <svg width={W} height={24}>
              <line className="lc-rail" x1={0} x2={W} y1={y} y2={y} />
              {a !== b && <line x1={a} x2={b} y1={y} y2={y} stroke={tone} strokeWidth={4} opacity={0.5} className="lc-late" />}
              <circle cx={a} cy={y} r={6} fill="var(--surface)" stroke="var(--text-3)" strokeWidth={2} strokeDasharray={before ? undefined : '2 2'} />
              {after
                ? <circle cx={b} cy={y} r={a === b ? 3.5 : 6} fill="var(--accent)" style={{ '--from': `${a - b}px` } as CSSProperties} className="lc-slide" />
                : <path d={`M${b - 5},${y - 5}l10,10m0,-10l-10,10`} stroke="var(--negative)" strokeWidth={2.5} strokeLinecap="round" />}
            </svg>
          )}
          {on && W > 0 && (
            <Tooltip x={(a + b) / 2} y={0} gap={Math.abs(a - b) / 2 + 14} width={W} height={24} title={label}
              rows={[{ label: beforeLabel, value: say(before), color: 'var(--text-3)' }, { label: afterLabel, value: say(after), color: 'var(--accent)' }]} />
          )}
        </div>
        <span className="lc-shift-end"><b>{say(after)}</b><small style={{ color: tone }}>{change}</small></span>
      </div>
    </div>
  )
}
