import { useState, type CSSProperties } from 'react'
import { addDays, addMonths, daysInMonth, diffDays, fmtDate, fmtMonth, fmtMonthShort, monthOf, monthStart, weekday } from '../core/dates'
import type { ISODate, ISOMonth } from '../core/types'
import { Tooltip, activate, clamp, cx, formatters, rove, useDismiss, useHidden, useSize, type ValueProps } from './common'
import { heatLevels, placeLabels, textWidth } from './scale'

interface HeatProps extends ValueProps {
  values: Readonly<Record<ISODate, number>>
  today: ISODate
  weekStart?: 0 | 1
  /** Base colour of the scale. Default: the expense colour. */
  color?: string
  onSelect?: (date: ISODate, value: number) => void
  selected?: ISODate | null
  /** Accessible name. */
  label?: string
  /** Wording for days without a value. */
  zeroText?: string
  className?: string
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export interface DayHeatmapProps extends HeatProps { month: ISOMonth }

export function DayHeatmap({
  month, values, today, weekStart = 0, color = 'var(--expense)', onSelect, selected, label = `Daily spending, ${fmtMonth(month)}`, zeroText = 'No spending', formatValue, hideValues: hideProp, className,
}: DayHeatmapProps) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, size] = useSize<HTMLDivElement>()
  const [active, setActive] = useState<{ i: number; x: number; y: number; w: number } | null>(null)
  const [stop, setStop] = useState<number | null>(null)
  useDismiss(ref, active !== null, () => setActive(null))
  const { show, say } = formatters(formatValue, hideValues)
  const first = monthStart(month)
  const days = Array.from({ length: daysInMonth(month) }, (_, i) => addDays(first, i))
  const level = heatLevels(days.map((d) => values[d] ?? 0))
  const home = [selected, today].map((d) => (d ? days.indexOf(d) : -1)).find((i) => i >= 0) ?? 0
  const tabStop = Math.min(stop ?? home, days.length - 1)
  const lead = (weekday(first) - weekStart + 7) % 7
  const text = (d: ISODate, f: (v: number) => string) => (values[d] ? f(values[d]) : d > today ? 'Upcoming' : zeroText)
  const enter = (i: number, el: HTMLElement) => setActive({ i, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2, w: el.offsetWidth })
  const now = active && days[active.i]

  return (
    <div ref={ref} className={cx('lc-days', className)} style={{ '--c': color } as CSSProperties} role="group" aria-label={label} data-rove>
      {WEEKDAYS.map((_, i) => <span key={i} className="lc-dow" aria-hidden="true">{WEEKDAYS[(i + weekStart) % 7][0]}</span>)}
      {days.map((d, i) => {
        const select = onSelect && (() => onSelect(d, values[d] ?? 0))
        return (
          <div
            key={d} data-i={i} tabIndex={i === tabStop ? 0 : -1} role={onSelect ? 'button' : 'img'}
            aria-label={`${fmtDate(d)}${d === today ? ', today' : ''}: ${text(d, say)}`} aria-pressed={onSelect ? d === selected : undefined}
            className={cx('lc-day', `lc-l${level(values[d] ?? 0)}`, d > today && 'lc-future', d === today && 'lc-now', d === selected && 'lc-sel', onSelect && 'lc-click')}
            style={i === 0 ? { gridColumnStart: lead + 1 } : undefined}
            onPointerEnter={(e) => enter(i, e.currentTarget)} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
            onFocus={(e) => { enter(i, e.currentTarget); setStop(i) }} onBlur={() => setActive(null)} onClick={select}
            onKeyDown={(e) => { activate(e, select); rove(e, i, days.length, { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }) }}
          >
            {i + 1}
          </div>
        )
      })}
      {active && now && (
        <Tooltip x={active.x} y={active.y} gap={active.w / 2 + 6} width={size.width} height={size.height} title={fmtDate(now)}
          rows={[{ label: text(now, show), value: '' }]} />
      )}
    </div>
  )
}

export interface YearHeatmapProps extends HeatProps {
  /** Default: the twelve months ending today. */
  start?: ISODate
  end?: ISODate
}

const GUTTER = 32
const HEAD = 20

