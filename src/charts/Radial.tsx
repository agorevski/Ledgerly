import { useState, type CSSProperties, type ReactNode } from 'react'
import { pct } from '../core/money'
import { Masked } from '../ui/masked'
import { PALETTE, activate, clamp, cx, formatters, labelWidth, rove, useDismiss, useHidden, useSize, type ValueProps } from './common'
import { sliceAngles } from './scale'

export interface DonutItem { key: string; label: string; value: number; color?: string }
export interface DonutProps<T extends DonutItem> extends ValueProps {
  items: readonly T[]
  label: string
  /** Largest diameter; shrinks to fit its container. */
  size?: number
  thickness?: number
  centerLabel?: string
  /** Overrides the computed total in the default centre. */
  total?: number
  /** Replaces the default centre. Receives the hovered, focused or selected item. */
  center?: (active: T | null) => ReactNode
  selected?: string | null
  onSelect?: (item: T) => void
  /** Pair with Legend to highlight both together. */
  activeKey?: string | null
  onActiveChange?: (key: string | null) => void
  className?: string
}

const xy = (c: number, r: number, a: number) => [c + r * Math.sin(a), c - r * Math.cos(a)] as const

/** Ring sector with rounded corners and parallel gaps. */
function sector(c: number, R: number, r: number, a0: number, a1: number, gap: number, corner: number): string {
  const half = (a1 - a0) / 2
  let g = gap / 2
  let k = corner
  const outer = () => Math.asin(Math.min(1, (g + k) / (R - k)))
  const inner = () => Math.asin(Math.min(1, (g + k) / (r + k)))
  while (Math.max(outer(), inner()) > half * 0.95 && (k > 0.2 || g > 0.2)) {
    if (k > 0.2) k *= 0.7
    else g *= 0.7
  }
  const [oa, ia] = [outer(), inner()]
  const edge = (a: number, d: number, side: 1 | -1) => {
    const [x, y] = xy(c, d, a)
    return `${(x + side * g * Math.cos(a)).toFixed(2)},${(y + side * g * Math.sin(a)).toFixed(2)}`
  }
  const at = (a: number, d: number) => xy(c, d, a).map((n) => n.toFixed(2)).join(',')
  const de = Math.sqrt((R - k) ** 2 - (g + k) ** 2)
  const di = Math.sqrt((r + k) ** 2 - (g + k) ** 2)
  const big = (t: number) => (a1 - a0 - 2 * t > Math.PI ? 1 : 0)
  const turn = `A${k},${k} 0 0 1 `
  return `M${edge(a0, di, 1)}L${edge(a0, de, 1)}${turn}${at(a0 + oa, R)}A${R},${R} 0 ${big(oa)} 1 ${at(a1 - oa, R)}${turn}${edge(a1, de, -1)}`
    + `L${edge(a1, di, -1)}${turn}${at(a1 - ia, r)}A${r},${r} 0 ${big(ia)} 0 ${at(a0 + ia, r)}${turn}${edge(a0, di, 1)}Z`
}

