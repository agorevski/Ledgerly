import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { addMonthsToMonth, fmtDate, fmtMonth, monthEnd, monthOf, monthStart } from '@/core/dates'
import { useLedger } from '@/core/store'
import type { ISODate, ISOMonth } from '@/core/types'
import { Button, DatePicker, MonthGrid, PopoverTrigger } from '@/ui'
import { useToday } from './hooks'
import { setMonth, useUI, type RangeChoice, type RangePreset } from './ui-store'

/** Renders its children in the app header, after the search box. On phones they get their own row. */
export function HeaderControls({ children }: { children: ReactNode }) {
  const slot = useUI((s) => s.headerSlot)
  return slot ? createPortal(children, slot) : null
}

/** Overrides the header and tab title while the calling page is mounted. */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    useUI.setState({ title: title ?? null })
    return () => useUI.setState({ title: null })
  }, [title])
}

/** The month shared by the dashboard, budgets and other monthly pages. */
export const useMonth = (): [ISOMonth, (month: ISOMonth) => void] => [useUI((s) => s.month), setMonth]

/** Uses the shared month unless value and onChange are given. */
export function MonthSwitcher({ value, onChange, max }: {
  value?: ISOMonth
  onChange?: (month: ISOMonth) => void
  /** Defaults to the current month; null allows future months. */
  max?: ISOMonth | null
}) {
  const [shared, setShared] = useMonth()
  const today = useToday()
  const month = value ?? shared
  const set = onChange ?? setShared
  const limit = max === null ? undefined : max ?? monthOf(today)
  return (
    <div className="month-switcher" role="group" aria-label="Month">
      <button type="button" aria-label="Previous month" onClick={() => set(addMonthsToMonth(month, -1))}><ChevronLeft size={17} /></button>
      <PopoverTrigger label="Choose month" className="pop-pad" trigger={<button type="button" className="month-label" aria-label={`${fmtMonth(month)}, choose month`}>{fmtMonth(month)}</button>}>
        {(close) => <MonthGrid value={month} max={limit} onChange={(m) => { close(); set(m) }} />}
      </PopoverTrigger>
      <button type="button" aria-label="Next month" disabled={!!limit && month >= limit} onClick={() => set(addMonthsToMonth(month, 1))}><ChevronRight size={17} /></button>
    </div>
  )
}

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

/** "Last 3 months" is this month so far plus the two before it. */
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

/** Range state kept per page key while the app is open. Pass the pair to RangePicker. */
export function useRange(key: string, initial: Exclude<RangePreset, 'custom'> = 'last-3-months'): [DateRange, (choice: RangeChoice) => void] {
  const choice = useUI((s) => s.ranges[key])
  const transactions = useLedger((s) => s.transactions)
  const today = useToday()
  const range = useMemo(() => {
    let first = today
    let last = today
    for (const t of transactions) {
      if (t.date < first) first = t.date
      if (t.date > last) last = t.date
    }
    return resolveRange(choice ?? { preset: initial }, today, first, last)
  }, [choice, initial, today, transactions])
  return [range, (c) => useUI.setState((s) => ({ ranges: { ...s.ranges, [key]: c } }))]
}

export function RangePicker({ value, onChange }: { value: DateRange; onChange: (choice: RangeChoice) => void }) {
  return (
    <PopoverTrigger
      label="Date range" align="end" className="range-pop" width={248}
      trigger={<Button className="range-btn" icon={<CalendarDays size={17} strokeWidth={1.75} aria-hidden />}>{value.label}<ChevronDown size={16} aria-hidden /></Button>}
    >
      {(close) => <RangeMenu value={value} onChange={onChange} close={close} />}
    </PopoverTrigger>
  )
}

function RangeMenu({ value, onChange, close }: { value: DateRange; onChange: (choice: RangeChoice) => void; close: () => void }) {
  const [custom, setCustom] = useState(value.preset === 'custom')
  const [start, setStart] = useState(value.start)
  const [end, setEnd] = useState(value.end)
  return (
    <>
      {(Object.keys(RANGE_LABELS) as RangePreset[]).map((p) => {
        const on = p === 'custom' ? custom : !custom && p === value.preset
        return (
          <button
            key={p} type="button" className="menu-item" aria-pressed={on} data-autofocus={on ? '' : undefined}
            onClick={() => { if (p === 'custom') setCustom(true); else { close(); onChange({ preset: p }) } }}
          >
            <span className="grow">{p === 'custom' ? 'Custom…' : RANGE_LABELS[p]}</span>{on && <Check size={16} aria-hidden />}
          </button>
        )
      })}
      {custom && (
        <div className="range-custom">
          <DatePicker label="From" value={start} max={end} onChange={setStart} />
          <DatePicker label="To" value={end} min={start} onChange={setEnd} />
          <Button variant="primary" block onClick={() => { close(); onChange({ preset: 'custom', start, end }) }}>Apply</Button>
        </div>
      )}
    </>
  )
}
