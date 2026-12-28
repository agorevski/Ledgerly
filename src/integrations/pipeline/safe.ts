import type { Cents, Holding, ISODate, LedgerData } from '@/core/types'
import { balances, Dec, dec, positions, type HoldingFact } from '@/engine'
import { onlyAccount, startingCashError } from './reconcile'
import { ROUNDING } from './positions'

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
