import { diffDays, addDays, fmtDay, fmtMonthShort, fmtMonthYear, monthOf, monthRange, monthStart, monthsBetween } from '../core/dates'
import { money, money0, moneyK } from '../core/money'
import type { ISODate } from '../core/types'

export interface NiceScale { min: number; max: number; ticks: number[] }

const clean = (n: number) => Number(n.toPrecision(12)) || 0

/** Rounded domain and ticks covering lo..hi. Zero is always a tick when the domain contains it. */
export function niceScale(lo: number, hi: number, intervals = 4, zero?: boolean): NiceScale {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) lo = hi = 0
  if (lo > hi) [lo, hi] = [hi, lo]
  if (lo === 0 && hi === 0) return { min: 0, max: 1, ticks: [0] }
  // Starting at zero is more honest unless that would flatten the whole series.
  if (zero ?? (lo > 0 ? lo < hi / 2 : hi < 0 && hi > lo / 2)) {
    lo = Math.min(0, lo)
    hi = Math.max(0, hi)
  }
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1
    lo -= pad
    hi += pad
  }
  const raw = (hi - lo) / Math.max(1, intervals)
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = clean(([1, 2, 2.5, 5].find((m) => m * pow >= raw * (1 - 1e-9)) ?? 10) * pow)
  const a = Math.floor(clean(lo / step))
  const b = Math.ceil(clean(hi / step))
  return {
    min: clean(a * step),
    max: clean(b * step),
    ticks: Array.from({ length: b - a + 1 }, (_, i) => clean((a + i) * step)),
  }
}

/** Compact money labels that never round two ticks to the same or a wrong amount. */
export function axisMoneyLabels(ticks: number[]): string[] {
  const compactExact = ticks.every((t) => {
    const v = Math.abs(t) / 100
    if (v < 1000) return Number.isInteger(v)
    const unit = 1000 ** Math.floor(Math.log10(v) / 3 + 1e-9)
    return Number.isInteger(clean((v / unit) * 10))
  })
  if (compactExact) return ticks.map(moneyK)
  return ticks.map(ticks.every((t) => t % 100 === 0) ? money0 : money)
}

export interface TimeTick { date: ISODate; label: string }

const MONTH_STEPS = [1, 2, 3, 4, 6, 12, 24, 60, 120, 240]

/** Date ticks for sorted dates. Month-by-month data is labelled at its own points, so a month-end value never sits under the next month. */
export function timeTicks(dates: ISODate[], max: number): TimeTick[] {
  if (!dates.length) return []
  const start = dates[0]
  const end = dates[dates.length - 1]
  if (start === end) return [{ date: start, label: fmtDay(start) }]
  max = Math.max(1, Math.floor(max))

  const months = dates.map(monthOf)
  const monthly = dates.length > 2 && diffDays(start, end) > 45 && new Set(months).size === dates.length
  const span = diffDays(start, end)
  if (!monthly && span <= 75) {
    const step = [1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 28].find((s) => Math.floor(span / s) + 1 <= max) ?? span + 1
    const n = Math.floor(span / step) + 1
    const offset = Math.floor((span - (n - 1) * step) / 2)
    return Array.from({ length: n }, (_, i) => {
      const date = addDays(start, offset + i * step)
      return { date, label: fmtDay(date) }
    })
  }

  const m0 = monthOf(start)
  const m1 = monthOf(end)
  const long = monthsBetween(m0, m1) > 12
  const step = MONTH_STEPS.find((s) => Math.ceil((monthsBetween(m0, m1) + 1) / s) <= max) ?? 240
  const aligned = (m: string) => {
    const [y, mo] = m.split('-').map(Number)
    return (y * 12 + mo - 1) % step === 0
  }
  const label = (m: string) => (long && m.endsWith('-01') ? m.slice(0, 4) : fmtMonthShort(m))
  if (monthly) {
    const hits = dates.filter((d) => aligned(monthOf(d)))
    if (hits.length > 1) return hits.map((date) => ({ date, label: label(monthOf(date)) }))
    const stride = Math.ceil(dates.length / max)
    return dates
      .filter((_, i) => (dates.length - 1 - i) % stride === 0)
      .map((date) => ({ date, label: long ? fmtMonthYear(monthOf(date)) : fmtMonthShort(monthOf(date)) }))
  }
  const ticks = monthRange(m0, m1)
    .filter((m) => aligned(m) && monthStart(m) >= start)
    .map((m) => ({ date: monthStart(m), label: label(m) }))
  return ticks.length ? ticks : [{ date: end, label: fmtMonthYear(m1) }]
}

export type Pt = readonly [x: number, y: number]
const r2 = (n: number) => Math.round(n * 100) / 100

