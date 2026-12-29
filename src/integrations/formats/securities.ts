import type { AssetClass, Security } from '@/core/types'

const values = (s: string) => [...s].map((c) => (/\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55))

/** Checks the CUSIP check digit, so nine-letter words are not mistaken for one. */
export const isCusip = (s: string): boolean => {
  if (!/^[0-9A-Z]{8}\d$/.test(s) || !/\d/.test(s.slice(0, 8))) return false
  const sum = values(s.slice(0, 8)).reduce((total, v, i) => {
    const x = i % 2 ? v * 2 : v
    return total + Math.floor(x / 10) + (x % 10)
  }, 0)
  return (10 - (sum % 10)) % 10 === Number(s[8])
}

export const isIsin = (s: string): boolean => {
  if (!/^[A-Z]{2}[0-9A-Z]{9}\d$/.test(s)) return false
  const digits = values(s).join('').split('').reverse().map(Number)
  return digits.reduce((total, d, i) => total + (i % 2 ? Math.floor((d * 2) / 10) + ((d * 2) % 10) : d), 0) % 10 === 0
}

/** OCC style symbols such as AAPL240119C150, with or without padding. */
export const isOptionSymbol = (s: string) => /^-?[A-Z.]{1,6}\s*\d{6}[CP]\d+(\.\d+)?$/.test(s)

/** Only wording in the source decides. Undefined when it does not say. */
export const securityKind = (text: string): Security['kind'] | undefined => {
  const s = text.toLowerCase()
  if (/\bet[fpn]s?\b|exchange.traded/.test(s)) return 'etf'
  if (/\boptions?\b/.test(s)) return 'option'
  if (/money market|\bcash\b|\bsweep\b/.test(s)) return 'cash'
  if (/mutual fund|\bmf\b|open.?end|\bfunds?\b/.test(s)) return 'mutual-fund'
  // "5.25% 01/15" is a coupon and a maturity date.
  if (/\bbonds?\b|fixed income|\btreas|\bcds?\b|certificate of deposit|municipal|\bnotes?\b|\d% ?\d{2}\/\d{2}/.test(s)) return 'bond'
  if (/crypto|digital (asset|currency)/.test(s)) return 'crypto'
  if (/\b(stocks?|equity|equities|common|adr)\b/.test(s)) return 'stock'
  return undefined
}

export const OFX_ASSET_CLASS: Record<string, AssetClass> = {
  DOMESTICBOND: 'bond', INTLBOND: 'bond', LARGESTOCK: 'us-stock', SMALLSTOCK: 'us-stock', INTLSTOCK: 'intl-stock', MONEYMRKT: 'cash', OTHER: 'other',
}
