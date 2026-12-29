import { addDays } from '@/core/dates'
import type { BalanceSnapshot, Cents, Holding, ISODate, ImportBatch, LedgerData } from '@/core/types'
import { Dec, dec } from './accounting'
import { positions } from './investments'
import { balances, clearedBalance } from './ledger'
import type { HoldingFact } from './retirement'

/*
 * Pure arithmetic for comparing what a source states with the ledger. Finding likely causes of a difference lives
 * with the import pipeline, which knows about sources and wording.
 */

/** Share counts closer than this differ only by rounding. */
export const ROUNDING = new Dec('0.0005')

/** The balance snapshot that remembers the starting balance of an account. It is not a statement. */
export const knownBalanceId = (accountId: string) => `opening-${accountId}`
export const isKnownBalance = (s: Pick<BalanceSnapshot, 'id'>) => s.id.startsWith('opening-')

/** Only this account's rows, so that repeated balance calculations stay fast. */
export const onlyAccount = (data: LedgerData, accountId: string): LedgerData => {
  const holdings = data.holdings.filter((h) => h.accountId === accountId)
  const ids = new Set(holdings.map((h) => h.id))
  return {
    ...data, accounts: data.accounts.filter((a) => a.id === accountId), holdings,
    transactions: data.transactions.filter((t) => t.accountId === accountId || t.toAccountId === accountId),
    activities: data.activities.filter((a) => a.accountId === accountId), trades: data.trades.filter((t) => ids.has(t.holdingId)),
  }
}

/** What the ledger says at the end of a day. The opening balance is what the account held when its first day began, so it also holds for the day before. */
export const balanceOn = (data: LedgerData, accountId: string, date: ISODate): Cents =>
  clearedBalance({ ...data, accounts: data.accounts.map((a) => (a.id === accountId && a.openingDate === addDays(date, 1) ? { ...a, openingDate: date } : a)) }, accountId, date)

/** Whether everything held has a price of that very day, so that a stated total can be split into holdings and cash. */
export const pricedOn = (data: LedgerData, accountId: string, date: ISODate): boolean => positions(data, date, accountId).every((p) => !p.shares || p.priceDate === date)
/** What has to be added to the starting cash of an account for it to agree with the stated balance. */
export const startingCashError = (data: LedgerData, { accountId, date, balance }: { accountId: string; date: ISODate; balance: Cents }): Cents =>
  balance - balanceOn(onlyAccount(data, accountId), accountId, date)
/** Whether shares that were put right change what an account held on a day. */
export const countsChanged = (before: LedgerData, after: LedgerData, { accountId, date }: { accountId: string; date: ISODate }, moves: { accountId: string; holdingId: string }[]): boolean => {
  const count = (d: LedgerData, id: string) => positions(d, date, accountId).find((p) => p.holding.id === id)?.quantity ?? '0'
  return moves.some((s) => s.accountId === accountId && count(before, s.holdingId) !== count(after, s.holdingId))
}

export interface BalanceConflict { date: ISODate; preferred: BalanceSnapshot; others: BalanceSnapshot[] }
const sourceOf = (s: BalanceSnapshot, batches: Map<string, ImportBatch>) => (s.source === 'user' ? 'manual' : (s.batchId ? batches.get(s.batchId)?.connectionId : undefined) ?? 'manual')

/** Days on which sources disagree. The account's primary source is preferred, then a statement, then a provider. */
export const balanceConflicts = (data: LedgerData, accountId: string): BalanceConflict[] => {
  const primary = data.accounts.find((a) => a.id === accountId)?.primarySource
  const batches = new Map(data.importBatches.map((b) => [b.id, b]))
  const days = new Map<ISODate, BalanceSnapshot[]>()
  for (const s of data.balanceSnapshots) if (s.accountId === accountId && !isKnownBalance(s)) days.set(s.date, [...(days.get(s.date) ?? []), s])
  const rank = (s: BalanceSnapshot) => (primary && sourceOf(s, batches) === primary ? 0 : s.source === 'statement' ? 1 : s.source === 'provider' ? 2 : 3)
  return [...days].filter(([, list]) => new Set(list.map((s) => s.balance)).size > 1).sort(([a], [b]) => (a < b ? 1 : -1)).map(([date, list]) => {
    const [preferred, ...others] = [...list].sort((a, b) => rank(a) - rank(b))
    return { date, preferred, others }
  })
}

/*
 * What is worked out about the time before a source began to be read is a correction of the past. It must never cost the user
 * a right figure of today, so it is compared with the same change made without it before anything is saved.
 */

/** What a source says an account holds. */
export interface Stated { accountId: string; date: ISODate; counts: HoldingFact[]; balance?: { date: ISODate; balance: Cents } }

/** What a holding is, within its account. One that an import adds has another id each time it is tried. */
export const securityOf = (h: Holding) => JSON.stringify([h.symbol.toUpperCase(), h.name])
const countOn = (data: LedgerData, accountId: string, date: ISODate) => new Map(positions(data, date, accountId).map((p) => [securityOf(p.holding), new Dec(p.quantity)]))
const near = (a: Dec, b: Dec) => a.minus(b).abs().lt(ROUNDING)

/** Securities whose number of shares is not the same as without the correction, neither today nor on the day of the statement. */
export const changedCounts = (without: LedgerData, corrected: LedgerData, { accountId, date }: Stated, today: ISODate): Set<string> => {
  const out = new Set<string>()
  for (const day of new Set([date, today])) {
    const [a, b] = [countOn(without, accountId, day), countOn(corrected, accountId, day)]
    for (const id of new Set([...a.keys(), ...b.keys()])) if (!near(a.get(id) ?? new Dec(0), b.get(id) ?? new Dec(0))) out.add(id)
  }
  return out
}
/** Holdings of the account whose share counts the correction leaves as they were. Only their days may still be corrected. */
export const datesOnly = (holdings: Holding[], without: LedgerData, corrected: LedgerData, stated: Stated, today: ISODate): Set<string> => {
  const changed = changedCounts(without, corrected, stated, today)
  return new Set(holdings.filter((h) => h.accountId === stated.accountId && !changed.has(securityOf(h))).map((h) => h.id))
}
/** Whether today's total and every share count of the account are the same as without the correction, or what its source states. */
export const keepsToday = (without: LedgerData, corrected: LedgerData, stated: Stated, today: ISODate): boolean => {
  const { accountId } = stated
  const total = (d: LedgerData) => balances(onlyAccount(d, accountId), today)[accountId]
  if (total(without) !== total(corrected) && (!stated.balance || startingCashError(corrected, { accountId, ...stated.balance }))) return false
  const names = new Map(corrected.holdings.map((h) => [h.id, securityOf(h)]))
  const says = new Map(stated.counts.map((f) => [names.get(f.holdingId), f]))
  return [...changedCounts(without, corrected, stated, today)].every((id) => {
    const f = says.get(id)
    return !!f && near(countOn(corrected, accountId, f.date).get(id) ?? new Dec(0), dec(f.quantity)!)
  })
}
