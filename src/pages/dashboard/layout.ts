import type { Settings, WidgetId } from '@/core/types'

export type WidgetPrefs = Settings['widgets']

/** Keeps the saved order, drops unknown or repeated widgets, and appends any the saved list lacks. */
export const normaliseWidgets = (saved: WidgetPrefs, defaults: WidgetPrefs): WidgetPrefs => {
  const missing = new Map(defaults.map((w) => [w.id, w]))
  const kept = saved.filter((w) => missing.delete(w.id))
  return [...kept, ...missing.values()]
}

export const moveItem = <T>(list: readonly T[], from: number, to: number): T[] => {
  const out = [...list]
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

const units = (id: WidgetId) => (id === 'net-worth' ? 2 : 1)
/** Text-heavy lists get more room when three widgets share a row, as long as the row still adds up. */
const WEIGHT: Partial<Record<WidgetId, number>> = { 'recent-transactions': 5, insights: 4, goals: 3 }

/** Fills rows in order and never leaves a gap. Returns a span out of 12 for each widget. */
export const layoutSpans = (ids: readonly WidgetId[], columns: 2 | 3): number[] => {
  const rows: WidgetId[][] = []
  let room = 0
  for (const id of ids) {
    if (units(id) > room) {
      rows.push([])
      room = columns
    }
    rows[rows.length - 1].push(id)
    room -= units(id)
  }
  // Pair a lone last widget with one from a full row above instead of stretching it across the page.
  const last = rows.at(-1)
  const above = rows.at(-2)
  if (columns === 3 && last?.length === 1 && units(last[0]) === 1 && above && above.length > 1 && units(above[above.length - 1]) === 1)
    last.unshift(above.pop()!)
  return rows.flatMap((row) => {
    if (row.length === 3) {
      const w = row.map((id) => WEIGHT[id] ?? 4)
      return w[0] + w[1] + w[2] === 12 ? w : [4, 4, 4]
    }
    const total = row.reduce((s, id) => s + units(id), 0)
    return row.map((id) => (12 * units(id)) / total)
  })
}