/** Cubic segments through points with increasing x. Each segment stays between its two end values. */
export function monotoneSegments(p: Pt[]): [Pt, Pt, Pt][] {
  const n = p.length
  if (n < 2) return []
  const slope = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]))
  const t = p.map((_, i) => {
    if (i === 0 || i === n - 1) return 0
    const h0 = p[i][0] - p[i - 1][0]
    const h1 = p[i + 1][0] - p[i][0]
    const [a, b] = [slope[i - 1], slope[i]]
    const mean = (a * h1 + b * h0) / (h0 + h1)
    return (Math.sign(a) + Math.sign(b)) * Math.min(Math.abs(a), Math.abs(b), Math.abs(mean) / 2)
  })
  t[0] = n === 2 ? slope[0] : (3 * slope[0] - t[1]) / 2
  t[n - 1] = n === 2 ? slope[0] : (3 * slope[n - 2] - t[n - 2]) / 2
  return slope.map((_, i) => {
    const [x0, y0] = p[i]
    const [x1, y1] = p[i + 1]
    const dx = (x1 - x0) / 3
    return [[x0 + dx, y0 + dx * t[i]], [x1 - dx, y1 - dx * t[i + 1]], [x1, y1]]
  })
}

export function linePath(p: Pt[], smooth = true): string {
  if (!p.length) return ''
  const at = (q: Pt) => `${r2(q[0])},${r2(q[1])}`
  const rest = smooth ? monotoneSegments(p).map((s) => `C${s.map(at).join(' ')}`) : p.slice(1).map((q) => `L${at(q)}`)
  return `M${at(p[0])}${rest.join('')}`
}

/** The line in pieces, so that stretches that touch an estimated point can be drawn in another style. */
export function lineRuns(p: Pt[], estimated: readonly boolean[], smooth = true): { d: string; estimated: boolean }[] {
  const out: { d: string; estimated: boolean }[] = []
  for (let i = 0; i < p.length - 1;) {
    const kind = !!estimated[i] || !!estimated[i + 1]
    let j = i + 1
    while (j < p.length - 1 && (!!estimated[j] || !!estimated[j + 1]) === kind) j++
    out.push({ d: linePath(p.slice(i, j + 1), smooth), estimated: kind })
    i = j
  }
  return out
}

/** Keeps centred labels inside lo..hi and drops any that would touch the previous one. */
export function placeLabels(items: { x: number; w: number }[], lo: number, hi: number, gap = 10): (number | null)[] {
  let edge = -Infinity
  return items.map(({ x, w }) => {
    const c = Math.max(lo + w / 2, Math.min(hi - w / 2, x))
    if (w > hi - lo || c - w / 2 < edge) return null
    edge = c + w / 2 + gap
    return c
  })
}

/** Slice angles summing to a full turn; tiny slices are widened enough to stay visible. */
export function sliceAngles(values: number[], minAngle: number): number[] {
  const total = values.reduce((a, b) => a + b, 0)
  if (!(total > 0)) return values.map(() => 0)
  const turn = Math.PI * 2
  const floor = Math.min(minAngle, turn / values.length / 2)
  const small = new Set<number>()
  // Taking room from large slices can push another below the floor, so repeat until stable.
  for (;;) {
    const free = turn - small.size * floor
    const rest = values.reduce((a, v, i) => (small.has(i) ? a : a + v), 0)
    const next = values.findIndex((v, i) => !small.has(i) && (v / rest) * free < floor)
    if (next < 0) return values.map((v, i) => (small.has(i) ? floor : (v / rest) * free))
    small.add(next)
  }
}

/** 0 for nothing, then 1 to 4 by rank, so one large bill does not wash out every other day. */
export function heatLevels(values: number[]): (v: number) => 0 | 1 | 2 | 3 | 4 {
  const s = values.filter((v) => v > 0).sort((a, b) => a - b)
  return (v) => {
    if (!(v > 0) || !s.length) return 0
    if (s[0] === s[s.length - 1]) return 2
    const below = s.filter((x) => x < v).length
    return Math.min(4, Math.floor((below / (s.length - 1)) * 4) + 1) as 1 | 2 | 3 | 4
  }
}

let ctx: CanvasRenderingContext2D | null | undefined
/** Slightly generous, so a late web font cannot cause overlaps. */
export function textWidth(text: string, size = 12, weight = 400): number {
  if (ctx === undefined) ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!ctx) return text.length * size * 0.6
  ctx.font = `${weight} ${size}px 'Geist Variable', system-ui, sans-serif`
  return ctx.measureText(text).width * 1.05
}

export function truncate(text: string, width: number, size = 12): string {
  if (textWidth(text, size) <= width) return text
  let n = text.length - 1
  while (n > 1 && textWidth(text.slice(0, n) + '…', size) > width) n--
  return text.slice(0, n).trimEnd() + '…'
}
