import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Bell, Check, ChevronLeft, ChevronRight, Plus, Receipt, Repeat } from 'lucide-react'
import { addDays, addMonths, fmtDate, fmtDay, fmtMonth, fmtRelative, monthEnd, monthOf, monthStart, parts, toDate, weekday } from '@/core/dates'
import { snapshot, useLedger } from '@/core/store'
import type { ISODate, LedgerData, Recurring, Reminder } from '@/core/types'
import { openTransaction, setQuery, useMedia, useRoute, useToday } from '@/app'
import { summary } from '@/engine'
import { Button, CategoryIcon, EmptyState, IconButton, Masked, Menu, MerchantAvatar, Money, Segmented, useMoneyText } from '@/ui'
import { completeOccurrence, setReminderDone } from '../recurring/actions'
import { PayDialog } from '../recurring/PayDialog'
import { RecurringDialog, type RecurringDialogProps } from '../recurring/RecurringDialog'
import { calendarEvents, checkingBalance, groupByDate, isDate, monthGrid, periodTotals, weekOf, type CalendarEvent } from './logic'
import { ReminderDialog } from './ReminderDialog'
import './calendar.css'

type View = 'month' | 'week' | 'agenda'
const VIEWS: { value: View; label: string }[] = [{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }, { value: 'agenda', label: 'Agenda' }]
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const LEGEND = [['income', 'Income'], ['bill', 'Bills'], ['saving', 'Saving and investing'], ['overdue', 'Overdue'], ['reminder', 'Reminder']] as const
const MAX_CHIPS = 2
const longDay = (d: ISODate) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(toDate(d))

type Editing =
  | { kind: 'pay'; item: Recurring; due: ISODate }
  | { kind: 'recurring'; props: Omit<RecurringDialogProps, 'onClose'> }
  | { kind: 'reminder'; item?: Reminder; date: ISODate }

export default function CalendarPage() {
  const recurring = useLedger((s) => s.recurring)
  const transactions = useLedger((s) => s.transactions)
  const reminders = useLedger((s) => s.reminders)
  const accounts = useLedger((s) => s.accounts)
  const weekStart = useLedger((s) => s.settings.weekStart)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const data = useMemo(() => snapshot(), [recurring, transactions, reminders, accounts])
  const today = useToday()
  const { query } = useRoute()
  const { money0 } = useMoneyText()
  const stacked = useMedia('(max-width: 1100px)')
  const panel = useRef<HTMLElement>(null)
  const [editing, setEditing] = useState<Editing | null>(null)

  const view = VIEWS.find((v) => v.value === query.get('view'))?.value ?? 'month'
  const asked = query.get('day')
  const day = isDate(asked) ? asked : today
  const month = monthOf(day)
  const days = useMemo(
    () => (view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(weekOf(day, weekStart), i)) : view === 'month' ? monthGrid(month, weekStart) : [monthStart(month), monthEnd(month)]),
    [view, day, month, weekStart],
  )
  const [from, to] = [days[0], days[days.length - 1]]
  const events = useMemo(() => calendarEvents(data, from, to, today), [data, from, to, today])
  const byDay = useMemo(() => groupByDate(events), [events])
  const totals = useMemo(() => periodTotals(data, view === 'month' ? events.filter((e) => monthOf(e.date) === month) : events), [data, events, view, month])

  const go = (d: ISODate) => setQuery({ day: d === today ? null : d })
  const step = (n: 1 | -1) => go(view === 'week' ? addDays(day, n * 7) : addMonths(day, n))
  const select = (d: ISODate, reveal = false) => {
    go(d)
    // Below the grid the panel can be out of sight, so choosing a day by pointer brings it into view.
    if (reveal && stacked) requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
  }
  const open = (e: CalendarEvent) => {
    if (e.tx) openTransaction({ id: e.tx.id })
    else if (e.recurring) setEditing({ kind: 'pay', item: e.recurring, due: e.date })
    else if (e.reminder) setEditing({ kind: 'reminder', item: e.reminder, date: e.date })
  }
  const addMenu = (date: ISODate, trigger: React.ReactElement, align: 'start' | 'end' = 'end') => (
    <Menu
      label={`Add on ${fmtDate(date)}`} trigger={trigger} align={align}
      items={[
        { label: 'Transaction', icon: <Receipt size={16} />, onSelect: () => openTransaction({ defaults: { date } }) },
        { label: 'Recurring payment', icon: <Repeat size={16} />, onSelect: () => setEditing({ kind: 'recurring', props: { defaults: { nextDate: date } } }) },
        { label: 'Reminder', icon: <Bell size={16} />, onSelect: () => setEditing({ kind: 'reminder', date }) },
      ]}
    />
  )
  const title = view === 'week' ? `${fmtDay(from)} to ${monthOf(from) === monthOf(to) ? parts(to).d : fmtDay(to)}, ${to.slice(0, 4)}` : fmtMonth(month)
  const unit = view === 'week' ? 'week' : 'month'
  return (
    <div className="page cal-page">
      <section className="card cal-main" aria-label="Calendar">
        <header className="cal-head">
          <h2 aria-live="polite">{title}</h2>
          <div className="cal-nav">
            <IconButton label={`Previous ${unit}`} icon={<ChevronLeft size={19} />} onClick={() => step(-1)} />
            <Button onClick={() => go(today)}>Today</Button>
            <IconButton label={`Next ${unit}`} icon={<ChevronRight size={19} />} onClick={() => step(1)} />
          </div>
          <span className="grow" />
          <Segmented label="View" value={view} onChange={(v) => setQuery({ view: v === 'month' ? null : v })} options={VIEWS} />
          {addMenu(day, <Button icon={<Plus size={17} />}>Add</Button>)}
        </header>
        {view === 'month' && <MonthView days={days} month={month} day={day} today={today} byDay={byDay} onSelect={select} />}
        {view === 'week' && <WeekView days={days} day={day} today={today} byDay={byDay} onSelect={select} onOpen={open} />}
        {view === 'agenda' && <Agenda byDay={byDay} today={today} day={day} onSelect={select} onOpen={open} month={month} />}
        <footer className="cal-foot">
          <ul>{LEGEND.map(([tone, label]) => <li key={tone} className={`cal-${tone}`}>{label}</li>)}</ul>
          <span title="Scheduled income and bills, including card and loan payments. Saving is not counted.">
            <Masked>{view === 'week' ? 'This view' : fmtMonth(month).split(' ')[0]}: {money0(totals.in)} in, {money0(totals.out)} out</Masked>
          </span>
        </footer>
      </section>
      <DayPanel ref={panel} data={data} day={day} today={today} onOpen={open} add={addMenu(day, <Button block icon={<Plus size={17} />}>Add to this day</Button>, 'start')} />

      {editing?.kind === 'pay' && (
        <PayDialog item={editing.item} due={editing.due} canSkip={editing.due === editing.item.nextDate} onEdit={() => setEditing({ kind: 'recurring', props: { item: editing.item } })} onClose={() => setEditing(null)} />
      )}
      {editing?.kind === 'recurring' && <RecurringDialog {...editing.props} onClose={() => setEditing(null)} />}
      {editing?.kind === 'reminder' && <ReminderDialog item={editing.item} date={editing.date} onClose={() => setEditing(null)} />}
    </div>
  )
}

