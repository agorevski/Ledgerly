import { addDays, diffDays, fmtDate } from '@/core/dates'
import type { BalanceSnapshot, Cents, ISODate, ImportBatch, LedgerData, Transaction } from '@/core/types'
import { clearedBalance, positions, quantityChecks, txEffect, type HoldingFact } from '@/engine'
import { moneyText } from '@/engine/text'
import { similarText } from './text'
import type { Settled } from './positions'
import type { LikelyCause, Reconciliation } from './types'

export interface StatedBalance { accountId: string; date: ISODate; balance: Cents; source: BalanceSnapshot['source']; currency?: string }
/** Rows waiting for review, which are not in the ledger yet. */
export interface HeldAmount { accountId: string; date: ISODate; amount: Cents }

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
const balanceOn = (data: LedgerData, accountId: string, date: ISODate): Cents =>
  clearedBalance({ ...data, accounts: data.accounts.map((a) => (a.id === accountId && a.openingDate === addDays(date, 1) ? { ...a, openingDate: date } : a)) }, accountId, date)

/** Whether swapping two neighbouring digits could explain a difference: such differences are 9 times a power of ten. */
const swapped = (difference: Cents) => {
  let d = Math.abs(difference)
  while (d && d % 10 === 0) d /= 10
  return d > 0 && d % 9 === 0 && d / 9 <= 9
}

/**
 * Compares a stated balance with the ledger at the end of that day and looks for what could explain a difference.
 * Causes are hints, most telling first. Nothing is corrected here.
 */
export const reconcileBalance = (all: LedgerData, stated: StatedBalance, held: HeldAmount[] = [], facts: HoldingFact[] = []): Reconciliation => {
  const { accountId, date } = stated
  const data = onlyAccount(all, accountId)
  const account = data.accounts[0]
  const { exact: money } = moneyText(all)
  const calculated = balanceOn(data, accountId, date)
  const difference = stated.balance - calculated
  const causes: Reconciliation['causes'] = []
  const add = (cause: LikelyCause, text: string) => void causes.push({ ...cause, text })
  const done = () => ({ accountId, date, source: stated.source, stated: stated.balance, calculated, difference, causes })
  if (!difference || !account) return done()

  if (stated.currency && stated.currency !== (account.currency ?? data.settings.currency)) add({ kind: 'currency' }, `The balance is in ${stated.currency}, not in the currency of this account.`)
  if (addDays(date, 1) < account.openingDate) add({ kind: 'before-opening' }, 'The balance is from before the first day this account is tracked.')
  const effect = (t: Transaction) => txEffect(t, accountId)
  const pending = data.transactions.filter((t) => t.status === 'pending' && t.date <= date)
  const waiting = pending.reduce((s, t) => s + effect(t), 0)
  if (pending.length && (waiting === difference || pending.some((t) => effect(t) === difference))) add({ kind: 'pending', amount: difference }, 'Pending entries add up to the difference. They may have cleared.')

  const missing = held.filter((h) => h.accountId === accountId && h.date <= date)
  if (missing.length && (missing.reduce((s, h) => s + h.amount, 0) === difference || missing.some((h) => h.amount === difference)))
    add({ kind: 'missing-row', amount: difference, held: missing.length }, 'A row waiting for your review explains the difference.')

  const cleared = data.transactions.filter((t) => t.status !== 'pending' && t.date <= date)
  const recent = cleared.filter((t) => diffDays(t.date, date) <= 100)
  const extra = recent.filter((t) => effect(t) === -difference)
  // A few of many equal entries are enough to find one that appears twice.
  for (const t of extra.slice(0, 50)) {
    const twin = cleared.find((o) => o.id !== t.id && effect(o) === effect(t) && Math.abs(diffDays(o.date, t.date)) <= 5 && similarText(o.payee, t.payee))
    if (twin) { add({ kind: 'duplicate', transactionIds: [t.id, twin.id] }, `${t.payee} for ${money(Math.abs(difference))} appears twice.`); break }
  }
  const reversed = difference % 2 === 0 ? recent.find((t) => effect(t) === -difference / 2) : undefined
  if (reversed) add({ kind: 'wrong-sign', transactionId: reversed.id }, `${reversed.payee} may be recorded in the wrong direction.`)
  if (extra.length && !causes.some((c) => c.kind === 'duplicate')) add({ kind: 'extra-row', transactionId: extra[0].id }, `${extra[0].payee} has exactly this amount and may not be on the statement.`)
  const edge = [
    ...cleared.filter((t) => diffDays(t.date, date) <= 3).map((t) => ({ t, moves: -effect(t) })),
    ...data.transactions.filter((t) => t.date > date && diffDays(date, t.date) <= 3).map((t) => ({ t, moves: effect(t) })),
  ].filter((x) => x.moves === difference)
  if (edge.length) add({ kind: 'timing', transactionIds: edge.map((x) => x.t.id) }, 'An entry near the statement date may belong to the other side of it.')

  if (account.kind === 'investment') {
    const wrong = new Set(quantityChecks(data, facts.filter((f) => f.date === date)).filter((c) => !c.matches).map((c) => c.fact.holdingId))
    for (const p of positions(data, date)) {
      const fact = facts.find((f) => f.holdingId === p.holding.id && f.date === date)
      if (fact?.value !== undefined ? Math.abs(fact.value - p.value) > 1 : p.shares && p.priceDate !== date) wrong.add(p.holding.id)
    }
    if (wrong.size) add({ kind: 'holdings', holdingIds: [...wrong] }, 'The shares or prices of some holdings differ from the statement, or there is no price for that day.')
  }

  const checks = data.balanceSnapshots.filter((s) => s.accountId === accountId && s.date < date && !s.id.startsWith('opening-')).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 24)
  const off = checks.map((s) => ({ s, difference: s.balance - balanceOn(data, accountId, s.date) }))
  const good = off.find((x) => !x.difference)
  if (good) add({ kind: 'since', date: good.s.date }, `Both agreed on ${fmtDate(good.s.date)}, so look for something missing or extra after that day.`)
  else if (off.some((x) => x.difference === difference) || !account.openingBalance) add({ kind: 'opening-balance' }, off.length ? 'The difference is the same on earlier dates, so the opening balance is probably wrong.' : 'The opening balance is zero and may never have been entered.')
  if (swapped(difference) && !causes.length) add({ kind: 'digits-swapped' }, 'The difference is typical of two digits being swapped in an amount.')
  if (!causes.length) add({ kind: 'missing-row', amount: difference, held: 0 }, `One or more entries that total ${money(difference)} may be missing.`)
  return done()
}

