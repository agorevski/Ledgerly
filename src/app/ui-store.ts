import { create } from 'zustand'
import { monthOf, todayISO } from '@/core/dates'
import type { RangeChoice } from '@/core/range'
import type { ISOMonth, Transaction } from '@/core/types'
import { href, navigate } from './router'

export interface TransactionRequest {
  /** Edit this transaction; omit to add one. */
  id?: string
  /** Prefill for a new transaction. */
  defaults?: Partial<Transaction>
}
/** Props of the default export of src/pages/transactions/TransactionDialog.tsx. */
export interface TransactionDialogProps extends TransactionRequest { onClose: () => void }


interface UIState {
  transaction: TransactionRequest | null
  palette: boolean
  drawer: boolean
  month: ISOMonth
  ranges: Record<string, RangeChoice>
  headerSlot: HTMLElement | null
  title: string | null
}

export const useUI = create<UIState>(() => ({
  transaction: null, palette: false, drawer: false,
  month: monthOf(todayISO()), ranges: {}, headerSlot: null, title: null,
}))

export const openTransaction = (request: TransactionRequest = {}) => useUI.setState({ transaction: request })
export const closeTransaction = () => useUI.setState({ transaction: null })
/** Every import goes through the import page, and from there through the pipeline. */
export const openImport = () => navigate(href('import'))
export const openPalette = () => useUI.setState({ palette: true })
export const setMonth = (month: ISOMonth) => useUI.setState({ month })