interface ViewProps { day: ISODate; today: ISODate; byDay: Map<ISODate, CalendarEvent[]>; onSelect: (d: ISODate, reveal?: boolean) => void }

function Chip({ e }: { e: CalendarEvent }) {
  return (
    <span className={`cal-chip cal-${e.tone} is-${e.state}`}>
      {e.state === 'done' ? <Check size={14} aria-hidden /> : <i aria-hidden />}
      <span className="cal-chip-text"><span className="cal-chip-name">{e.title}</span>{e.amount !== undefined && <Money value={e.amount} sign="always" />}</span>
    </span>
  )
}

function MonthView({ days, month, day, today, byDay, onSelect }: ViewProps & { days: ISODate[]; month: string }) {
  const { moneySigned } = useMoneyText()
  const grid = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent) => {
    const col = days.indexOf(day) % 7
    const to = {
      ArrowLeft: () => addDays(day, -1), ArrowRight: () => addDays(day, 1), ArrowUp: () => addDays(day, -7), ArrowDown: () => addDays(day, 7),
      Home: () => addDays(day, -col), End: () => addDays(day, 6 - col), PageUp: () => addMonths(day, -1), PageDown: () => addMonths(day, 1),
    }[e.key]
    if (!to || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    onSelect(to())
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus())
  }
  const describe = (d: ISODate) => (byDay.get(d) ?? []).map((e) => `${e.title}${e.amount === undefined ? '' : ` ${moneySigned(e.amount)}`}, ${e.state === 'done' ? 'completed' : e.state}`).join('; ') || 'Nothing scheduled'
  return (
    <div className="cal-grid" role="grid" aria-label={fmtMonth(month)} ref={grid} onKeyDown={onKeyDown}>
      <div role="row" className="cal-dow">{days.slice(0, 7).map((d) => <span key={d} role="columnheader" aria-label={DAYS[weekday(d)]}>{DAYS[weekday(d)].slice(0, 3)}</span>)}</div>
      {Array.from({ length: days.length / 7 }, (_, w) => (
        <div role="row" className="cal-week" key={days[w * 7]}>
          {days.slice(w * 7, w * 7 + 7).map((d) => {
            const list = byDay.get(d) ?? []
            const more = list.length - MAX_CHIPS
            return (
              <button
                key={d} type="button" role="gridcell" tabIndex={d === day ? 0 : -1} aria-selected={d === day} aria-current={d === today ? 'date' : undefined}
                aria-label={`${longDay(d)}. ${describe(d)}`} className={`cal-cell ${monthOf(d) === month ? '' : 'is-outside'} ${d === today ? 'is-today' : ''}`} onClick={() => onSelect(d, true)}
              >
                <span className="cal-num">{parts(d).d}</span>
                {list.slice(0, MAX_CHIPS).map((e) => <Chip key={e.key} e={e} />)}
                {more > 0 && <span className="cal-more">{more} more</span>}
                <span className="cal-dots" aria-hidden>{list.slice(0, 3).map((e) => <i key={e.key} className={`cal-${e.tone} is-${e.state}`} />)}{list.length > 3 && <b>+{list.length - 3}</b>}</span>
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function WeekView({ days, day, today, byDay, onSelect, onOpen }: ViewProps & { days: ISODate[]; onOpen: (e: CalendarEvent) => void }) {
  return (
    <div className="cal-seven">
      {days.map((d) => {
        const list = byDay.get(d) ?? []
        return (
          <section key={d} className={`cal-col ${d === today ? 'is-today' : ''}`} aria-label={longDay(d)}>
            <button type="button" className="cal-col-head" aria-pressed={d === day} onClick={() => onSelect(d, true)}><span>{DAYS[weekday(d)].slice(0, 3)}</span><span className="cal-num">{parts(d).d}</span></button>
            {list.map((e) => <button key={e.key} type="button" className="cal-chip-btn" onClick={() => { onSelect(d); onOpen(e) }}><Chip e={e} /></button>)}
            {!list.length && <span className="hint cal-none">Nothing due</span>}
          </section>
        )
      })}
    </div>
  )
}

function Agenda({ byDay, today, day, month, onSelect, onOpen }: ViewProps & { month: string; onOpen: (e: CalendarEvent) => void }) {
  if (!byDay.size) return <div className="cal-agenda"><EmptyState title={`Nothing scheduled in ${fmtMonth(month)}`}>Add a recurring payment or a reminder and it will show up here.</EmptyState></div>
  return (
    <div className="cal-agenda">
      {[...byDay].map(([d, list]) => (
        <section key={d} className={d === day ? 'is-selected' : ''}>
          <button type="button" className="cal-agenda-date" aria-label={longDay(d)} aria-pressed={d === day} onClick={() => onSelect(d, true)}>
            <span className={`cal-num ${d === today ? 'is-today' : ''}`}>{parts(d).d}</span><span>{DAYS[weekday(d)].slice(0, 3)}<span className="hint">{d === today ? 'Today' : fmtDay(d)}</span></span>
          </button>
          <ul className="list-lined">{list.map((e) => <EventRow key={e.key} e={e} today={today} onOpen={onOpen} />)}</ul>
        </section>
      ))}
    </div>
  )
}

/** One item with its state and, while outstanding, a one-click completion. */
function EventRow({ e, today, onOpen, when }: { e: CalendarEvent; today: ISODate; onOpen: (e: CalendarEvent) => void; when?: boolean }) {
  const income = e.recurring?.type === 'income'
  const auto = e.recurring?.autopay ? ', autopay' : ''
  const note = e.state === 'done' ? 'Completed' : e.state === 'overdue' ? `Overdue since ${fmtDay(e.date)}` : e.tx ? 'Planned' : when ? fmtRelative(e.date, today) + auto : e.reminder ? 'Reminder' : (income ? 'Expected' : 'Due') + auto
  return (
    <li className={`cal-row is-${e.state}`}>
      <button type="button" className="cal-row-open" onClick={() => onOpen(e)}>
        {e.reminder ? <span className="tile tile-md cal-bell" aria-hidden><Bell size={17} /></span> : <MerchantAvatar name={e.title} />}
        <span className="grow"><span className="strong">{e.title}</span><span className={`hint ${e.state === 'overdue' ? 'is-late' : ''}`}>{note}</span></span>
        {e.amount !== undefined && <Money value={e.amount} sign="always" tone="income" />}
      </button>
      {!e.tx && (e.state !== 'done' || e.reminder) && (
        <IconButton
          label={e.reminder ? (e.reminder.done ? `Reopen ${e.title}` : `Complete ${e.title}`) : `Mark ${e.title} ${income ? 'received' : 'paid'}`} icon={<Check size={17} />} variant="outline" size="sm"
          className={`cal-check ${e.state === 'done' ? 'is-on' : ''}`} aria-pressed={e.reminder ? e.reminder.done : undefined}
          onClick={() => { if (e.reminder) setReminderDone(e.reminder.id, !e.reminder.done); else completeOccurrence(e.recurring!.id, e.date) }}
        />
      )}
    </li>
  )
}

const COMING = 6
function DayPanel({ ref, data, day, today, add, onOpen }: { ref: React.Ref<HTMLElement>; data: LedgerData; day: ISODate; today: ISODate; add: ReactNode; onOpen: (e: CalendarEvent) => void }) {
  const [all, setAll] = useState(false)
  const own = useMemo(() => calendarEvents(data, day, day, today), [data, day, today])
  const balance = useMemo(() => checkingBalance(data, day, today), [data, day, today])
  const others = useMemo(() => data.transactions.filter((t) => t.date === day && !t.recurringId && t.date <= today).sort((a, b) => b.amount - a.amount), [data, day, today])
  const spent = useMemo(() => summary({ ...data, transactions: others }).expenses, [data, others])
  const late = useMemo(() => calendarEvents(data, '0001-01-01', addDays(today, -1), today).filter((e) => e.state === 'overdue'), [data, today])
  const ahead = useMemo(() => calendarEvents(data, today, addDays(today, 31), today).filter((e) => e.state === 'expected' && !e.tx), [data, today])
  const categories = new Map(data.categories.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const income = ahead.filter((e) => e.recurring?.type === 'income' && e.date !== day && !seen.has(e.recurring.id) && seen.add(e.recurring.id))
  const coming = ahead.filter((e) => e.recurring?.type !== 'income' && e.date !== day && e.date <= addDays(today, 14))
  const section = (title: string, list: CalendarEvent[], tone = '') => list.length > 0 && (
    <section className="cal-section"><h3 className={tone}>{title}</h3><ul>{list.map((e) => <EventRow key={e.key} e={e} today={today} onOpen={onOpen} when />)}</ul></section>
  )
  return (
    <aside className="card cal-panel" ref={ref} aria-label={`Details for ${fmtDate(day)}`}>
      <section>
        <div className="text-3">{day === today ? 'Today' : `${DAYS[weekday(day)]}, ${fmtRelative(day, today).toLowerCase()}`}</div>
        <h2 className="cal-panel-date">{fmtDate(day)}</h2>
        {balance && (
          <div className="cal-balance">
            <span className="text-3">{balance.projected ? 'Projected checking balance' : 'Checking balance'}{balance.accounts > 1 ? `, ${balance.accounts} accounts` : ''}</span>
            <div className="figure figure-lg"><Money value={balance.value} tone={balance.value < 0 ? 'negative' : undefined} /></div>
            {balance.projected && <span className="hint">From scheduled items only. Everyday spending is not included.</span>}
          </div>
        )}
        <ul>{own.map((e) => <EventRow key={e.key} e={e} today={today} onOpen={onOpen} />)}</ul>
        {!own.length && !others.length && <p className="hint cal-quiet">{day > today ? 'Nothing is scheduled for this day.' : 'Nothing happened on this day.'}</p>}
        {others.length > 0 && (
          <details className="cal-others" open={!own.length}>
            <summary>{others.length} other {others.length === 1 ? 'transaction' : 'transactions'}{spent !== 0 && <>, <Money value={spent} /> spent</>}</summary>
            <ul>
              {others.map((t) => (
                <li key={t.id}><button type="button" className="cal-row-open" onClick={() => onOpen({ key: t.id, date: t.date, title: t.payee, tone: 'bill', state: 'done', tx: t })}>
                  <CategoryIcon size="sm" category={t.type === 'transfer' ? { icon: 'arrow-left-right', color: '#7d858c' } : categories.get(t.categoryId ?? t.splits?.[0]?.categoryId ?? '')} />
                  <span className="grow truncate">{t.payee || 'No merchant'}</span><Money value={t.type === 'expense' ? -t.amount : t.amount} tone={t.type === 'income' ? 'positive' : undefined} />
                </button></li>
              ))}
            </ul>
          </details>
        )}
        <div className="cal-add">{add}</div>
      </section>
      {section('Overdue', late.filter((e) => e.date !== day), 'text-negative')}
      {(income.length > 0 || coming.length > 0) ? (
        <div className="cal-ahead">
          {section('Expected income', income)}
          {section('Coming up', all ? coming : coming.slice(0, COMING))}
          {coming.length > COMING && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${coming.length - COMING} more`}</Button>}
        </div>
      ) : <section className="cal-section"><h3>Coming up</h3><p className="hint">Nothing is due in the next two weeks.</p></section>}
    </aside>
  )
}
