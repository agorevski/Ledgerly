import { decimalOf, parseNumber as parse } from '@/core/number'
import { useLedger } from '@/core/store'

const ledgerLocale = () => useLedger.getState().settings.locale
/** parseNumber from core, reading ambiguous separators as the ledger locale does. */
export const parseNumber = (input: string, locale = ledgerLocale()): number | null => parse(input, decimalOf(locale))

/** A number as text that parseNumber reads back unchanged, for filling in a field. */
export const numberText = (n: number, locale = ledgerLocale()): string => {
  const s = String(n)
  return (s.includes('e') ? n.toFixed(12).replace(/\.?0+$/, '') : s).replace('.', decimalOf(locale))
}
