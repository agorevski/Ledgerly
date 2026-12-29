import { addMonthsToMonth, fmtDate, monthEnd, monthOf, monthStart } from './dates'
import type { ISODate } from './types'

export type RangePreset =
  | 'this-month' | 'last-month' | 'last-3-months' | 'last-6-months' | 'last-12-months' | 'this-year' | 'last-year' | 'all' | 'custom'
export type RangeChoice = { preset: Exclude<RangePreset, 'custom'> } | { preset: 'custom'; start: ISODate; end: ISODate }

export const RANGE_LABELS: Record<RangePreset, string> = {
  'this-month': 'This month', 'last-month': 'Last month', 'last-3-months': 'Last 3 months', 'last-6-months': 'Last 6 months',
  'last-12-months': 'Last 12 months', 'this-year': 'This year', 'last-year': 'Last year', all: 'All time', custom: 'Custom',
}

export interface DateRange {
  preset: RangePreset
  /** Inclusive. */
  start: ISODate
  /** Inclusive. Today for running periods; 'all' also covers future-dated transactions. */
  end: ISODate
  label: string
}

/** "Last 3 months" is this month so far plus the two before it. `first` and `last` are the dates that 'all' must cover. */
export const resolveRange = (choice: RangeChoice, today: ISODate, first: ISODate = today, last: ISODate = today): DateRange => {
  const label = RANGE_LABELS[choice.preset]
  const month = monthOf(today)
  const year = Number(today.slice(0, 4))
  const since = (n: number) => ({ preset: choice.preset, label, start: monthStart(addMonthsToMonth(month, 1 - n)), end: today })
  switch (choice.preset) {
    case 'this-month': return since(1)
    case 'last-3-months': return since(3)
    case 'last-6-months': return since(6)
    case 'last-12-months': return since(12)
    case 'last-month': {
      const m = addMonthsToMonth(month, -1)
      return { preset: choice.preset, label, start: monthStart(m), end: monthEnd(m) }
    }
    case 'this-year': return { preset: choice.preset, label, start: `${year}-01-01`, end: today }
    case 'last-year': return { preset: choice.preset, label, start: `${year - 1}-01-01`, end: `${year - 1}-12-31` }
    case 'all': return { preset: choice.preset, label, start: first < today ? first : today, end: last > today ? last : today }
    case 'custom': return { preset: 'custom', label: `${fmtDate(choice.start)} – ${fmtDate(choice.end)}`, start: choice.start, end: choice.end }
  }
}
