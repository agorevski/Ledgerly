import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { HIDDEN_AMOUNT, money, money0, moneyK } from '../core/money'
import { usePrivacy } from '../ui/display'
import { Masked } from '../ui/masked'
import { axisMoneyLabels, textWidth } from './scale'

export type Formatter = (value: number) => string

export interface ValueProps {
  /** Default: money(). A custom formatter is also used on the axis unless formatAxis is given. */
  formatValue?: Formatter
  /**
   * Replaces every amount, including in accessible text. Default: in privacy mode, when the values are money (no formatValue,
   * or money, money0 or moneyK). Pass it for a custom formatter of money.
   */
  hideValues?: boolean
}
export interface FrameProps {
  /** Accessible name of the chart. */
  label: string
  /** Pixels, or 'fill' to take the height of the parent. */
  height?: number | 'fill'
  emptyText?: string
  className?: string
}

export const PALETTE = ['var(--accent)', 'var(--info)', 'var(--expense)', '#c9568a', '#8a6fd1', '#b8901c', '#3a9aa8', 'var(--text-3)']

export const formatters = (format: Formatter = money, hide = false) => ({
  show: hide ? () => HIDDEN_AMOUNT : format,
  say: hide ? () => 'amount hidden' : format,
})

const isMoney = (format?: Formatter) => !format || [money, money0, moneyK].includes(format)

/** Whether a chart hides its values: `hideValues` when given, otherwise privacy mode for money. */
export function useHidden(hideValues: boolean | undefined, formatValue?: Formatter) {
  const privacy = usePrivacy()
  return hideValues ?? (privacy && isMoney(formatValue))
}

export function axisLabels(ticks: number[], formatValue?: Formatter, formatAxis?: Formatter, hide?: boolean) {
  if (hide) return ticks.map(() => HIDDEN_AMOUNT)
  if (formatAxis) return ticks.map(formatAxis)
  if (!isMoney(formatValue)) return ticks.map(formatValue!)
  return axisMoneyLabels(ticks)
}

const BLURRED = '88.8k'
/** Width of a label, counting a hidden amount as the blurred bar that is drawn for it. */
export const labelWidth = (text: string, size?: number, weight?: number) => textWidth(text.replaceAll(HIDDEN_AMOUNT, BLURRED), size, weight)

/** SVG text in which hidden amounts are blurred. Browsers disagree on CSS filters inside SVG, so this uses an SVG one. */
export function SvgText({ text, x, y, anchor = 'start', className, weight }: {
  text: string; x: number; y: number; anchor?: 'start' | 'end'; className: string; weight?: number
}) {
  const id = useSvgId()
  if (!text.includes(HIDDEN_AMOUNT)) return <text className={className} x={x} y={y} textAnchor={anchor}>{text}</text>
  const parts = text.split(HIDDEN_AMOUNT).flatMap((t, i) => (i ? [HIDDEN_AMOUNT, t] : [t]))
  let at = anchor === 'end' ? x - labelWidth(text, 12, weight) : x
  return (
    <>
      <filter id={id} x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="4.6" /></filter>
      {parts.map((t, i) => {
        const from = at
        at += labelWidth(t, 12, weight)
        return t && <text key={i} className={className} x={from} y={y} style={{ whiteSpace: 'pre' }} filter={t === HIDDEN_AMOUNT ? `url(#${id})` : undefined}>{t === HIDDEN_AMOUNT ? BLURRED : t}</text>
      })}
    </>
  )
}

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
export const useSvgId = () => `lc${useId().replace(/[^\w-]/g, '')}`

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const observed = useRef<{ el: T; ro: ResizeObserver } | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  // Runs after every render because the element appears only once a chart has data.
  useLayoutEffect(() => {
    const el = ref.current
    if (observed.current?.el === el) return
    observed.current?.ro.disconnect()
    observed.current = null
    if (!el) return
    const read = () => {
      const width = Math.floor(el.clientWidth)
      const height = Math.floor(el.clientHeight)
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    observed.current = { el, ro }
  })
  useLayoutEffect(() => () => {
    observed.current?.ro.disconnect()
    observed.current = null
  }, [])
  return [ref, size] as const
}

/** Touch has no hover, so a tapped tooltip stays until the next tap elsewhere. */
export function useDismiss(ref: RefObject<HTMLElement | null>, active: boolean, close: () => void) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!active) return
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) latest.current()
    }
    document.addEventListener('pointerdown', f)
    return () => document.removeEventListener('pointerdown', f)
  }, [ref, active])
}

/** Moves focus between `[data-i]` items. Only one item is in the tab order. */
export function rove(e: KeyboardEvent<Element>, i: number, count: number, keys: Record<string, number>) {
  let next = i
  if (e.key in keys) next = i + keys[e.key]
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = count - 1
  else return
  e.preventDefault()
  if (next < 0 || next >= count) return
  e.currentTarget.closest('[data-rove]')?.querySelector<HTMLElement>(`[data-i="${next}"]`)?.focus()
}
export const activate = (e: KeyboardEvent, f?: () => void) => {
  if (!f || (e.key !== 'Enter' && e.key !== ' ')) return
  e.preventDefault()
  f()
}

export interface TipRow { label: string; value: string; color?: string; dashed?: boolean; strong?: boolean }

/** Visual only: the focused element carries the same information for assistive technology. */
export function Tooltip({ x, y, width, height, title, rows, gap = 12 }: {
  x: number; y: number; width: number; height: number; title: string; rows: TipRow[]; gap?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { offsetWidth: w, offsetHeight: h } = el
    const right = x + gap + w <= width
    const left = x - gap - w >= 0
    el.style.left = `${right ? x + gap : left ? x - gap - w : clamp(x - w / 2, 0, Math.max(0, width - w))}px`
    // Rows shorter than the tooltip let it rise above them; charts keep it inside.
    const above = Math.max(y - h - 12, height > h ? 0 : -h - 12)
    el.style.top = `${right || left ? clamp(y - h / 2, 0, Math.max(0, height - h)) : above}px`
  })
  return (
    <div className="lc-tip" ref={ref} aria-hidden="true">
      <div className="lc-tip-title">{title}</div>
      {rows.map((r, i) => (
        <div key={i} className={cx('lc-tip-row', r.strong && 'lc-strong')}>
          {r.color && <Swatch color={r.color} shape={r.dashed ? 'dashed' : 'dot'} />}
          <span className="lc-tip-label"><Masked>{r.label}</Masked></span>
          <span className="lc-tip-value">{r.value && <Masked>{r.value}</Masked>}</span>
        </div>
      ))}
    </div>
  )
}

export const Swatch = ({ color, shape = 'dot' }: { color: string; shape?: 'dot' | 'line' | 'dashed' }) => (
  <i className={`lc-swatch lc-swatch-${shape}`} style={{ '--c': color } as CSSProperties} aria-hidden="true" />
)

export const Empty = ({ label, height, text = 'No data for this period', className }: {
  label: string; height: number | 'fill'; text?: string; className?: string
}) => (
  <div className={cx('lc-empty', className)} style={{ height: height === 'fill' ? '100%' : height }} role="img" aria-label={`${label}. ${text}`}>
    <span>{text}</span>
  </div>
)
