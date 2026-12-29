import { useState } from 'react'
import { Empty, PALETTE, SvgText, Tooltip, activate, axisLabels, clamp, cx, formatters, labelWidth, rove, useDismiss, useHidden, useSize, type Formatter, type FrameProps, type TipRow, type ValueProps } from './common'
import { niceScale, placeLabels, textWidth, truncate } from './scale'

export interface BarDatum<K extends string = string> {
  key: string
  /** Short axis label. */
  label: string
  /** Longer tooltip heading, e.g. "December 2026". */
  title?: string
  values: Partial<Record<K, number>>
}
export interface BarSeries<K extends string = string> { key: K; name: string; color?: string }
export interface BarChartProps<K extends string, D extends BarDatum<K>> extends FrameProps, ValueProps {
  data: readonly D[]
  series: readonly BarSeries<K>[]
  mode?: 'grouped' | 'stacked'
  /** Key of the datum to emphasise; the others are muted. */
  highlight?: string
  onSelect?: (datum: D, index: number) => void
  formatAxis?: Formatter
  /** false gives a compact strip without values or gridlines. */
  axis?: boolean
  /** Adds a total row to stacked tooltips. Default true. */
  showTotal?: boolean
}

/** Bar rounded only at the end away from the baseline. */
const barPath = (x: number, w: number, base: number, end: number, round: number) => {
  const r = Math.min(round, w / 2, Math.abs(end - base))
  const s = end < base ? 1 : -1
  return `M${x},${base}V${end + s * r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end + s * r}V${base}Z`
}

