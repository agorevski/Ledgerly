import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  addDays, addMonths, addMonthsToMonth, daysInMonth, fmtDate, fmtMonth, fmtMonthShort, monthOf, monthsBetween, monthStart, parts, toDate, todayISO, weekday,
} from '@/core/dates'
import { useLedger } from '@/core/store'
import type { ISODate, ISOMonth } from '@/core/types'
import { Button, Field, type FieldProps } from './controls'
import { Popover } from './layers'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const long = (d: ISODate) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(toDate(d))
const chunk = <T,>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))
const clamp = <T extends string>(v: T, min?: T, max?: T): T => (min && v < min ? min : max && v > max ? max : v)

/** Moves DOM focus to the active cell, but only after keyboard use. */
function useGridFocus(key: string, onMount = false) {
  const ref = useRef<HTMLDivElement>(null)
  const pending = useRef(onMount)
  useEffect(() => {
    if (!pending.current) return
    pending.current = false
    ref.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })
  }, [key])
  return { ref, request: () => { pending.current = true } }
}

export function Calendar({ value, onChange, min, max }: {
  value?: ISODate | null
  onChange: (date: ISODate) => void
  min?: ISODate
  max?: ISODate
}) {
  const weekStart = useLedger((s) => s.settings.weekStart)
  const today = todayISO()
  const [cursor, setCursor] = useState(() => clamp(value || today, min, max))
  const [picking, setPicking] = useState(false)
  const month = monthOf(cursor)
  const grid = useGridFocus(cursor + picking)
  const blocked = (d: ISODate) => (!!min && d < min) || (!!max && d > max)
  const move = (d: ISODate) => { grid.request(); setCursor(clamp(d, min, max)) }

  if (picking) return <MonthGrid autoFocus value={month} min={min && monthOf(min)} max={max && monthOf(max)} onChange={(m) => { move(addMonths(cursor, monthsBetween(month, m))); setPicking(false) }} />

  const lead = (weekday(monthStart(month)) - weekStart + 7) % 7
  const total = Math.ceil((lead + daysInMonth(month)) / 7) * 7
  const cells = Array.from({ length: total }, (_, i) => addDays(monthStart(month), i - lead))
  const onKeyDown = (e: KeyboardEvent) => {
    const col = (weekday(cursor) - weekStart + 7) % 7
    const to = {
      ArrowLeft: () => addDays(cursor, -1), ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7), ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -col), End: () => addDays(cursor, 6 - col),
      PageUp: () => addMonths(cursor, e.shiftKey ? -12 : -1), PageDown: () => addMonths(cursor, e.shiftKey ? 12 : 1),
    }[e.key]
    if (!to) return
    e.preventDefault()
    move(to())
  }
  return (
    <div className="calendar">
      <div className="calendar-head">
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Previous month" disabled={!!min && monthOf(min) >= month} onClick={() => setCursor(clamp(addMonths(cursor, -1), min, max))}><ChevronLeft size={18} /></button>
        <button type="button" className="calendar-title" aria-label={`${fmtMonth(month)}, choose month`} onClick={() => setPicking(true)}><span aria-live="polite">{fmtMonth(month)}</span></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Next month" disabled={!!max && monthOf(max) <= month} onClick={() => setCursor(clamp(addMonths(cursor, 1), min, max))}><ChevronRight size={18} /></button>
      </div>
      <div role="grid" aria-label={fmtMonth(month)} ref={grid.ref} onKeyDown={onKeyDown}>
        <div role="row" className="calendar-row calendar-dow">
          {DAYS.map((_, i) => { const d = DAYS[(i + weekStart) % 7]; return <span key={d} role="columnheader" aria-label={d}>{d.slice(0, 2)}</span> })}
        </div>
        {chunk(cells, 7).map((week) => (
          <div role="row" className="calendar-row" key={week[0]}>
            {week.map((d) => (
              <button
                key={d} type="button" role="gridcell" aria-label={long(d)} aria-selected={d === value} aria-current={d === today ? 'date' : undefined}
                tabIndex={d === cursor ? 0 : -1} data-autofocus={d === cursor ? '' : undefined} disabled={blocked(d)} className={monthOf(d) === month ? '' : 'is-outside'} onClick={() => onChange(d)}
              >{parts(d).d}</button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function MonthGrid({ value, onChange, min, max, autoFocus }: { autoFocus?: boolean; value: ISOMonth; onChange: (month: ISOMonth) => void; min?: ISOMonth; max?: ISOMonth }) {
  const [cursor, setCursor] = useState(() => clamp(value, min, max))
  const year = cursor.slice(0, 4)
  const grid = useGridFocus(cursor, autoFocus)
  const now = monthOf(todayISO())
  const move = (n: number) => setCursor(clamp(addMonthsToMonth(cursor, n), min, max))
  const onKeyDown = (e: KeyboardEvent) => {
    const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 }[e.key]
    if (!n) return
    e.preventDefault()
    grid.request()
    move(n)
  }
  return (
    <div className="calendar">
      <div className="calendar-head">
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Previous year" disabled={!!min && min.slice(0, 4) >= year} onClick={() => move(-12)}><ChevronLeft size={18} /></button>
        <span className="calendar-title" aria-live="polite">{year}</span>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Next year" disabled={!!max && max.slice(0, 4) <= year} onClick={() => move(12)}><ChevronRight size={18} /></button>
      </div>
      <div role="grid" aria-label={`Months of ${year}`} ref={grid.ref} onKeyDown={onKeyDown}>
        {chunk(Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`), 3).map((row) => (
          <div role="row" className="calendar-months" key={row[0]}>
            {row.map((m) => (
              <button
                key={m} type="button" role="gridcell" aria-label={fmtMonth(m)} aria-selected={m === value} aria-current={m === now ? 'date' : undefined}
                tabIndex={m === cursor ? 0 : -1} data-autofocus={m === cursor ? '' : undefined} disabled={(!!min && m < min) || (!!max && m > max)} onClick={() => onChange(m)}
              >{fmtMonthShort(m)}</button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function DatePicker({ value, onChange, onClear, min, max, placeholder = 'Pick a date', disabled, footer, ...field }: FieldProps & {
  value: ISODate | null | undefined
  onChange: (date: ISODate) => void
  /** Adds a Clear button for optional dates. */
  onClear?: () => void
  min?: ISODate
  max?: ISODate
  placeholder?: string
  disabled?: boolean
  footer?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const name = typeof field.label === 'string' ? field.label : 'Date'
  const today = todayISO()
  const pick = (d: ISODate) => { setOpen(false); onChange(d) }
  return (
    <Field {...field}>
      {(a) => (
        <>
          <button
            {...a} ref={anchor} type="button" className="input select" disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
            aria-label={`${name}: ${value ? fmtDate(value) : placeholder}`} onClick={() => setOpen((o) => !o)}
            onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }}
          >
            <span className="input-affix"><CalendarDays size={17} strokeWidth={1.75} aria-hidden /></span>
            <span className={`grow truncate ${value ? '' : 'text-muted'}`}>{value ? fmtDate(value) : placeholder}</span>
          </button>
          <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label={`Choose ${name.toLowerCase()}`} className="pop-pad">
            <Calendar value={value} onChange={pick} min={min} max={max} />
            <div className="calendar-foot">
              <Button size="sm" variant="ghost" disabled={(!!min && today < min) || (!!max && today > max)} onClick={() => pick(today)}>Today</Button>
              {onClear && value && <Button size="sm" variant="ghost" onClick={() => { setOpen(false); onClear() }}>Clear</Button>}
              {footer}
            </div>
          </Popover>
        </>
      )}
    </Field>
  )
}
