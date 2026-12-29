import { fmtDate, fmtMonth, fromDate, todayISO } from './dates'
import type { Cents, ISODate, ISOMonth, Transaction } from './types'

/** "1 payment", "1,234 payments". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** "March", or "March 2025" when the month is not in the current year. */
export const monthName = (m: ISOMonth, today: ISODate) => (m.slice(0, 4) === today.slice(0, 4) ? fmtMonth(m).split(' ')[0] : fmtMonth(m))

/** The local day of a stored time in milliseconds, such as "Mar 3, 2026". */
export const fmtStampDate = (at: number) => fmtDate(fromDate(new Date(at)))

/** "Today, 3:05 PM" or "Mar 3, 2026, 3:05 PM". */
export const fmtStamp = (at: number, today: ISODate = todayISO()): string => {
  const d = new Date(at)
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(d)
  return `${fromDate(d) === today ? 'Today' : fmtDate(fromDate(d))}, ${time}`
}

/** Lower case, without punctuation, accents, store numbers or reference codes. */
const normalizePayee = (payee: string): string =>
  payee.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w && !/\d/.test(w)).join(' ')
  || payee.toLowerCase().trim()

const merchants = new Map<string, string>()
/** Who was paid, without store numbers and codes, so that "NETFLIX.COM 1234" and "Netflix" match. Cached because ledgers repeat names. */
export const merchantKey = (payee: string): string => {
  let k = merchants.get(payee)
  if (k === undefined) {
    if (merchants.size > 50_000) merchants.clear()
    merchants.set(payee, (k = normalizePayee(payee)))
  }
  return k
}

/** Words of a search, each of which must appear for a match. */
export const searchTerms = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)
/** `text` must already be lower case. */
export const matchesTerms = (text: string, terms: string[]) => terms.every((w) => text.includes(w))

/** Money in is positive and spending negative. Transfers show their size. */
export const signedAmount = (t: Pick<Transaction, 'type' | 'amount'>): Cents => (t.type === 'expense' ? -t.amount : t.amount)

/** Saves text as a file through the browser. */
export const download = (name: string, text: string, type: string) => {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