export function Donut<T extends DonutItem>({
  items, label, size = 200, thickness, centerLabel = 'Total', total, center, selected, onSelect, activeKey, onActiveChange, formatValue, hideValues: hideProp, className,
}: DonutProps<T>) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, box] = useSize<HTMLDivElement>()
  const [own, setOwn] = useState<string | null>(null)
  const [stop, setStop] = useState(0)
  const setActive = (k: string | null) => { setOwn(k); onActiveChange?.(k) }
  useDismiss(ref, own !== null, () => setActive(null))
  const { show, say } = formatters(formatValue, hideValues)

  const slices = items.map((item, i) => ({ item, color: item.color ?? PALETTE[i % PALETTE.length] })).filter((s) => s.item.value > 0)
  const sum = slices.reduce((a, s) => a + s.item.value, 0)
  const S = box.width
  const c = S / 2
  const R = Math.max(1, c - 2)
  const t = Math.min(thickness ?? clamp(S * 0.13, 8, 30), R * 0.7)
  const r = R - t
  const angles = sliceAngles(slices.map((s) => s.item.value), 7 / R)
  const starts = angles.map((_, i) => angles.slice(0, i).reduce((a, b) => a + b, 0))
  const onKey = (activeKey !== undefined ? activeKey : own) ?? selected ?? null
  const on = slices.find((s) => s.item.key === onKey)?.item ?? null

  const big = show(on ? on.value : (total ?? sum))
  const fit = ((r * 1.62) / Math.max(1, labelWidth(big, 10, 600))) * 10
  const roomy = r > 34
  return (
    <div ref={ref} className={cx('lc-donut', className)} style={{ maxWidth: size }} role="group" aria-roledescription="donut chart" aria-label={`${label}. ${centerLabel}: ${say(total ?? sum)}`} data-rove>
      {S > 0 && (
        <svg width={S} height={S}>
          {slices.length < 2 && <circle cx={c} cy={c} r={R - t / 2} fill="none" stroke="var(--sunken)" strokeWidth={t} />}
          {slices.map(({ item, color }, i) => {
            const select = onSelect && (() => onSelect(item))
            const props = {
              'data-i': i, tabIndex: i === Math.min(stop, slices.length - 1) ? 0 : -1,
              role: onSelect ? 'button' : 'img', 'aria-pressed': onSelect ? item.key === selected : undefined,
              'aria-label': `${item.label}: ${say(item.value)}, ${pct(item.value / sum)}`,
              className: cx('lc-slice', on && on !== item && 'lc-dim', onSelect && 'lc-click'),
              onPointerEnter: () => setActive(item.key),
              onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && setActive(null),
              onFocus: () => { setActive(item.key); setStop(i) }, onBlur: () => setActive(null), onClick: select,
              onKeyDown: (e: React.KeyboardEvent<SVGElement>) => {
                activate(e, select)
                rove(e, i, slices.length, { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 })
              },
            }
            return slices.length === 1
              ? <circle key={item.key} {...props} cx={c} cy={c} r={R - t / 2} fill="none" stroke={color} strokeWidth={t} />
              : <path key={item.key} {...props} fill={color} d={sector(c, R, r, starts[i], starts[i] + angles[i], 3, Math.min(4, t / 3))} />
          })}
        </svg>
      )}
      {S > 0 && (
        <div className="lc-center" style={{ inset: t + 6 }}>
          {center ? center(on) : (
            <>
              {roomy && <span className="lc-center-label">{on ? on.label : centerLabel}</span>}
              {fit >= 10 && <span className="lc-center-value" style={{ fontSize: Math.min(fit, 23) }}><Masked>{big}</Masked></span>}
              {on && r > 48 && <span className="lc-center-label">{pct(on.value / sum)}</span>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export interface GaugeProps extends ValueProps {
  value: number
  max: number
  label: string
  /** 0 to 1 along the arc, e.g. the share of the month that has passed. */
  marker?: number
  markerLabel?: string
  color?: string
  /** Largest width; shrinks to fit. */
  size?: number
  thickness?: number
  /** Centre content, sitting on the baseline of the arc. */
  children?: ReactNode
  className?: string
}

const ratio = (value: number, max: number) => (max > 0 && Number.isFinite(value) ? Math.max(0, value / max) : value > 0 ? 1 : 0)

export function Gauge({ value, max, label, marker, markerLabel = 'Time elapsed', color, size = 300, thickness, formatValue, hideValues: hideProp, children, className }: GaugeProps) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, box] = useSize<HTMLDivElement>()
  const { say } = formatters(formatValue, hideValues)
  const W = box.width
  const t = thickness ?? clamp(W * 0.075, 8, 22)
  const over = 6
  const c = W / 2
  const r = Math.max(1, c - t / 2 - over)
  const cy = r + t / 2 + over
  const share = ratio(value, max)
  const fill = Math.min(1, share)
  const stroke = color ?? (value > max ? 'var(--negative)' : 'var(--accent)')
  const arc = `M${c - r},${cy}A${r},${r} 0 0 1 ${c + r},${cy}`
  const m = marker === undefined ? null : clamp(marker, 0, 1) * Math.PI - Math.PI / 2
  const [m0, m1] = m === null ? [[0, 0], [0, 0]] : [r - t / 2 - over, r + t / 2 + over].map((d) => [c + d * Math.sin(m), cy - d * Math.cos(m)])
  return (
    <div ref={ref} className={cx('lc-gauge', className)} style={{ maxWidth: size, '--c': stroke } as CSSProperties}
      role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fill * 100)}
      aria-valuetext={`${say(value)} of ${say(max)}, ${pct(share)}${marker === undefined ? '' : `. ${markerLabel} ${pct(clamp(marker, 0, 1))}`}`}>
      {W > 0 && (
        <svg width={W} height={cy + t / 2 + 1} aria-hidden="true">
          <path className="lc-track" d={arc} strokeWidth={t} />
          {fill > 0 && <path className="lc-arc" d={arc} strokeWidth={t} pathLength={1} strokeDasharray={`${fill} 2`} />}
          {m !== null && (
            <g>
              <line x1={m0[0]} y1={m0[1]} x2={m1[0]} y2={m1[1]} stroke="var(--surface)" strokeWidth={6} />
              <line x1={m0[0]} y1={m0[1]} x2={m1[0]} y2={m1[1]} stroke="var(--text)" strokeWidth={2.5} strokeLinecap="round" />
            </g>
          )}
        </svg>
      )}
      {children && <div className="lc-gauge-center">{children}</div>}
    </div>
  )
}

export interface ProgressRingProps {
  /** 0 to 1. Larger values fill the ring and keep their true percentage. */
  value: number
  label: string
  size?: number
  thickness?: number
  color?: string
  trackColor?: string
  /** Defaults to the percentage; pass null for none. */
  children?: ReactNode
  className?: string
}

export function ProgressRing({ value, label, size = 56, thickness = Math.max(3, size * 0.085), color, trackColor, children, className }: ProgressRingProps) {
  const v = Number.isFinite(value) ? Math.max(0, value) : 0
  // Never round up to 100% before the goal is actually reached.
  const text = pct(v < 1 ? Math.floor(v * 100 + 1e-9) / 100 : v)
  const r = (size - thickness) / 2
  return (
    <div className={cx('lc-ring', className)} style={{ width: size, height: size, '--c': color ?? 'var(--accent)' } as CSSProperties}
      role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.floor(v * 100 + 1e-9))} aria-valuetext={text}>
      <svg width={size} height={size} aria-hidden="true">
        <circle className="lc-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={thickness} style={trackColor ? { stroke: trackColor } : undefined} />
        {v > 0 && (
          <circle className="lc-arc" cx={size / 2} cy={size / 2} r={r} strokeWidth={thickness} pathLength={1}
            strokeDasharray={`${Math.min(1, v)} 2`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
        )}
      </svg>
      <span style={{ fontSize: clamp(size * 0.24, 9, 20) }}>{children === undefined ? size >= 36 && text : children}</span>
    </div>
  )
}
