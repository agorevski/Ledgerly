import { addDays, addMonths, diffDays, monthEnd, monthOf, monthStart, parts } from '@/core/dates'
import { merchantKey } from '@/core/text'
import { movement, scheduleOf } from '@/core/ledger'
import type { Frequency, ISODate, LedgerData, NewRecurring, Transaction } from '@/core/types'
import { median, payeeKey } from './aggregate'
import { classifyFlow, kindLookup } from './flows'
import { isLiquid } from './ledger'
import { firstScheduled, monthlyEquivalent } from './recurring'

export interface Suggestion {
  /** Stable, so ignoring it lasts. Stored in settings.dismissed. */
  key: string
  recurring: NewRecurring
  transactionIds: string[]
  count: number
  lastDate: ISODate
  /** False when the amount varies, as with utilities. */
  steady: boolean
  /** Older keys that also dismiss it. */
  aliases: string[]
}

type Keyed = Pick<Transaction, 'type' | 'payee' | 'accountId' | 'toAccountId'>
const keyWith = (name: string, t: Keyed) => `recurring-suggestion:${t.type}:${name}${t.type === 'transfer' ? `:${t.accountId}:${t.toAccountId}` : ''}`
/** Same merchant, type and, for transfers, accounts. */
export const suggestionKey = (t: Keyed) => keyWith(merchantKey(t.payee), t)
/** Keys stored by versions that compared exact names, so that what was ignored then stays ignored. */
const legacyKey = (t: Keyed) => keyWith(payeeKey(t.payee), t)

/** Ignored by the user, under its key or under a key an older version stored. */
export const isDismissed = (s: Suggestion, dismissed: ReadonlySet<string>) => dismissed.has(s.key) || s.aliases.some((k) => dismissed.has(k))

const mode = (v: number[]) => {
  const n = new Map<number, number>()
  for (const x of v) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n].reduce((a, b) => (b[1] >= a[1] ? b : a))[0]
}

const RHYTHMS: { frequency: Frequency; min: number; max: number; days: number; need: number; spread: number }[] = [
  { frequency: 'weekly', min: 6, max: 8, days: 7, need: 4, spread: 0.1 },
  { frequency: 'biweekly', min: 13, max: 15, days: 14, need: 4, spread: 0.1 },
  { frequency: 'monthly', min: 26, max: 35, days: 30, need: 3, spread: 0.25 },
  { frequency: 'quarterly', min: 85, max: 97, days: 91, need: 3, spread: 0.25 },
  { frequency: 'yearly', min: 355, max: 375, days: 365, need: 2, spread: 0.1 },
]

/** Two fixed days a month, about half a month apart. */
const twiceAMonth = (dates: ISODate[]): [number, number] | null => {
  if (dates.length < 4) return null
  const days = dates.map((d) => parts(d).d)
  const early = days.filter((_, i) => i % 2 === 0)
  const late = days.filter((_, i) => i % 2 === 1)
  const [a, b] = [mode(early), mode(late)]
  const near = (list: number[], m: number) => list.every((d) => Math.abs(d - m) <= 3)
  return a !== b && near(early, a) && near(late, b) && dates.slice(1).every((d, i) => { const n = diffDays(dates[i], d); return n >= 11 && n <= 19 }) ? [a, b] : null
}

const rhythmOf = (rows: Transaction[], today: ISODate) => {
  const dates = rows.map((t) => t.date)
  if (dates.length < 2 || new Set(dates).size !== dates.length) return null
  const gaps = dates.slice(1).map((d, i) => diffDays(dates[i], d))
  const amounts = rows.map((t) => t.amount)
  const middle = median(amounts)
  const spread = middle > 0 ? median(amounts.map((a) => Math.abs(a - middle))) / middle : 1
  const last = dates[dates.length - 1]
  const fresh = (days: number) => diffDays(last, today) <= days * 1.5 + 3
  const typical = median(gaps)
  // A fixed 14-day rhythm also looks like two loose days a month, so exact fortnights are tried first.
  const exact = gaps.every((g) => g === 14)
  const pair = exact ? null : twiceAMonth(dates)
  if (pair && spread <= 0.1 && fresh(16)) return { frequency: 'semimonthly' as const, days: 15, pair, spread }
  const r = RHYTHMS.find((x) => typical >= x.min && typical <= x.max)
  if (!r || rows.length < r.need || spread > r.spread || !fresh(r.days)) return null
  if (gaps.filter((g) => g >= r.min && g <= r.max).length / gaps.length < 0.75) return null
  return { frequency: r.frequency, days: r.days, pair: null, spread }
}

