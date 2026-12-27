import { create } from 'zustand'
import { useLedger } from '@/core/store'
import type { ISODate, LedgerData, ScenarioItem } from '@/core/types'
import { toast } from '@/ui'
import { exampleItems } from './decisions'

export type Horizon = '6' | '12' | '24'
interface Draft {
  items: ScenarioItem[]
  /** Saved scenario the work started from. */
  scenarioId: string | null
  /** True until the opening example is changed. */
  example: boolean
}
interface DraftState extends Draft { started: boolean; horizon: Horizon }

const blank: DraftState = { items: [], scenarioId: null, example: false, started: false, horizon: '12' }

/** Lives outside the page, so unsaved work survives moving around the app. */
export const useDraft = create<DraftState>(() => blank)

export const startDraft = (data: LedgerData, today: ISODate) => {
  if (!useDraft.getState().started) useDraft.setState({ started: true, example: true, items: exampleItems(data, today) })
}

// Restoring a backup or starting over replaces the ledger, and the draft belongs to the old one.
useLedger.subscribe((s, old) => {
  if (s.settings === old.settings || s.categories === old.categories || s.accounts === old.accounts) return
  if (!s.accounts.some((a) => old.accounts.some((b) => b.id === a.id))) useDraft.setState({ ...blank, horizon: useDraft.getState().horizon })
})

const setItems = (f: (items: ScenarioItem[]) => ScenarioItem[]) => useDraft.setState((s) => ({ items: f(s.items), example: false }))

export const updateItem = (item: ScenarioItem) => setItems((list) => list.map((i) => (i.id === item.id ? item : i)))
export const addItem = (item: ScenarioItem) => setItems((list) => [item, ...list])
export const removeItem = (id: string) => {
  const { items } = useDraft.getState()
  const at = items.findIndex((i) => i.id === id)
  if (at < 0) return
  setItems((list) => list.filter((i) => i.id !== id))
  toast({
    id: 'draft', message: `${items[at].name || 'Decision'} removed`,
    action: { label: 'Undo', onClick: () => setItems((list) => (list.some((i) => i.id === id) ? list : list.toSpliced(at, 0, items[at]))) },
  })
}

/** Swaps the whole draft and offers the previous one back. */
export const replaceDraft = (next: Draft, message: string) => {
  const { items, scenarioId, example } = useDraft.getState()
  useDraft.setState(next)
  toast({ id: 'draft', message, action: { label: 'Undo', onClick: () => useDraft.setState({ items, scenarioId, example }) } })
}
