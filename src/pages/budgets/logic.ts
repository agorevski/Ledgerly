import { fmtDay, monthEnd, monthOf } from '@/core/dates'
import type { Cents, ISODate, ISOMonth } from '@/core/types'
import { monthName, plural } from '@/core/text'
import type { BudgetStatus, BudgetTotal } from '@/engine'

type Fmt = (c: Cents) => string

/** The sentence under the gauge. Finished months are described, not advised on. */
export const gaugeText = (t: Pick<BudgetTotal, 'month' | 'limit' | 'left' | 'daysLeft' | 'safeDaily'>, today: ISODate, money: Fmt): { before: string; amount?: string; after: string } => {
  const past = t.month < monthOf(today)
  const name = monthName(t.month, today)
  if (past) {
    if (t.left < 0) return { before: `You finished ${name} `, amount: money(-t.left), after: ' over budget.' }
    return t.left ? { before: `You finished ${name} with `, amount: money(t.left), after: ' to spare.' } : { before: `You spent exactly what you planned in ${name}.`, after: '' }
  }
  if (t.left < 0) return { before: `You are over budget with ${plural(t.daysLeft, 'day')} left, counting today.`, after: '' }
  if (t.safeDaily <= 0) return { before: `The budget is used up, with ${plural(t.daysLeft, 'day')} left counting today.`, after: '' }
  return { before: 'You can spend ', amount: money(t.safeDaily), after: t.daysLeft === 1 ? ' today.' : ` a day for the next ${plural(t.daysLeft, 'day')}.` }
}

export interface CardWords { badge: string; tone: 'negative' | 'warning' | 'positive'; note: string }
/** Badge and footnote of a category card. A yearly budget is only finished once its whole year is. */
export const cardWords = (b: BudgetStatus, month: ISOMonth, today: ISODate, money: Fmt): CardWords => {
  const tone = b.state === 'over' ? 'negative' : b.state === 'close' ? 'warning' : 'positive'
  if (month < monthOf(today)) {
    if (b.end < today && b.end <= monthEnd(month)) return b.state === 'over'
      ? { badge: 'Went over', tone, note: 'Finished over budget' }
      : { badge: 'Within budget', tone: 'positive', note: 'Finished within budget' }
    return { badge: b.state === 'over' ? 'Over' : b.state === 'close' ? 'Close' : 'On track', tone, note: `As of ${fmtDay(monthEnd(month))}` }
  }
  const badge = b.state === 'over' ? 'Over' : b.state === 'close' ? 'Close' : 'On track'
  if (b.week && b.state !== 'over') return { badge, tone, note: b.week.left < 0 ? `${money(-b.week.left)} over this week` : `${money(b.week.left)} left this week` }
  if (b.state === 'over') return { badge, tone, note: 'Pause spending' }
  if (!b.safeDaily) return { badge, tone, note: 'Nothing left to spend' }
  return { badge, tone, note: b.daysLeft === 1 ? `${money(b.safeDaily)} left for today` : `${money(b.safeDaily)} a day` }
}