/** Latest date on or near `date` whose month really has `day`, stepping back whole periods so that a series on the 31st keeps its anchor. */
const anchorNear = (date: ISODate, day: number, every: number): ISODate => {
  const first = monthStart(monthOf(date))
  for (let k = 0; k < 12; k++) {
    const d = addMonths(first, -k * every, day)
    if (parts(d).d === day) return d
  }
  return addMonths(first, 0, day)
}

/** Payments that repeat on a regular rhythm but are not linked to a recurring item yet. */
export const detectRecurring = (data: LedgerData, today: ISODate): Suggestion[] => {
  // A renamed item still covers the merchant name on its linked transactions.
  const known = new Set([...data.recurring.map((r) => suggestionKey({ ...r, payee: r.name })), ...data.transactions.filter((t) => t.recurringId).map(suggestionKey)])
  const closed = new Set(data.accounts.filter((a) => a.archived).map((a) => a.id))
  // Loan interest and dividends book themselves against the loan or investment; they are not bills or pay to plan for.
  const everyday = new Set(data.accounts.filter((a) => isLiquid(a.kind) || a.kind === 'credit').map((a) => a.id))
  const from = addDays(today, -800)
  const recentAfter = addDays(today, -400)
  const groups = new Map<string, Transaction[]>()
  for (const t of data.transactions) {
    if (t.recurringId || t.date > today || t.date < from || t.amount <= 0 || !t.payee.trim()) continue
    if (closed.has(t.accountId) || (t.toAccountId && closed.has(t.toAccountId))) continue
    if (t.type !== 'transfer' && !everyday.has(t.accountId)) continue
    const k = suggestionKey(t)
    if (known.has(k)) continue
    const g = groups.get(k)
    if (g) g.push(t)
    else groups.set(k, [t])
  }
  const names = new Map(data.categories.map((c) => [c.id, c.name]))
  const kindOf = kindLookup(data.accounts)
  const out: Suggestion[] = []
  for (const [key, all] of groups) {
    all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt))
    const recent = all.filter((t) => t.date > recentAfter)
    // A shop can have both a membership and ordinary purchases, so repeated exact amounts are also tried alone.
    const amounts = [...new Set(all.map((t) => t.amount))].map((a) => all.filter((t) => t.amount === a)).filter((g) => g.length >= 3)
    const candidates = [recent, all, ...amounts.sort((a, b) => b.length - a.length)]
    for (const rows of candidates) {
      const r = rhythmOf(rows, today)
      // Transfers of a different size each time are top-ups, not a plan.
      if (!r || (rows[0].type === 'transfer' && classifyFlow(kindOf, rows[0]) !== 'debtPayment' && r.spread > 0.1)) continue
      const last = rows[rows.length - 1]
      const { type, accountId, toAccountId, categoryId } = last
      const months = r.frequency === 'monthly' || r.frequency === 'quarterly' || r.frequency === 'yearly'
      const monthEnds = rows.every((t) => t.date === monthEnd(monthOf(t.date)))
      const day = r.pair ? r.pair[0] : monthEnds ? 31 : mode(rows.map((t) => parts(t.date).d))
      const startDate = months || r.pair ? anchorNear(last.date, day, r.frequency === 'quarterly' ? 3 : r.frequency === 'yearly' ? 12 : 1) : last.date
      const base: NewRecurring = {
        name: last.payee.trim(), ...movement(type, toAccountId), amount: last.amount, accountId, ...(type !== 'transfer' && categoryId ? { categoryId } : {}),
        ...scheduleOf(r.frequency, r.pair?.[1]), startDate, nextDate: startDate, autopay: false,
        isSubscription: type === 'expense' && r.spread < 0.05 && /subscription|streaming/i.test(names.get(categoryId ?? '') ?? ''), paused: false,
      }
      // Half a period on, so that a payment a few days early or late does not count as the next one.
      const nextDate = firstScheduled({ ...base, id: '' }, addDays(last.date, Math.floor(r.days / 2)))
      const aliases = [...new Set(all.map(legacyKey))].filter((k) => k !== key)
      out.push({ key, recurring: { ...base, nextDate }, transactionIds: rows.map((t) => t.id), count: rows.length, lastDate: last.date, steady: r.spread < 0.02, aliases })
      break
    }
  }
  return out.sort((a, b) => monthlyEquivalent(b.recurring) - monthlyEquivalent(a.recurring))
}
