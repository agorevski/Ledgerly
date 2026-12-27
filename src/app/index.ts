/** Everything a page needs from the shell. */
export * from './hooks'
export * from './page-controls'
export * from './router'
export { closeImport, closeTransaction, openImport, openPalette, openTransaction, useUI } from './ui-store'
export type { ImportDialogProps, RangeChoice, RangePreset, TransactionDialogProps, TransactionRequest } from './ui-store'
export { saveSettings, useResolvedTheme } from './appearance'
export { AppearancePanel } from './AppearancePanel'
