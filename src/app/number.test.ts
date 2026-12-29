import { expect, it } from 'vitest'
import { numberText, parseNumber } from './number'

it('parses decimals typed by people', () => {
  const both = { '5.9%': 5.9, '1,234.5678': 1234.5678, '1.234,5': 1234.5, '0,5': 0.5, '12,5': 12.5, '-0,125': -0.125, '0,125': 0.125, '0.125': 0.125, '1,234,567': 1234567, '1.234.567': 1234567, '12,34,567.5': 1234567.5, '1234,567': 1234.567, '1 234,5': 1234.5, '0,125,000': null, '1.2.3': null, abc: null, '': null }
  for (const locale of ['en-US', 'de-DE']) for (const [text, n] of Object.entries(both)) expect(parseNumber(text, locale), `${text} in ${locale}`).toBe(n)
})

it('reads one separator before three digits the way the ledger locale writes it', () => {
  expect(['1,234', '1.234', '-12,345'].map((s) => parseNumber(s, 'en-US'))).toEqual([1234, 1.234, -12345])
  expect(['1,234', '1.234', '-12,345'].map((s) => parseNumber(s, 'de-DE'))).toEqual([1.234, 1234, -12.345])
  for (const locale of ['en-US', 'de-DE']) for (const n of [5.125, 1234.567, 0.001, 1e-7, 1000]) expect(parseNumber(numberText(n, locale), locale)).toBe(n)
})
