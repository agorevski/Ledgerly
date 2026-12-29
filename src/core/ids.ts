import type { ISODate, Transaction } from './types'

/*
 * Ids that carry meaning. Stored ledgers and backups already use these forms, so they must not change. Only this module
 * builds or reads them.
 */

const KNOWN_BALANCE = 'opening-'
/** The balance snapshot that remembers the starting balance of an account. It is not a statement. */
export const knownBalanceId = (accountId: string) => KNOWN_BALANCE + accountId
export const isKnownBalance = (s: { id: string }) => s.id.startsWith(KNOWN_BALANCE)
/** The account whose starting balance a snapshot id remembers, or undefined for any other id. */
export const accountOfKnownBalance = (id: string) => (id.startsWith(KNOWN_BALANCE) ? id.slice(KNOWN_BALANCE.length) : undefined)

const POSITION = 'position-'
/**
 * Shares known only because a source stated how many there are. No activity explains them, so the day they are dated is
 * the first day they are known to be there, and not the day they were bought.
 */
export const positionId = (key: string) => POSITION + key
export const isPosition = (id: string) => id.startsWith(POSITION)

/** Fixed id for the transaction of one occurrence of a recurring item, so posting twice can only overwrite. */
export const occurrenceId = (recurringId: string, date: ISODate) => `rec:${recurringId}:${date}`
/** Scheduled date of the occurrence a recurring transaction pays. A late payment keeps its scheduled date. */
export const occurrenceDate = (t: Pick<Transaction, 'id' | 'date' | 'recurringId'>): ISODate => {
  const prefix = `rec:${t.recurringId}:`
  return t.recurringId && t.id.startsWith(prefix) ? t.id.slice(prefix.length) : t.date
}
