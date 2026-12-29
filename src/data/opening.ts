import { addDays, fmtDate } from '@/core/dates'
import { del, put, type Change } from '@/core/ledger'
import type { Account, Activity, BalanceSnapshot, Cents, ISODate, LedgerData, Transaction } from '@/core/types'
import { balanceAt, knownBalanceId, txEffect } from '@/engine'

/** `before` is missing for a new transaction and `after` for a deleted one. */
export interface TransactionChange { before?: Transaction; after?: Transaction }
/** Investment activity moves an account's cash in the same way. */
export type Moved = Transaction | Activity
export interface EntryChange { before?: Moved; after?: Moved }
const isActivity = (e: Moved): e is Activity => 'cash' in e
/** Signed change an entry makes to an account's cash. */
export const entryEffect = (e: Moved, accountId: string): Cents => (isActivity(e) ? (e.accountId === accountId ? e.cash : 0) : txEffect(e, accountId))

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
  /** Why the user must choose. 'holdings': imported positions may already be part of the known balance. */
  doubt?: 'zero' | 'in-use' | 'holdings'
  outcomes: Record<OpeningChoice, Outcome>
}

/**
 * Remembers the known balance after the opening date has moved back, so that a later file for the time in between
 * is handled in the same way. It holds the balance at the end of the day before `asOf`.
 */
export { knownBalanceId }

const patched = (data: LedgerData, changes: EntryChange[]): LedgerData => {
  const gone = new Set(changes.flatMap((c) => [c.before?.id, c.after?.id]))
  const added = changes.flatMap((c) => (c.after ? [c.after] : []))
  const activities = added.filter(isActivity)
  return {
    ...data, transactions: [...data.transactions.filter((t) => !gone.has(t.id)), ...added.filter((e): e is Transaction => !isActivity(e))],
    activities: activities.length || data.activities.some((a) => gone.has(a.id)) ? [...data.activities.filter((a) => !gone.has(a.id)), ...activities] : data.activities,
  }
}
const entriesOf = (data: LedgerData): Moved[] => (data.activities.length ? [...data.transactions, ...data.activities] : data.transactions)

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
export const planOpenings = (data: LedgerData, changes: EntryChange[], today: ISODate): OpeningPlan[] => {
  const touched = new Set(changes.flatMap(({ before, after }) => [before, after].flatMap((e) => (!e ? [] : isActivity(e) ? [e.accountId] : [e.accountId, e.toAccountId]))))
  const changed = new Set(changes.flatMap((c) => [c.before?.id, c.after?.id]))
  const plans: OpeningPlan[] = []
  let next: Moved[] | undefined
  for (const account of data.accounts) {
    if (!touched.has(account.id)) continue
    const effect = (t: Moved | undefined) => (t ? entryEffect(t, account.id) : 0)
    const valued = account.kind === 'asset' && !!account.valuations?.length
    if (valued) continue
    const saved = data.balanceSnapshots.find((s) => s.id === knownBalanceId(account.id))
    // Moving the opening date past the remembered balance replaces it.
    const remembered = saved && addDays(saved.date, 1) >= account.openingDate ? addDays(saved.date, 1) : null
    const asOf = remembered ?? account.openingDate
    const early = (t: Moved | undefined) => (t && t.date < asOf ? effect(t) : 0)

    const added = changes.reduce((s, c) => s + early(c.after) - early(c.before), 0)
    const entering = changes.filter((c) => early(c.after) && (early(c.after) !== early(c.before) || c.after!.date < account.openingDate))
    if (remembered ? !added && !entering.length : !entering.some((c) => early(c.after) !== early(c.before))) continue

    next ??= entriesOf(patched(data, changes))
    const first = (rows: Moved[]) => rows.reduce((m, t) => (t.date < m ? t.date : m), account.openingDate)
    const earlier = (rows: Moved[]) => rows.reduce((s, t) => s + early(t), 0)
    const inUse = entriesOf(data).some((t) => !changed.has(t.id) && effect(t))
    // With a remembered balance the ledger already agrees with it, so only the change counts. Without one, every earlier
    // entry is part of the known balance, including any that an older version of the app wrongly added on top.
    const known = account.openingBalance + (remembered ? earlier(entriesOf(data)) : 0)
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
  data: LedgerData, transactions: EntryChange[], plans: OpeningPlan[], choices: Partial<Record<string, OpeningChoice>> = {},
): Change[] => {
  if (!plans.length) return []
  const next: LedgerData = patched(data, transactions)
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

export type OpeningChoices = Partial<Record<string, OpeningChoice>>
export const openingChoice = (p: OpeningPlan, choices: OpeningChoices = {}): OpeningChoice | null => choices[p.account.id] ?? p.automatic
export const undecided = (plans: OpeningPlan[], choices: OpeningChoices) => plans.some((p) => !openingChoice(p, choices))

/** What happened, without amounts, so that it can be shown in a toast while amounts are hidden. */
export const openingResult = (plans: OpeningPlan[], choices: OpeningChoices = {}): string[] =>
  plans.map((p) => {
    const choice = openingChoice(p, choices)
    const { openingDate } = p.outcomes[choice ?? 'included']
    return choice === 'added'
      ? `The balance of ${p.account.name} changed to count the earlier ${p.entries === 1 ? 'entry' : 'entries'}.`
      : `${p.account.name} keeps its known balance for ${fmtDate(p.asOf)}, so its opening balance on ${fmtDate(openingDate)} was adjusted.`
  })

/** Toasts have no final full stop. */
export const sentences = (first: string, rest: string[]) => [first, ...rest.map((r) => r.replace(/\.$/, ''))].join('. ')
