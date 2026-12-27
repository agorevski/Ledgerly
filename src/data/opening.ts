import { addDays } from '@/core/dates'
import { del, put, type Change } from '@/core/store'
import type { Account, BalanceSnapshot, Cents, ISODate, LedgerData, Transaction } from '@/core/types'
import { balanceAt, txEffect } from '@/engine'

/** `before` is missing for a new transaction and `after` for a deleted one. */
export interface TransactionChange { before?: Transaction; after?: Transaction }

/** Whether the known balance already counts the entries dated before it. */
export type OpeningChoice = 'included' | 'added'

interface Outcome { openingBalance: Cents; openingDate: ISODate; /** Balance today, or null when valuations decide it. */ today: Cents | null }

export interface OpeningPlan {
  account: Account
  /** The day whose starting balance is known. Entries on the day itself are added on top. */
  asOf: ISODate
  /** The known balance, without holdings. */
  known: Cents
  /** Entries in this change that are dated before `asOf`. Zero when entries only leave that period. */
  entries: number
  /** New entries dated on `asOf` itself. */
  sameDay: number
  /** 'included' can be applied without asking. Null means the user must choose. */
  automatic: 'included' | null
  /** Why the user must choose. */
  doubt?: 'zero' | 'in-use'
  outcomes: Record<OpeningChoice, Outcome>
}

/**
 * Remembers the known balance after the opening date has moved back, so that a later file for the time in between
 * is handled in the same way. It holds the balance at the end of the day before `asOf`.
 */
export const knownBalanceId = (accountId: string) => `opening-${accountId}`

const patched = (data: LedgerData, changes: TransactionChange[]): Transaction[] => {
  const gone = new Set(changes.flatMap((c) => [c.before?.id, c.after?.id]))
  return [...data.transactions.filter((t) => !gone.has(t.id)), ...changes.flatMap((c) => (c.after ? [c.after] : []))]
}

/**
 * An opening balance says what an account held at the start of its opening date, so it already reflects anything earlier.
 * For each account where these changes touch that earlier time, this works out both readings:
 * - `included`: the known balance stays, and the opening balance moves back in time without those entries.
 * - `added`: the opening balance was the amount before those entries, so they change today's balance.
 *
 * Automatic when the balance was entered for an account with nothing else in it, or was kept this way before. The user
 * must choose when the opening balance is zero, which may mean it was left blank, or when the account is already in use,
 * where the opening balance may be a historical starting figure. Other changes return nothing. Pure.
 */
export const planOpenings = (data: LedgerData, changes: TransactionChange[], today: ISODate): OpeningPlan[] => {
  const touched = new Set(changes.flatMap(({ before, after }) => [before?.accountId, before?.toAccountId, after?.accountId, after?.toAccountId]))
  const changed = new Set(changes.flatMap((c) => [c.before?.id, c.after?.id]))
  const plans: OpeningPlan[] = []
  let next: Transaction[] | undefined
  for (const account of data.accounts) {
    if (!touched.has(account.id)) continue
    const effect = (t: Transaction | undefined) => (t ? txEffect(t, account.id) : 0)
    const valued = account.kind === 'asset' && !!account.valuations?.length
    if (valued) continue
    const saved = data.balanceSnapshots.find((s) => s.id === knownBalanceId(account.id))
    // Moving the opening date past the remembered balance replaces it.
    const remembered = saved && addDays(saved.date, 1) > account.openingDate ? addDays(saved.date, 1) : null
    const asOf = remembered ?? account.openingDate
    const early = (t: Transaction | undefined) => (t && t.date < asOf ? effect(t) : 0)

    const added = changes.reduce((s, c) => s + early(c.after) - early(c.before), 0)
    const entering = changes.filter((c) => early(c.after) && (early(c.after) !== early(c.before) || c.after!.date < account.openingDate))
    if (remembered ? !added && !entering.length : !entering.some((c) => early(c.after) !== early(c.before))) continue

    next ??= patched(data, changes)
    const first = (rows: Transaction[]) => rows.reduce((m, t) => (t.date < m ? t.date : m), account.openingDate)
    const earlier = (rows: Transaction[]) => rows.reduce((s, t) => s + early(t), 0)
    const inUse = data.transactions.some((t) => !changed.has(t.id) && effect(t))
    // With a remembered balance the ledger already agrees with it, so only the change counts. Without one, every earlier
    // entry is part of the known balance, including any that an older version of the app wrongly added on top.
    const known = account.openingBalance + (remembered ? earlier(data.transactions) : 0)
    const kept = known - earlier(next)
    const openingDate = first(remembered ? entering.map((c) => c.after!) : next.filter((t) => early(t)))
    const now = balanceAt(data, account.id, today) + changes.reduce((s, c) => s
      + (c.after && c.after.date <= today ? effect(c.after) : 0) - (c.before && c.before.date <= today ? effect(c.before) : 0), 0)
    const doubt = remembered ? undefined : !account.openingBalance ? 'zero' as const : inUse ? 'in-use' as const : undefined
    plans.push({
      account, asOf, known, entries: entering.length,
      sameDay: changes.filter((c) => c.after?.date === asOf && !c.before && effect(c.after)).length,
      automatic: doubt ? null : 'included', ...(doubt ? { doubt } : {}),
      outcomes: {
        included: { openingBalance: kept, openingDate, today: now + kept - account.openingBalance },
        added: { openingBalance: account.openingBalance, openingDate, today: now },
      },
    })
  }
  return plans
}

/**
 * The rows to write in the same commit as the transactions. `choices` wins over what is automatic.
 * Throws when a needed choice is missing, so a balance can never change unnoticed.
 */
export const openingChanges = (
  data: LedgerData, transactions: TransactionChange[], plans: OpeningPlan[], choices: Partial<Record<string, OpeningChoice>> = {},
): Change[] => {
  if (!plans.length) return []
  const next: LedgerData = { ...data, transactions: patched(data, transactions) }
  const chosen = plans.map((plan) => {
    const choice = choices[plan.account.id] ?? plan.automatic
    if (!choice) throw new Error(`Choose what happens to the balance of ${plan.account.name}.`)
    const { openingBalance, openingDate } = plan.outcomes[choice]
    return { plan, choice, account: { ...plan.account, openingBalance, openingDate } }
  })
  const byId = new Map(chosen.map((c) => [c.account.id, c.account]))
  next.accounts = data.accounts.map((a) => byId.get(a.id) ?? a)
  return chosen.flatMap(({ plan, choice, account }): Change[] => {
    const id = knownBalanceId(account.id)
    const existing = data.balanceSnapshots.find((s) => s.id === id)
    const remember = choice === 'included' || (existing && addDays(existing.date, 1) === plan.asOf)
    const date = addDays(plan.asOf, -1)
    const snapshot: BalanceSnapshot = { id, accountId: account.id, date, balance: balanceAt(next, account.id, date), source: 'user' }
    return [put('accounts', account), ...(remember ? [put('balanceSnapshots', snapshot)] : existing ? [del('balanceSnapshots', id)] : [])]
  })
}

/**
 * For entries posted without a form, such as autopay, where nobody can be asked. A stated balance is kept;
 * a zero one may have been left blank, so entries count on top of it.
 */
export const unattendedOpenings = (data: LedgerData, transactions: Transaction[], today: ISODate): Change[] => {
  const changes = transactions.map((after) => ({ after }))
  const plans = planOpenings(data, changes, today)
  return openingChanges(data, changes, plans, Object.fromEntries(plans.map((p) => [p.account.id, p.doubt === 'zero' ? 'added' : 'included'])))
}
