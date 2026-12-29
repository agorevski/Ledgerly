/** Everything a page needs from the shell. */
export * from './hooks'
export * from './page-controls'
export * from './router'
export { openImport, openTransaction } from './ui-store'
export type { TransactionDialogProps } from './ui-store'
export { resolveRange, type DateRange, type RangeChoice } from '@/core/range'
export { saveSettings } from './appearance'
export { AppearancePanel } from './AppearancePanel'