/** Weeks as columns. Narrow containers wrap the year onto several rows instead of scrolling. */
export function YearHeatmap({
  values, today, start, end = today, weekStart = 0, color = 'var(--expense)', onSelect, selected, label = 'Daily spending by week', zeroText = 'No spending', formatValue, hideValues: hideProp, className,
}: YearHeatmapProps) {
  const hideValues = useHidden(hideProp, formatValue)
  const [ref, size] = useSize<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const [stop, setStop] = useState<number | null>(null)
  useDismiss(ref, active !== null, () => setActive(null))
  const { show, say } = formatters(formatValue, hideValues)
  const from = start ?? addDays(addMonths(end, -12), 1)
  const count = Math.max(1, diffDays(from, end) + 1)
  const days = Array.from({ length: count }, (_, i) => addDays(from, i))
  const level = heatLevels(days.map((d) => values[d] ?? 0))
  const lead = (weekday(from) - weekStart + 7) % 7
  const weeks = Math.ceil((lead + count) / 7)

  const W = size.width
  const room = Math.max(40, W - GUTTER)
  const panels = Math.ceil(weeks / Math.max(1, Math.floor(room / 12)))
  const cols = Math.ceil(weeks / panels)
  const pitch = Math.min(24, room / cols)
  const gap = pitch > 15 ? 3 : 2
  const cell = pitch - gap
  const panelH = HEAD + pitch * 7
  const H = panels * panelH + (panels - 1) * 14
  const spot = (i: number) => {
    const w = Math.floor((i + lead) / 7)
    return { x: GUTTER + (w % cols) * pitch, y: Math.floor(w / cols) * (panelH + 14) + HEAD + ((i + lead) % 7) * pitch }
  }
  const heads = Array.from({ length: panels }, (_, p) => {
    const months = days
      .flatMap((d, i) => (Math.floor(Math.floor((i + lead) / 7) / cols) === p && (d.endsWith('-01') || (i === 0 && Number(d.slice(8)) < 15)) ? [{ d, i }] : []))
      .map(({ d, i }) => {
        const t = d.slice(5, 7) === '01' && count > 370 ? d.slice(0, 4) : fmtMonthShort(monthOf(d))
        return { t, w: textWidth(t), x: spot(i).x }
      })
    const at = placeLabels(months.map((m) => ({ x: m.x + m.w / 2, w: m.w })), GUTTER, Math.max(W, GUTTER + 40), 6)
    return months.map((m, i) => ({ t: m.t, x: at[i] }))
  })
  const home = selected && selected >= from && selected <= end ? diffDays(from, selected) : clamp(diffDays(from, today), 0, count - 1)
  const tabStop = Math.min(stop ?? home, count - 1)
  const text = (d: ISODate, f: (v: number) => string) => (values[d] ? f(values[d]) : d > today ? 'Upcoming' : zeroText)
  const tip = active === null || active >= count ? null : { ...spot(active), d: days[active] }

  return (
    <div ref={ref} className={cx('lc-year', className)} style={{ '--c': color } as CSSProperties} role="group" aria-label={`${label}, ${fmtDate(from)} to ${fmtDate(end)}`} data-rove>
      {W > 0 && (
        <svg width={W} height={H}>
          <g aria-hidden="true">
            {heads.map((h, p) => (
              <g key={p}>
                {h.map((m) => m.x !== null && <text key={m.t + m.x} className="lc-tick" x={m.x} y={p * (panelH + 14) + 12} textAnchor="middle">{m.t}</text>)}
                {WEEKDAYS.map((_, r) => {
                  const day = (r + weekStart) % 7
                  return day % 2 === 1 && (
                    <text key={r} className="lc-tick lc-tick-sm" x={0} y={p * (panelH + 14) + HEAD + r * pitch + cell / 2 + 4}>{WEEKDAYS[day]}</text>
                  )
                })}
              </g>
            ))}
          </g>
          {days.map((d, i) => {
            const select = onSelect && (() => onSelect(d, values[d] ?? 0))
            return (
              <rect
                key={d} {...spot(i)} width={cell} height={cell} rx={Math.min(4, cell / 4)} data-i={i} tabIndex={i === tabStop ? 0 : -1}
                role={onSelect ? 'button' : 'img'} aria-label={`${fmtDate(d)}: ${text(d, say)}`}
                className={cx('lc-cell', `lc-l${level(values[d] ?? 0)}`, d > today && 'lc-future', d === today && 'lc-now', d === selected && 'lc-sel', onSelect && 'lc-click')}
                onPointerEnter={() => setActive(i)} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
                onFocus={() => { setActive(i); setStop(i) }} onBlur={() => setActive(null)} onClick={select}
                onKeyDown={(e) => { activate(e, select); rove(e, i, count, { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }) }}
              />
            )
          })}
        </svg>
      )}
      <div className="lc-scale" aria-hidden="true">Less{[0, 1, 2, 3, 4].map((l) => <i key={l} className={`lc-l${l}`} />)}More</div>
      {tip && (
        <Tooltip x={tip.x + cell / 2} y={tip.y + cell / 2} gap={cell / 2 + 6} width={W} height={H} title={fmtDate(tip.d)} rows={[{ label: text(tip.d, show), value: '' }]} />
      )}
    </div>
  )
}