/** Every stated balance of an account against the ledger, newest first. */
export const reconcileAccount = (data: LedgerData, accountId: string, held?: HeldAmount[], facts?: HoldingFact[]): Reconciliation[] => {
  const own = { ...onlyAccount(data, accountId), balanceSnapshots: data.balanceSnapshots.filter((s) => s.accountId === accountId) }
  return own.balanceSnapshots.filter((s) => !s.id.startsWith('opening-')).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((s) => reconcileBalance(own, s, held, facts))
}

export interface BalanceConflict { date: ISODate; preferred: BalanceSnapshot; others: BalanceSnapshot[] }
const sourceOf = (s: BalanceSnapshot, batches: Map<string, ImportBatch>) => (s.source === 'user' ? 'manual' : (s.batchId ? batches.get(s.batchId)?.connectionId : undefined) ?? 'manual')

/** Days on which sources disagree. The account's primary source is preferred, then a statement, then a provider. */
export const balanceConflicts = (data: LedgerData, accountId: string): BalanceConflict[] => {
  const primary = data.accounts.find((a) => a.id === accountId)?.primarySource
  const batches = new Map(data.importBatches.map((b) => [b.id, b]))
  const days = new Map<ISODate, BalanceSnapshot[]>()
  for (const s of data.balanceSnapshots) if (s.accountId === accountId && !s.id.startsWith('opening-')) days.set(s.date, [...(days.get(s.date) ?? []), s])
  const rank = (s: BalanceSnapshot) => (primary && sourceOf(s, batches) === primary ? 0 : s.source === 'statement' ? 1 : s.source === 'provider' ? 2 : 3)
  return [...days].filter(([, list]) => new Set(list.map((s) => s.balance)).size > 1).sort(([a], [b]) => (a < b ? 1 : -1)).map(([date, list]) => {
    const [preferred, ...others] = [...list].sort((a, b) => rank(a) - rank(b))
    return { date, preferred, others }
  })
}

/** Whether shares that were put right change what an account held on a day. */
export const countsChanged = (before: LedgerData, after: LedgerData, { accountId, date }: Pick<StatedBalance, 'accountId' | 'date'>, moves: Settled[]): boolean => {
  const count = (d: LedgerData, id: string) => positions(d, date, accountId).find((p) => p.holding.id === id)?.quantity ?? '0'
  return moves.some((s) => s.accountId === accountId && count(before, s.holdingId) !== count(after, s.holdingId))
}
/** Whether everything held has a price of that very day, so that a stated total can be split into holdings and cash. */
export const pricedOn = (data: LedgerData, accountId: string, date: ISODate): boolean => positions(data, date, accountId).every((p) => !p.shares || p.priceDate === date)
/** What has to be added to the starting cash of an account for it to agree with the stated balance. */
export const startingCashError = (data: LedgerData, { accountId, date, balance }: Pick<StatedBalance, 'accountId' | 'date' | 'balance'>): Cents =>
  balance - balanceOn(onlyAccount(data, accountId), accountId, date)
