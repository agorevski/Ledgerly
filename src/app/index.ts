/** Everything a page needs from the shell. */
export * from './hooks'
export * from './page-controls'
export * from './router'
export { save } from './save'
export { closeTransaction, openImport, openPalette, openTransaction, useUI } from './ui-store'
export type { RangeChoice, RangePreset, TransactionDialogProps, TransactionRequest } from './ui-store'
export { saveSettings, useResolvedTheme } from './appearance'
export { AppearancePanel } from './AppearancePanel'
