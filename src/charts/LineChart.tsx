import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { diffDays, fmtDate } from '../core/dates'
import type { ISODate } from '../core/types'
import { Empty, PALETTE, SvgText, Tooltip, axisLabels, clamp, cx, formatters, labelWidth, useDismiss, useHidden, useSize, useSvgId, type Formatter, type FrameProps, type ValueProps } from './common'
import { linePath, lineRuns, niceScale, placeLabels, textWidth, timeTicks, type Pt } from './scale'

export interface LinePoint { date: ISODate; value: number; /** Not known, only worked out. The line is dotted there and the tooltip says so. */ estimated?: boolean }
export interface LineSeries<K extends string = string> {
  key: K
  name: string
  points: readonly LinePoint[]
  color?: string
  dashed?: boolean
  /** Soft gradient between the line and zero (or the chart floor). */
  area?: boolean
  endDot?: boolean
}
export interface LineChartProps<K extends string = string> extends FrameProps, ValueProps {
  series: readonly LineSeries<K>[]
  formatAxis?: Formatter
  /** Tooltip heading. Default: "Dec 24, 2026". */
  formatDate?: (date: ISODate) => string
  reference?: { value: number; label: string; color?: string }
  /** Draws a labelled divider when the date is inside the range. */
  today?: ISODate
  /** Force the axis to include zero (true) or not (false). Default: decided from the data. */
  zero?: boolean
  smooth?: boolean
}

const BOTTOM = 28

