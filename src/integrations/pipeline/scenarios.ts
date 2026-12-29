import { addDays } from '@/core/dates'
import { del, emptyData, put } from '@/core/ledger'
import { snapshot, useLedger } from '@/core/store'
import type { Account, ISODate, LedgerData } from '@/core/types'
import { balances } from '@/engine'
import { emptyBatch, type SourceActivity, type SourceBatch, type SourceHolding } from '@/integrations/core'
import { applyImport, connectAccounts, planImport, storeSync } from './index'

/*
 * Test helper. Plays one made-up household from a seed: accounts made by hand or by a connection, files before and beside
 * it, typed trades, corrected starting balances, rows that wait for review and holdings without a price. It uses only what
 * every released version has, so the same scene can also be played by an older version to get a ledger that it saved.
 */
export const TODAY = '2026-12-27'
const FROM = addDays(TODAY, -700)
export const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

export interface Scene {
  trail: string[]
  /** What the institution says today, by account id. */
  stated: Record<string, { total: number; counts: Record<string, string> }>
  /** The next update, in which everything is read in full. It repeats the counts and prices of today. */
  next: SourceBatch
}
const security = (symbol: string) => ({ externalId: `sec-${symbol}`, symbol, name: `${symbol} fund`, kind: 'etf' as const })
export const settings = () => ({ today: TODAY })

