import type { Cents, ISODate } from '@/core/types'
import { normalizePayee } from '@/integrations/formats/text'
import type { SourceSecurity } from '@/integrations/core'

/** One space between words, no control characters, bounded length. Safe to show; React escapes it. */
export const tidyText = (s: string | undefined, max = 300): string =>
  (s ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max)

const PREFIX = /^(?:(?:pos|debit card|visa debit|check ?card|visa|mastercard|recurring|contactless|purchase authorized on|card|online)\s+)*(?:purchase|debit|payment to|authorized on)\b[\s:*-]*(?:\d{2}\/\d{2}(?:\/\d{2,4})?\s+)?/i
/** Long reference numbers and masked card numbers at the end say nothing about who was paid. */
const SUFFIX = /(?:\s+(?:card|ref|trace|conf|id|auth)?[\s#:]*(?:[x*]{2,}\d{2,}|\d{8,}))+$/i
export const cleanPayee = (merchant: string | undefined, description: string): string => {
  const named = tidyText(merchant, 200)
  if (named) return named
  const all = tidyText(description, 200)
  const short = all.replace(PREFIX, '').replace(SUFFIX, '').trim()
  return /\p{L}{2}/u.test(short) ? short : all || 'No description'
}

const cache = new Map<string, string>()
/** Who was paid, without store numbers and codes. Cached because ledgers repeat the same names. */
export const merchantKey = (payee: string): string => {
  let k = cache.get(payee)
  if (k === undefined) {
    if (cache.size > 50_000) cache.clear()
    cache.set(payee, (k = normalizePayee(payee)))
  }
  return k
}
export const similarText = (a: string, b: string): boolean => {
  const x = merchantKey(a)
  const y = merchantKey(b)
  if (!x || !y) return x === y
  if (x === y || (y.length > 2 && x.includes(y)) || (x.length > 2 && y.includes(x))) return true
  const words = new Set(x.split(' ').filter((w) => w.length > 3))
  return y.split(' ').some((w) => words.has(w))
}

export const exactText = (s: string) => tidyText(s, 200).toLowerCase()
export const securityKey = (s: SourceSecurity | undefined) => (s ? (s.symbol || s.cusip || s.isin || s.name).trim().toUpperCase() : '')

/** Fingerprints start with the source account and the date, so the database can find one period of one account. */
export const transactionBody = (date: ISODate, amount: Cents, description: string) => `${date}|t|${amount}|${exactText(description)}`
export const bodyOf = (fingerprint: string) => fingerprint.slice(fingerprint.indexOf('|') + 1)
/** Marks rows that could not be read, so that they are looked at again when the file is imported again. */
export const INVALID = 'invalid|'
