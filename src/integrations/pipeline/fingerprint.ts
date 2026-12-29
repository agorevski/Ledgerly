import type { Cents, ISODate } from '@/core/types'
import type { SourceActivity, SourceBalance, SourceHolding, SourceRetirement, SourceTransaction } from '@/integrations/core'
import { shareBucket } from './securities'
import { exactText, securityKey } from './text'

/*
 * Fingerprints of imported rows, stored in sourceRecords and indexed. Stored records keep the form they were written in,
 * so it must not change. Only this module builds or reads them.
 *
 * A fingerprint is `<source account>|<body>`. A body starts with the date, so the database can find one period of one
 * account. A transaction's body is `<date>|t|<amount>|<text>`, an activity's `<date>|a|<security>|<shares>|<kind>|<cash>|<text>`,
 * where security and shares are `cash|<cash>` for cash-only activity. Holdings, balances and retirement facts have bodies of
 * their own, marked `h`, `b` and `r`, that are only ever compared whole.
 */

export const fingerprintOf = (sourceId: string, body: string) => `${sourceId}|${body}`
export const bodyOf = (fingerprint: string) => fingerprint.slice(fingerprint.indexOf('|') + 1)
/** Bounds of the fingerprints of one source from `from` to `to`, by date. Empty dates leave that end open. */
export const sourceRange = (sourceId: string, from = '', to = ''): [string, string] => [fingerprintOf(sourceId, from), fingerprintOf(sourceId, to + '\uffff')]

/** Marks rows that could not be read, so that they are looked at again when the file is imported again. */
const INVALID = 'invalid|'
export const invalidFingerprint = (fingerprint = '') => INVALID + fingerprint
export const isInvalid = (fingerprint: string) => fingerprint.startsWith(INVALID)
/** For a ledger row that the source no longer has and that no record describes. */
export const removedFingerprint = (id: string) => fingerprintOf('', `removed|${id}`)

export const transactionBody = (date: ISODate, amount: Cents, description: string) => `${date}|t|${amount}|${exactText(description)}`
export const activityBody = (a: SourceActivity) =>
  [a.date, 'a', shareBucket(securityKey(a.security), a.quantity, a.cash), a.kind, a.cash ?? '', exactText(a.description ?? '')].join('|')
export const holdingBody = (h: SourceHolding) =>
  [h.date, 'h', securityKey(h.security).replaceAll('|', ' '), h.quantity ?? '', h.value ?? '', h.costBasis ?? ''].join('|')
/** `date` is the day the balance counts for. Balances from a connection differ from statement balances. */
export const balanceBody = (date: ISODate, b: SourceBalance, sync: boolean) => [date, 'b', b.balance, sync ? 'p' : 's', b.available ?? ''].join('|')
export const retirementBody = (r: SourceRetirement) =>
  [r.asOf, 'r', r.vestedBalance ?? '', r.vestedRatio ?? '', JSON.stringify([r.vestingSchedule, r.matchFormula]).replaceAll('|', '/')].join('|')

const isTransactionBody = (parts: string[]) => parts[1] === 't'
export const bodyDate = (body: string): ISODate => body.slice(0, 10)
/** The part of a body that a changed description leaves alone: the amount, or the security and shares. */
export const bodyCore = (body: string) => {
  const parts = body.split('|')
  return isTransactionBody(parts) ? parts[2] : parts.slice(2, 4).join('|')
}
/** What a body says in words, with the kind of activity. */
export const bodyWords = (body: string) => {
  const parts = body.split('|')
  return isTransactionBody(parts) ? parts.slice(3).join('|') : [parts[4], ...parts.slice(6)].join(' ')
}

/**
 * Versions before the pipeline gave each imported row an `importId`: this key followed by `|` and a number for equal rows.
 * Only rows saved then have one, and a file row still finds such a row by it.
 */
export const legacyKey = (accountId: string, t: Pick<SourceTransaction, 'externalId' | 'date' | 'amount' | 'description'>) =>
  t.externalId ? `fit|${accountId}|${t.externalId}|${t.amount}` : `row|${accountId}|${t.date}|${t.amount}|${t.description.toLowerCase().replace(/\s+/g, ' ').trim()}`
export const legacyOf = (importId: string) => importId.slice(0, importId.lastIndexOf('|'))
/** The same old import id with its account replaced, or the id itself when it names another account. */
export const legacyMoved = (importId: string, from: string, into: string) => {
  const parts = importId.split('|')
  if (parts[1] !== from) return importId
  parts[1] = into
  return parts.join('|')
}