export function BarChart<K extends string, D extends BarDatum<K>>({
  data, series, label, mode = 'grouped', height = 260, highlight, onSelect, formatValue, formatAxis, hideValues: hideProp, axis = true, showTotal = true, emptyText, className,
}: BarChartProps<K, D>) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, size] = useSize<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const [stop, setStop] = useState<number | null>(null)
  useDismiss(ref, active !== null, () => setActive(null))
  if (!data.length || !series.length) return <Empty label={label} height={height} text={emptyText} className={className} />

  const W = size.width
  const H = height === 'fill' ? Math.max(size.height, 80) : height
  const { show, say } = formatters(formatValue, hideValues)
  const stacked = mode === 'stacked'
  const val = (d: D, k: K) => {
    const v = d.values[k] ?? 0
    return Number.isFinite(v) ? v : 0
  }
  const sum = (d: D, sign?: 1 | -1) => series.reduce((a, s) => a + (sign && val(d, s.key) * sign < 0 ? 0 : val(d, s.key)), 0)
  const ends = data.flatMap((d) => (stacked ? [sum(d, 1), sum(d, -1)] : series.map((s) => val(d, s.key))))
  const lo = ends.reduce((a, b) => Math.min(a, b), 0)
  const hi = ends.reduce((a, b) => Math.max(a, b), 0)
  const top = axis ? 10 : 2
  const plotH = Math.max(16, H - top - 28)
  const nice = niceScale(lo, hi, clamp(Math.floor(plotH / 52), 2, 5), true)
  const scale = axis || (!lo && !hi) ? nice : { ...nice, min: lo, max: hi }
  const yLabels = axis ? axisLabels(scale.ticks, formatValue, formatAxis, hideValues) : []
  const left = axis ? Math.ceil(Math.max(...yLabels.map((t) => labelWidth(t)))) + 14 : 0
  const plotW = Math.max(10, W - left)
  const band = plotW / data.length
  const Y = (v: number) => top + ((scale.max - v) / (scale.max - scale.min)) * plotH
  const zero = Y(0)
  const mid = (i: number) => left + band * (i + 0.5)

  const perBand = stacked ? 1 : series.length
  const gap = perBand > 1 ? clamp(band * 0.04, 1, 4) : 0
  const room = axis ? band * 0.64 : Math.max(band - 10, band * 0.7)
  const bar = Math.max(1, Math.min(axis ? 48 : 96, (room - gap * (perBand - 1)) / perBand))
  const group = bar * perBand + gap * (perBand - 1)

  // Short labels (months) are thinned evenly; long names are shortened instead.
  const widest = Math.max(...data.map((d) => textWidth(d.label, 12, 600)))
  const cell = widest > 56 ? Math.min(widest, Math.max(band - 8, 48)) : widest
  const stride = Math.max(1, Math.ceil((cell + 6) / band))
  const hi0 = data.findIndex((d) => d.key === highlight)
  const pin = hi0 >= 0 ? hi0 : data.length - 1
  const shown = data.map((d, i) => ({ i, text: truncate(d.label, cell) })).filter(({ i }) => (i - pin) % stride === 0)
  const placed = placeLabels(shown.map(({ i, text }) => ({ x: mid(i), w: textWidth(text) })), 0, W, 3)

  const tabStop = clamp(stop ?? pin, 0, data.length - 1)
  const withTotal = stacked && showTotal && series.length > 1
  const speak = (d: D) =>
    `${d.title ?? d.label}: ${series.map((s) => (series.length > 1 ? `${s.name} ${say(val(d, s.key))}` : say(val(d, s.key)))).join(', ')}${withTotal ? `, Total ${say(sum(d))}` : ''}`
  const tipRows = (d: D): TipRow[] => [
    ...series.map((s, k) => ({ label: s.name, value: show(val(d, s.key)), color: s.color ?? PALETTE[k % PALETTE.length] })),
    ...(withTotal ? [{ label: 'Total', value: show(sum(d)), strong: true }] : []),
  ]
  const now = active === null ? null : data[active]

  return (
    <div ref={ref} className={cx('lc-frame', className)} style={{ height: height === 'fill' ? '100%' : height }} role="group" aria-roledescription="bar chart" aria-label={label} data-rove>
      {W > 0 && (
        <svg width={W} height={H}>
          <g aria-hidden="true">
            {axis && scale.ticks.map((t, k) => (
              <g key={t}>
                <line className={t === 0 && scale.min < 0 ? 'lc-zero' : 'lc-grid'} x1={left} x2={W} y1={Math.round(Y(t)) + 0.5} y2={Math.round(Y(t)) + 0.5} />
                <SvgText className="lc-tick" x={left - 12} y={Y(t) + 4} anchor="end" text={yLabels[k]} />
              </g>
            ))}
            {!axis && <line className="lc-grid" x1={0} x2={W} y1={Math.round(zero) + 0.5} y2={Math.round(zero) + 0.5} />}
            {shown.map(({ i, text }, k) => placed[k] !== null && (
              <text key={data[i].key} className={cx('lc-tick', i === hi0 && 'lc-tick-on')} x={placed[k]} y={H - 7} textAnchor="middle">{text}</text>
            ))}
          </g>
          {data.map((d, i) => {
            const x0 = mid(i) - group / 2
            const run = { up: 0, down: 0 }
            const lastOf = (sign: number) => series.findLast((s) => val(d, s.key) * sign > 0)?.key
            const select = onSelect && (() => onSelect(d, i))
            return (
              <g
                key={d.key} data-i={i} className={cx('lc-group', onSelect && 'lc-click')} tabIndex={i === tabStop ? 0 : -1}
                role={onSelect ? 'button' : 'img'} aria-label={speak(d)} aria-current={i === hi0 || undefined}
                onPointerEnter={() => setActive(i)} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
                onFocus={() => { setActive(i); setStop(i) }} onBlur={() => setActive(null)} onClick={select}
                onKeyDown={(e) => { activate(e, select); rove(e, i, data.length, { ArrowLeft: -1, ArrowRight: 1 }) }}
              >
                <rect className="lc-hit" x={left + band * i + 1} y={top - 1} width={Math.max(1, band - 2)} height={plotH + 1} rx={6} />
                {series.map((s, k) => {
                  const v = val(d, s.key)
                  if (!v) return null
                  let from = 0
                  if (stacked) {
                    from = v > 0 ? run.up : run.down
                    if (v > 0) run.up += v
                    else run.down += v
                  }
                  const dir = v > 0 ? -1 : 1
                  const start = Y(from) + (stacked && from ? dir : 0)
                  const end = v > 0 ? Math.min(Y(from + v), start - 1.5) : Math.max(Y(from + v), start + 1.5)
                  const outer = !stacked || lastOf(Math.sign(v)) === s.key
                  return (
                    <path
                      key={s.key} className={cx('lc-bar', hi0 >= 0 && i !== hi0 && 'lc-muted')} fill={s.color ?? PALETTE[k % PALETTE.length]}
                      style={{ transformOrigin: `0 ${zero}px`, animationDelay: `${Math.min(i * 18, 220)}ms` }}
                      d={barPath(x0 + (stacked ? 0 : k * (bar + gap)), bar, start, end, outer ? 5 : 0)}
                    />
                  )
                })}
              </g>
            )
          })}
        </svg>
      )}
      {now && active !== null && W > 0 && (
        <Tooltip x={mid(active)} y={Y(Math.max(0, stacked ? sum(now, 1) : Math.max(...series.map((s) => val(now, s.key)))))} width={W} height={H}
          gap={group / 2 + 8} title={now.title ?? now.label} rows={tipRows(now)} />
      )}
    </div>
  )
}