export const play = async (seed: number): Promise<Scene> => {
  const next = random(seed * 7907)
  const pick = (n: number) => Math.floor(next() * n)
  const chance = (p: number) => next() < p
  const trail: string[] = []
  await useLedger.getState().replaceAll({ ...emptyData(), settings: { ...emptyData().settings, onboarded: true } }, { sourceRecords: [], auditLog: [] })
  const commit = (label: string, ...changes: ReturnType<typeof put>[]) => useLedger.getState().commit(label, changes)

  /* What really happened. The source never sees what was before FROM. */
  const keys = ['x', 'y'].slice(0, 1 + pick(2))
  const truth = keys.flatMap((account) => ['AAA', 'BBB', 'CCC'].slice(0, 1 + pick(3)).map((symbol) => {
    let count = chance(0.75) ? 1 + pick(50) : 0
    const price = 1 + pick(90)
    const activities = Array.from({ length: pick(5) }, (_, i): SourceActivity => {
      const date = addDays(FROM, 10 + i * 130 + pick(110))
      const kind = count && chance(0.12) ? 'split' as const : count > 1 && chance(0.45) ? 'sell' as const : 'buy' as const
      const n = kind === 'sell' ? (chance(0.6) ? 1 + pick(count - 1) : count) : 1 + pick(20)
      count = kind === 'split' ? count * 2 : kind === 'sell' ? count - n : count + n
      return {
        account, externalId: `${account}${symbol}${i}`, security: security(symbol), date, kind, description: `${kind} ${symbol} ${i}`, original: { i },
        ...(kind === 'split' ? { ratio: '2' } : { quantity: String(n), price: String(price), cash: (kind === 'buy' ? -1 : 1) * n * price * 100 }), ...(chance(0.08) ? { confidence: 0.5 } : {}),
      }
    })
    return { account, symbol, price, count, activities, priced: chance(0.9) }
  }))
  const cash = Object.fromEntries(keys.map((k) => [k, pick(500_000)]))
  const totals = Object.fromEntries(keys.map((k) => [k, cash[k] + truth.reduce((s, t) => s + (t.account === k ? t.count * t.price * 100 : 0), 0)]))
  const all = truth.flatMap((t) => t.activities)
  const infos = keys.map((externalId) => ({ externalId, name: `Account ${externalId}`, kind: 'investment' as const, balance: totals[externalId] }))
  const holdings = (date: ISODate): SourceHolding[] => truth.filter((t) => t.count).map((t) => ({
    original: { s: t.symbol }, account: t.account, security: security(t.symbol), date, quantity: String(t.count), ...(t.priced ? { price: String(t.price), value: t.count * t.price * 100 } : {}),
  }))

  /* Accounts */
  const ids: Record<string, string> = {}
  const byHand = keys.filter(() => chance(0.5))
  for (const k of byHand) {
    ids[k] = `hand-${k}`
    const account: Account = { id: ids[k], name: `Mine ${k}`, kind: 'investment', institution: '', color: '#000', openingBalance: chance(0.2) ? 0 : pick(3_000_000), openingDate: addDays(FROM, 100 + pick(590)), archived: false, order: 0 }
    trail.push(`${k} by hand from ${account.openingDate} with ${account.openingBalance}`)
    await commit('Add account', put('accounts', account))
  }
  const file = async (k: string, batch: Partial<SourceBatch>, name: string) => {
    trail.push(`${name} for ${k}`)
    const plain = <T extends { account?: string; externalId?: string }>(list: T[] | undefined) => (list ?? []).map(({ account: _a, externalId: _e, ...rest }) => rest as T)
    const plan = await planImport({ ...emptyBatch(), activities: plain(batch.activities), holdings: plain(batch.holdings) }, { connectionId: 'manual', kind: 'file', fileName: name }, { '': { use: ids[k] } }, settings())
    const answer = chance(0.5) ? 'included' as const : 'added' as const
    const first = await applyImport(plan, {}, settings())
    if (first.status === 'undecided' && !first.missing.items.length) await applyImport(plan, { openings: Object.fromEntries(first.missing.openings.map((id) => [id, answer])) }, settings())
  }
  /** A trade the user typed. Sometimes it is one that the source knows as well. */
  const type = async (k: string) => {
    const mine = snapshot().holdings.filter((h) => h.accountId === ids[k])
    const t = truth.filter((x) => x.account === k)[0]
    const known = t.activities.find((a) => a.kind === 'buy')
    trail.push(`trade typed in ${k}`)
    const holding = mine.find((h) => h.symbol === t.symbol) ?? { id: `h-${k}-${t.symbol}`, accountId: ids[k], symbol: t.symbol, name: `${t.symbol} fund`, assetClass: 'other' as const, color: '#000', prices: [] }
    const shares = known && chance(0.6) ? Number(known.quantity) : 1 + pick(12)
    const date = known && chance(0.7) ? known.date : addDays(FROM, pick(690))
    const owned = chance(0.4)
    const cost = Math.round(shares * t.price * 100)
    await commit('Type a trade', put('holdings', holding), put('activities', {
      id: `typed-${trail.length}`, accountId: ids[k], holdingId: holding.id, date, kind: 'buy', quantity: String(shares), price: String(t.price), fee: 0,
      cash: owned ? 0 : -cost, ...(owned ? { costBasis: cost } : {}), createdAt: trail.length,
    }))
  }
  /** The user sees another total at the broker and corrects the starting balance. */
  const correct = async (k: string) => {
    const a = snapshot().accounts.find((x) => x.id === ids[k])!
    trail.push(`starting balance of ${k} corrected`)
    await commit('Edit account', put('accounts', { ...a, openingBalance: a.openingBalance + totals[k] - balances(snapshot(), TODAY)[a.id] }))
  }
  /** The user changes or deletes shares that came from a statement. */
  const touch = async (k: string) => {
    const a = snapshot().activities.find((x) => x.accountId === ids[k] && x.id.startsWith('position-'))
    if (!a) return
    const how = pick(3)
    trail.push(`stated shares in ${k} ${['deleted', 'dated anew', 'counted anew'][how]}`)
    await commit('Edit activity', how === 0 ? del('activities', a.id) : put('activities', how === 1 ? { ...a, date: addDays(FROM, pick(690)) } : { ...a, quantity: String(1 + pick(60)) }))
  }
  const some = (k: string, p: number) => all.filter((a) => a.account === k && chance(p)).map(({ confidence: _c, ...a }) => a)

  for (const k of byHand) {
    if (chance(0.5)) await file(k, { activities: some(k, 0.5) }, 'activity.csv')
    if (chance(0.35)) await type(k)
    if (chance(0.25)) await file(k, { holdings: holdings(addDays(TODAY, -40)).filter((h) => h.account === k) }, 'holdings.csv')
    if (chance(0.3)) await correct(k)
  }

  /* The connection */
  await connectAccounts({ id: 'conn', providerId: 'plaid', name: 'Broker', status: 'connected', createdAt: 1, schedule: 'manual' }, infos,
    Object.fromEntries(keys.map((k) => [k, ids[k] ? { use: ids[k] } : { create: { name: `Account ${k}`, kind: 'investment' as const } }])), undefined, TODAY)
  for (const s of snapshot().sourceAccounts) if (s.connectionId === 'conn') ids[s.externalId] = s.accountId!
  const dates = [addDays(TODAY, -6), addDays(TODAY, -3), TODAY].slice(pick(3))
  let cut = addDays(FROM, pick(700))
  for (const [i, date] of dates.entries()) {
    const late = i === 0 && chance(0.25)
    trail.push(`update ${date}${late ? ' without activity' : ` since ${cut}`}`)
    await storeSync({
      connection: snapshot().connections.find((c) => c.id === 'conn')!, patch: { checkpoint: `c${i}` },
      batch: { ...emptyBatch(), accounts: infos, holdings: holdings(date), activities: late ? [] : all.filter((a) => a.date >= cut), checkpoint: `c${i}` },
    }, { today: date })
    cut = addDays(FROM, pick(Math.max(1, Math.round((Date.parse(cut) - Date.parse(FROM)) / 86_400_000))))
    for (const k of keys) {
      if (chance(0.12)) await file(k, { activities: some(k, 0.5) }, 'beside.csv')
      if (chance(0.12)) await file(k, { holdings: holdings(addDays(date, -1)).filter((h) => h.account === k) }, 'statement.csv')
      if (chance(0.12)) await type(k)
      if (chance(0.1)) await touch(k)
      if (chance(0.2)) await correct(k)
    }
  }
  return {
    trail,
    stated: Object.fromEntries(keys.map((k) => [ids[k], { total: totals[k], counts: Object.fromEntries(truth.filter((t) => t.account === k).map((t) => [t.symbol, String(t.count)])) }])),
    next: { ...emptyBatch(), accounts: infos, holdings: holdings(TODAY), activities: all, checkpoint: 'full' },
  }
}
/** The full read says how far back it goes, which older versions did not know about. */
export const complete = (batch: SourceBatch): SourceBatch => ({ ...batch, activityFrom: batch.accounts.map((a) => ({ account: a.externalId, date: FROM })) }) as SourceBatch
export type Saved = { data: LedgerData; cold: unknown; scene: Scene }
