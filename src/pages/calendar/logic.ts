import { addDays, addMonths, diffDays, monthEnd, monthStart, weekday } from '@/core/dates'
import type { Account, Cents, ISODate, ISOMonth, LedgerData, Recurring, Reminder, Transaction } from '@/core/types'
import { balances, isDebt, isLiquid, occurrences, txEffect } from '@/engine'

/** Colour group in the legend. */
export type Tone = 'income' | 'bill' | 'saving' | 'overdue' | 'reminder'
export interface CalendarEvent {
  key: string
  date: ISODate
  title: string
  tone: Tone
  state: 'done' | 'expected' | 'overdue'
  /** Signed from the point of view of everyday money; absent for reminders. */
  amount?: Cents
  /** Exactly one of these is set. */
  tx?: Transaction
  recurring?: Recurring
  reminder?: Reminder
}

type Flow = Pick<Transaction, 'type' | 'amount' | 'accountId' | 'toAccountId'>
const kindOf = (accounts: Map<string, Account>, id?: string) => (id ? accounts.get(id)?.kind : undefined)

/** Card and loan payments count as bills. Other transfers are saving and investing. */
export const describeFlow = (accounts: Map<string, Account>, f: Flow): { tone: 'income' | 'bill' | 'saving'; amount: Cents } => {
  if (f.type === 'income') return { tone: 'income', amount: f.amount }
  if (f.type === 'expense') return { tone: 'bill', amount: -f.amount }
  const from = kindOf(accounts, f.accountId)
  const to = kindOf(accounts, f.toAccountId)
  if (isDebt(to)) return { tone: 'bill', amount: -f.amount }
  const everyday = (k: typeof from) => k === 'checking' || k === 'cash'
  // Money coming back from savings or investments adds to what can be spent.
  const returns = (everyday(to) && !everyday(from)) || (isLiquid(to) && !isLiquid(from))
  return { tone: 'saving', amount: returns ? f.amount : -f.amount }
}

const order = { overdue: 0, expected: 1, done: 1 }
const toneOrder = { overdue: 0, income: 1, bill: 2, saving: 3, reminder: 4 }
const byDate = (a: CalendarEvent, b: CalendarEvent) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : order[a.state] - order[b.state] || toneOrder[a.tone] - toneOrder[b.tone] || Math.abs(b.amount ?? 0) - Math.abs(a.amount ?? 0) || (a.key < b.key ? -1 : 1)

/**
 * Everything scheduled in a range: recurring items (recorded or still due), transactions entered for a later date, and reminders.
 * Ordinary past purchases are left out, since the register and the day panel show those.
 */
export const calendarEvents = (data: LedgerData, from: ISODate, to: ISODate, today: ISODate): CalendarEvent[] => {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]))
  const out: CalendarEvent[] = []
  for (const t of data.transactions) {
    if (t.date < from || t.date > to || (!t.recurringId && t.date <= today)) continue
    out.push({ key: `t:${t.id}`, date: t.date, title: t.payee || 'No merchant', state: t.date > today ? 'expected' : 'done', ...describeFlow(accounts, t), tx: t })
  }
  for (const { recurring: r, date } of occurrences(data, from, to)) {
    const flow = describeFlow(accounts, r)
    const late = date < today
    out.push({ key: `r:${r.id}:${date}`, date, title: r.name, state: late ? 'overdue' : 'expected', amount: flow.amount, tone: late ? 'overdue' : flow.tone, recurring: r })
  }
  for (const r of data.reminders) {
    if (r.date < from || r.date > to) continue
    const late = !r.done && r.date < today
    out.push({ key: `m:${r.id}`, date: r.date, title: r.title, state: r.done ? 'done' : late ? 'overdue' : 'expected', tone: late ? 'overdue' : 'reminder', reminder: r })
  }
  return out.sort(byDate)
}

export const groupByDate = (events: CalendarEvent[]) => {
  const map = new Map<ISODate, CalendarEvent[]>()
  for (const e of events) {
    const list = map.get(e.date)
    if (list) list.push(e)
    else map.set(e.date, [e])
  }
  return map
}

/** Income and bills shown in a period, done and expected. Saving is not money out, as in the rest of the app. */
export const periodTotals = (data: LedgerData, events: CalendarEvent[]): { in: Cents; out: Cents } => {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]))
  let into = 0
  let out = 0
  for (const e of events) {
    const f = e.tx ?? e.recurring
    if (!f) continue
    const { tone, amount } = describeFlow(accounts, f)
    if (tone === 'income') into += amount
    else if (tone === 'bill') out -= amount
  }
  return { in: into, out }
}

/** Weeks covering a month, starting on the chosen weekday. */
export const monthGrid = (month: ISOMonth, weekStart: 0 | 1): ISODate[] => {
  const start = weekOf(monthStart(month), weekStart)
  const weeks = Math.ceil((diffDays(start, monthEnd(month)) + 1) / 7)
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i))
}
/** First day of the week containing a date. */
export const weekOf = (d: ISODate, weekStart: 0 | 1): ISODate => addDays(d, -((weekday(d) - weekStart + 7) % 7))

export interface DayBalance { value: Cents; projected: boolean; accounts: number }
/**
 * Checking balance at the end of a day. For later days: today's balance, transactions already entered,
 * and scheduled items not yet recorded, overdue ones included. Everyday spending is not guessed.
 */
export const checkingBalance = (data: LedgerData, date: ISODate, today: ISODate): DayBalance | null => {
  const ids = data.accounts.filter((a) => a.kind === 'checking' && !a.archived).map((a) => a.id)
  if (!ids.length) return null
  const at = balances(data, date)
  let value = ids.reduce((s, id) => s + at[id], 0)
  if (date > today) for (const { recurring } of occurrences(data, '0001-01-01', date)) for (const id of ids) value += txEffect(recurring, id)
  return { value, projected: date > today, accounts: ids.length }
}

export const isDate = (s: string | null): s is ISODate => !!s && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(s) && addMonths(s, 0) === s && !s.endsWith('-00')
