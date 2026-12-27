import { useShallow } from 'zustand/react/shallow'
import { snapshot, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'

/** The whole ledger for engine calls. The reference only changes when a table does, so it is safe in useMemo. */
export const useLedgerData = (): LedgerData => useLedger(useShallow((s) => snapshot(s)))
