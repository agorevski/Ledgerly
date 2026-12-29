import { useRef } from 'react'
import { navigate } from '@/app'
import { fmtDay } from '@/core/dates'
import type { Account, Category, ISODate, ISOMonth, LedgerData } from '@/core/types'
import { budgetOverview, type Forecast, type Summary } from '@/engine'

export interface View {
  data: LedgerData
  today: ISODate
  month: ISOMonth
  /** Today, or the last day of a past month. */
  asOf: ISODate
  current: boolean
  overview: ReturnType<typeof budgetOverview>
  totals: Summary
  /** Three-month forecast; only for the current month. */
  outlook: Forecast | null
  /** Built once for every widget. */
  lookup: Lookup
}
export interface Lookup { accounts: Map<string, Account>; categories: Map<string, Category> }
export const lookupOf = (data: Pick<LedgerData, 'accounts' | 'categories'>): Lookup =>
  ({ accounts: new Map(data.accounts.map((a) => [a.id, a])), categories: new Map(data.categories.map((c) => [c.id, c])) })
export type Props = { view: View }

export const go = (to: string) => () => navigate(to)
export const asOfNote = (v: View) => (v.current ? null : <span>on {fmtDay(v.asOf)}</span>)

/** Moves focus to the row that takes the place of one just removed. */
export const useRowFocus = () => {
  const list = useRef<HTMLUListElement>(null)
  const keep = (index: number) => {
    const card = list.current?.closest('.card')
    requestAnimationFrame(() => {
      const buttons = card?.querySelectorAll<HTMLElement>('[data-row-action]') ?? []
      const target = buttons[Math.min(index, buttons.length - 1)] ?? card?.querySelector<HTMLElement>('a, button')
      target?.focus({ preventScroll: true })
    })
  }
  return [list, keep] as const
}

