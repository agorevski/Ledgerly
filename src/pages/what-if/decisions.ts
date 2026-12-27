import { addDays, addMonths } from '@/core/dates'
import { newId } from '@/core/store'
import type { Cents, ISODate, LedgerData, Recurring, ScenarioItem } from '@/core/types'
import { amortize, debtsFrom, isFinished, loanPayment, monthlyEquivalent } from '@/engine'

export type Kind = ScenarioItem['kind']
export type DecisionOf<K extends Kind> = Extract<ScenarioItem, { kind: K }>

export const KINDS: Record<Kind, { name: string; description: string; icon: string; color: string }> = {
  purchase: { name: 'Buy something', description: 'One payment or installments', icon: 'shopping-bag', color: '#737c84' },
  car: { name: 'Buy a car', description: 'Down payment, loan and upkeep', icon: 'car-front', color: '#3b74d8' },
  'cancel-subscriptions': { name: 'Cancel subscriptions', description: 'Pick the ones you could drop', icon: 'repeat', color: '#c14b80' },
  'save-more': { name: 'Save more', description: 'Put extra towards a goal', icon: 'piggy-bank', color: '#12805a' },
  'extra-debt': { name: 'Pay off debt faster', description: 'A lump sum or extra each month', icon: 'trending-down', color: '#7a5bc4' },
  'income-change': { name: 'Change in income', description: 'A raise, a new job or fewer hours', icon: 'briefcase', color: '#2b8593' },
  'expense-change': { name: 'Change in spending', description: 'Spend more or less each month', icon: 'receipt', color: '#bf6b1f' },
}
export const KIND_ORDER = Object.keys(KINDS) as Kind[]

export const iconFor = (item: ScenarioItem) =>
  item.kind === 'purchase' && /laptop|macbook|computer/i.test(item.name) ? 'laptop' : KINDS[item.kind].icon

export const activeSubscriptions = (data: LedgerData, keep: string[] = []): Recurring[] =>
  data.recurring
    .filter((r) => keep.includes(r.id) || (r.type === 'expense' && r.isSubscription && !r.paused && !isFinished(r)))
    .sort((a, b) => monthlyEquivalent(b) - monthlyEquivalent(a))

/** Why a decision cannot be added, or null. */
export const unavailable = (kind: Kind, data: LedgerData, today: ISODate): string | null =>
  kind === 'cancel-subscriptions' && !activeSubscriptions(data).length ? 'No active subscriptions'
  : kind === 'extra-debt' && !debtsFrom(data, today).length ? 'Nothing is owed'
  : null

/** The costliest loan, or the costliest card when there is no loan. Cards are often cleared every month anyway. */
const suggestedDebt = (data: LedgerData, today: ISODate): string => {
  const loan = (id: string) => (data.accounts.find((a) => a.id === id)?.kind === 'loan' ? 1 : 0)
  return debtsFrom(data, today).sort((a, b) => loan(b.id) - loan(a.id) || b.apr - a.apr)[0]?.id ?? ''
}

export const createDecision = (kind: Kind, data: LedgerData, today: ISODate): ScenarioItem => {
  const base = { id: newId(), enabled: true, name: KINDS[kind].name, date: addMonths(today, 1) }
  switch (kind) {
    case 'purchase': return { ...base, kind, price: 100000, installments: 0, apr: 0 }
    case 'car': return { ...base, kind, price: 3000000, down: 500000, apr: 5.9, termMonths: 60, upkeep: 12000, date: addMonths(today, 3) }
    case 'cancel-subscriptions': return { ...base, kind, recurringIds: activeSubscriptions(data).slice(0, 1).map((r) => r.id) }
    case 'save-more': return { ...base, kind, monthly: 20000, goalId: data.goals.filter((g) => !g.archived).sort((a, b) => a.order - b.order)[0]?.id }
    case 'extra-debt': return { ...base, kind, accountId: suggestedDebt(data, today), monthly: 10000, lumpSum: 0 }
    case 'income-change': return { ...base, kind, monthly: 30000 }
    case 'expense-change': return { ...base, kind, monthly: -15000 }
  }
}

/** What the simulator opens with. */
export const exampleItems = (data: LedgerData, today: ISODate): ScenarioItem[] => [
  { ...(createDecision('purchase', data, today) as DecisionOf<'purchase'>), name: 'Buy a new laptop', price: 129900 },
  { ...(createDecision('car', data, today) as DecisionOf<'car'>), price: 3800000, down: 800000 },
]

/** Drops links to rows that no longer exist. Returns the same array when nothing changed. */
export const pruneItems = (items: ScenarioItem[], data: Pick<LedgerData, 'recurring' | 'goals' | 'accounts'>): ScenarioItem[] => {
  let changed = false
  const next = items.flatMap((i): ScenarioItem[] => {
    if (i.kind === 'cancel-subscriptions') {
      const recurringIds = i.recurringIds.filter((id) => data.recurring.some((r) => r.id === id))
      if (recurringIds.length !== i.recurringIds.length) { changed = true; return [{ ...i, recurringIds }] }
    } else if (i.kind === 'save-more' && i.goalId && !data.goals.some((g) => g.id === i.goalId)) {
      changed = true
      const { goalId: _, ...rest } = i
      return [rest]
    } else if (i.kind === 'extra-debt' && !data.accounts.some((a) => a.id === i.accountId)) {
      changed = true
      return []
    }
    return [i]
  })
  return changed ? next : items
}

/** The payment and total interest for a financed amount, as the engine schedules it. */
export const financing = (principal: Cents, apr: number, months: number) => {
  const payment = loanPayment(Math.max(0, principal), apr, months)
  return { payment, interest: amortize(Math.max(0, principal), apr, payment).totalInterest ?? 0 }
}

/** The date the engine uses: a decision dated today or earlier starts tomorrow. */
export const effectiveDate = (date: ISODate, today: ISODate) => (date > today ? date : addDays(today, 1))

/** A round slider maximum with room above the value. */
export const roomFor = (value: number, max: number): number => {
  const v = Math.abs(value)
  if (v <= max) return max
  const unit = 10 ** Math.floor(Math.log10(v))
  return Math.ceil((v * 1.25) / unit) * unit
}