export function LineChart<K extends string = string>({
  series, label, height = 260, formatValue, formatAxis, formatDate = fmtDate, hideValues: hideProp, reference, today, zero, smooth = true, emptyText, className,
}: LineChartProps<K>) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, size] = useSize<HTMLDivElement>()
  const id = useSvgId()
  const [active, setActive] = useState<number | null>(null)
  useDismiss(ref, active !== null, () => setActive(null))

  const { lines, dates } = useMemo(() => {
    const lines = series.map((s, i) => {
      const byDate = new Map(s.points.filter((p) => Number.isFinite(p.value)).map((p) => [p.date, p.value]))
      const guessed = new Set(s.points.flatMap((p) => (p.estimated && byDate.has(p.date) ? [p.date] : [])))
      return { ...s, color: s.color ?? PALETTE[i % PALETTE.length], byDate, guessed, points: [...byDate].map(([date, value]) => ({ date, value })).sort((a, b) => (a.date < b.date ? -1 : 1)) }
    }).filter((s) => s.points.length)
    return { lines, dates: [...new Set(lines.flatMap((s) => s.points.map((p) => p.date)))].sort() }
  }, [series])

  if (!dates.length) return <Empty label={label} height={height} text={emptyText} className={className} />

  const W = size.width
  const H = height === 'fill' ? Math.max(size.height, 120) : height
  const { show, say } = formatters(formatValue, hideValues)
  const all = lines.flatMap((s) => s.points.map((p) => p.value))
  const lo = all.reduce((a, b) => Math.min(a, b))
  const hi = all.reduce((a, b) => Math.max(a, b))
  const top = today && today >= dates[0] && today <= dates[dates.length - 1] ? 24 : 10
  const plotH = Math.max(20, H - top - BOTTOM)
  const scale = niceScale(Math.min(lo, reference?.value ?? lo), Math.max(hi, reference?.value ?? hi), clamp(Math.floor(plotH / 52), 2, 5), zero)
  const yLabels = axisLabels(scale.ticks, formatValue, formatAxis, hideValues)
  const left = Math.ceil(Math.max(...yLabels.map((t) => labelWidth(t)))) + 14
  const right = W - 10
  const plotW = Math.max(10, right - left)
  const span = diffDays(dates[0], dates[dates.length - 1])
  const X = (d: ISODate) => (span ? left + (diffDays(dates[0], d) / span) * plotW : left + plotW / 2)
  const Y = (v: number) => top + ((scale.max - v) / (scale.max - scale.min)) * plotH
  const xs = dates.map(X)
  const floor = Y(clamp(0, scale.min, scale.max))

  const xTicks = timeTicks(dates, plotW / clamp(plotW / 7, span > 75 ? 44 : 56, 120))
  const xPlaced = placeLabels(xTicks.map((t) => ({ x: X(t.date), w: textWidth(t.label) })), left - 8, W, 12)

  const geo = lines.map((s) => {
    const pts: Pt[] = s.points.map((p) => [X(p.date), Y(p.value)])
    return { s, pts, d: linePath(pts, smooth), runs: lineRuns(pts, s.points.map((p) => s.guessed.has(p.date)), smooth), last: pts[pts.length - 1] }
  })

  let refLabel: { x: number; y: number; anchor: 'start' | 'end' } | null = null
  if (reference && W) {
    const w = labelWidth(reference.label, 12, 500)
    const y = Y(reference.value)
    const spots = ([[right, -7, 'end'], [right, 16, 'end'], [left + 4, -7, 'start'], [left + 4, 16, 'start']] as const).map(([x, dy, anchor]) => {
      const x0 = (anchor === 'end' ? x - w : x) - 4
      const [y0, y1] = [y + dy - 13, y + dy + 5]
      const outside = y0 < top - 8 || y1 > top + plotH ? 1000 : 0
      const near = geo.flatMap((g) => g.pts).filter((p) => p[0] >= x0 && p[0] <= x0 + w + 8 && p[1] >= y0 && p[1] <= y1).length
      return { x, y: y + dy, anchor, cost: outside + near }
    })
    refLabel = spots.reduce((a, b) => (b.cost < a.cost ? b : a))
  }

  const i = active === null ? null : Math.min(active, dates.length - 1)
  // Series on different dates show their latest known value, but never beyond their own range.
  const valueAt = (s: (typeof lines)[number], d: ISODate) =>
    s.byDate.get(d) ?? (d > s.points[0].date && d < s.points[s.points.length - 1].date ? s.points.findLast((p) => p.date < d)?.value : undefined)
  const rowsAt = (n: number, f: Formatter) =>
    lines.flatMap((s) => {
      const v = valueAt(s, dates[n])
      return v === undefined ? [] : [{ s, v, text: f(v), name: s.guessed.has(dates[n]) ? `${s.name}, estimated` : s.name }]
    })
  const speak = (n: number) => `${formatDate(dates[n])}: ${rowsAt(n, say).map((r) => (lines.length > 1 ? `${r.name} ${r.text}` : r.name === r.s.name ? r.text : `${r.text}, estimated`)).join(', ')}`
  const summary = [
    label,
    `${formatDate(dates[0])} to ${formatDate(dates[dates.length - 1])}`,
    ...(hideValues ? ['Amounts hidden'] : lines.map((s) => `${s.name}: from ${say(s.points[0].value)} to ${say(s.points[s.points.length - 1].value)}`)),
    ...(lines.some((s) => s.guessed.size) ? ['Some values are estimated'] : []),
    ...(reference ? [`${reference.label}: ${say(reference.value)}`] : []),
  ].join('. ')

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    let a = 0
    let b = xs.length - 1
    while (b - a > 1) {
      const m = (a + b) >> 1
      if (xs[m] < px) a = m
      else b = m
    }
    setActive(px - xs[a] <= xs[b] - px ? a : b)
  }
  const onKey = (e: KeyboardEvent) => {
    const from = i ?? dates.length - 1
    const step = e.shiftKey ? 10 : 1
    const next = { ArrowLeft: from - step, ArrowDown: from - step, ArrowRight: from + step, ArrowUp: from + step, PageDown: from - 10, PageUp: from + 10, Home: 0, End: dates.length - 1 }[e.key]
    if (e.key === 'Escape') setActive(null)
    if (next === undefined) return
    e.preventDefault()
    setActive(clamp(next, 0, dates.length - 1))
  }

  const tipY = i === null ? 0 : Math.min(...rowsAt(i, show).map((r) => Y(r.v)))
  return (
    <div
      ref={ref} className={cx('lc-frame lc-line', className)} style={{ height: height === 'fill' ? '100%' : height }}
      tabIndex={0} role="slider" aria-roledescription="chart" aria-label={summary} aria-orientation="horizontal"
      aria-valuemin={1} aria-valuemax={dates.length} aria-valuenow={(i ?? dates.length - 1) + 1} aria-valuetext={speak(i ?? dates.length - 1)}
      onPointerMove={point} onPointerDown={point} onPointerCancel={() => setActive(null)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && setActive((a) => a ?? dates.length - 1)}
      onBlur={() => setActive(null)} onKeyDown={onKey}
    >
      {W > 0 && (
        <svg width={W} height={H} aria-hidden="true">
          <defs>
            <clipPath id={`${id}-clip`}>
              <rect className="lc-reveal" x={left - 6} y={0} width={plotW + 16} height={H} style={{ transformOrigin: `${left - 6}px 0` }} />
            </clipPath>
            {geo.filter((g) => g.s.area).map(({ s }) => {
              const vs = s.points.map((p) => p.value)
              const y1 = Math.min(Y(vs.reduce((a, b) => Math.max(a, b))), floor)
              const y2 = Math.max(Y(vs.reduce((a, b) => Math.min(a, b))), floor)
              const mid = y2 > y1 ? (floor - y1) / (y2 - y1) : 1
              return (
                <linearGradient key={s.key} id={`${id}-${s.key}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={y1} y2={y2 > y1 ? y2 : y1 + 1}>
                  <stop className="lc-area-stop" offset="0" stopColor={s.color} />
                  <stop offset={mid} stopColor={s.color} stopOpacity="0" />
                  {mid < 1 && <stop className="lc-area-stop" offset="1" stopColor={s.color} />}
                </linearGradient>
              )
            })}
          </defs>
          {scale.ticks.map((t, k) => (
            <g key={t}>
              <line className={t === 0 && scale.min < 0 ? 'lc-zero' : 'lc-grid'} x1={left} x2={right} y1={Math.round(Y(t)) + 0.5} y2={Math.round(Y(t)) + 0.5} />
              <SvgText className="lc-tick" x={left - 12} y={Y(t) + 4} anchor="end" text={yLabels[k]} />
            </g>
          ))}
          {xTicks.map((t, k) => xPlaced[k] !== null && <text key={t.date} className="lc-tick" x={xPlaced[k]} y={H - 7} textAnchor="middle">{t.label}</text>)}
          {top === 24 && today && (
            <g>
              <line className="lc-today" x1={X(today)} x2={X(today)} y1={top - 6} y2={top + plotH} />
              <text className="lc-tick lc-today-label" x={clamp(X(today), left + 16, W - 18)} y={12} textAnchor="middle">Today</text>
            </g>
          )}
          <g clipPath={`url(#${id}-clip)`}>
            {geo.map(({ s, pts, d, last }) => s.area && pts.length > 1 && (
              <path key={s.key} d={`${d}L${last[0]},${floor}L${pts[0][0]},${floor}Z`} fill={`url(#${id}-${s.key})`} />
            ))}
            {[...geo].reverse().map(({ s, runs }) => runs.map((r, k) => (
              <path key={`${s.key}-${k}`} className={r.estimated ? 'lc-stroke lc-estimated' : 'lc-stroke'} d={r.d} stroke={s.color} strokeDasharray={r.estimated ? undefined : s.dashed ? '5 5' : undefined} />
            )))}
          </g>
          {reference && refLabel && (
            <g style={{ color: reference.color ?? 'var(--negative)' }}>
              <line className="lc-ref" x1={left} x2={right} y1={Y(reference.value)} y2={Y(reference.value)} />
              <SvgText className="lc-ref-label" x={refLabel.x} y={refLabel.y} anchor={refLabel.anchor} weight={500} text={reference.label} />
            </g>
          )}
          {geo.map(({ s, pts, last }) => (s.endDot || pts.length === 1) && <circle key={s.key} className="lc-dot lc-late" cx={last[0]} cy={last[1]} r={5} fill={s.color} />)}
          {i !== null && (
            <g>
              <line className="lc-cross" x1={xs[i]} x2={xs[i]} y1={top} y2={top + plotH} />
              {lines.map((s) => s.byDate.has(dates[i]) && <circle key={s.key} className="lc-dot" cx={xs[i]} cy={Y(s.byDate.get(dates[i])!)} r={5} fill={s.color} />)}
            </g>
          )}
        </svg>
      )}
      {i !== null && W > 0 && (
        <Tooltip x={xs[i]} y={tipY} width={W} height={H} title={formatDate(dates[i])}
          rows={rowsAt(i, show).map((r) => ({ label: r.name, value: r.text, color: r.s.color, dashed: r.s.dashed }))} />
      )}
    </div>
  )
}
