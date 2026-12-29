import { decimalOf, parseNumber as parse } from '@/core/number'
import { useLedger } from '@/core/store'
import type { Decimal } from '@/core/types'
import { Dec } from '@/engine'

const ledgerLocale = () => useLedger.getState().settings.locale
/** parseNumber from core, reading ambiguous separators as the ledger locale does. */
export const parseNumber = (input: string, locale = ledgerLocale()): number | null => parse(input, decimalOf(locale))

/** A number as text that parseNumber reads back unchanged, for filling in a field. */
export const numberText = (n: number, locale = ledgerLocale()): string => {
  const s = String(n)
  return (s.includes('e') ? n.toFixed(12).replace(/\.?0+$/, '') : s).replace('.', decimalOf(locale))
}

/** Typed text as an exact decimal, however many digits it has. Null when it is not a number. */
export const toDecimal = (input: string): Decimal | null => {
  const n = parseNumber(input)
  if (n === null) return null
  const digits = input.replace(/\D/g, '') || '0'
  const after = /[.,](\d*)\D*$/.exec(input)?.[1].length ?? 0
  for (const places of [after, 0]) {
    const exact = new Dec(digits).div(new Dec(10).pow(places))
    if (exact.toNumber() === Math.abs(n)) return exact.times(n < 0 ? -1 : 1).toString()
  }
  return new Dec(n).toString()
}
/** A decimal as text that toDecimal reads back unchanged. */
export const decimalText = (d: Decimal | undefined): string => (d === undefined ? '' : d.replace('.', decimalOf(ledgerLocale())))
