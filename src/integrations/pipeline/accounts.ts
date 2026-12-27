import type { Account, AccountKind, LedgerData, SourceAccount } from '@/core/types'
import { txEffect } from '@/engine'
import type { SourceAccountInfo } from '@/integrations/core'
import { balanceDate } from './rows'
import { activityBucket, shareBucket, tradeBucket } from './securities'
import { merchantKey, securityKey, tidyText } from './text'
import type { AccountChoice, AccountSuggestion, ImportSource, IncomingBatch, PlannedAccount } from './types'

export const MANUAL = 'manual'
/** Files that do not name an account are filed under the account they were put into. */
const unnamed = (accountId: string) => 'account:' + accountId
const COLORS = ['#3b74d8', '#109c6c', '#d67b2a', '#8a5fd3', '#1b95a8', '#d4557d', '#b98d14', '#5b7fa6']
const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '').slice(-4)
const currencyOf = (a: Pick<Account, 'currency'>, data: LedgerData) => a.currency ?? data.settings.currency
const deposit = (k: AccountKind) => k === 'checking' || k === 'savings' || k === 'cash'

/** The only account of a batch also owns the rows that do not name one. */
export const accountKey = (batch: IncomingBatch, item: { account?: string }) => item.account ?? (batch.accounts.length === 1 ? batch.accounts[0].externalId : '')

/** Accounts this source account may be, best first. A suggestion is never applied without the user. */
export const suggestAccounts = (info: SourceAccountInfo, source: ImportSource, data: LedgerData, rows: Seen[] = []): AccountSuggestion[] => {
  const seen = new Set(rows.slice(0, 1000).flatMap((r) => r.key ?? (r.amount ? [r.date + '|' + r.amount] : [])))
  const hits = new Map<string, Set<string>>()
  const hit = (id: string | undefined, key: string) => {
    if (id && seen.has(key)) hits.set(id, (hits.get(id) ?? new Set()).add(key))
  }
  if (seen.size) for (const t of data.transactions) {
    hit(t.accountId, t.date + '|' + txEffect(t, t.accountId))
    if (t.toAccountId) hit(t.toAccountId, t.date + '|' + txEffect(t, t.toAccountId))
  }
  if (seen.size) {
    const holdings = new Map(data.holdings.map((h) => [h.id, h]))
    for (const a of data.activities) {
      hit(a.accountId, a.date + '|' + a.cash)
      if (a.quantity) hit(a.accountId, a.date + '|' + activityBucket(a, holdings.get(a.holdingId ?? '')))
    }
    for (const t of data.trades) hit(holdings.get(t.holdingId)?.accountId, t.date + '|' + tradeBucket(t, holdings.get(t.holdingId)))
    for (const h of data.holdings) for (const x of [h.symbol, h.name]) if (x) hit(h.accountId, heldKey(x))
    for (const b of data.balanceSnapshots) hit(b.accountId, statedKey(b.date, b.balance))
    for (const r of data.retirementDetails) hit(r.accountId, planKey(r))
  }
  const mask = digits(info.mask)
  const bank = merchantKey(info.institution?.name ?? source.institution?.name ?? '')
  return data.accounts.flatMap((a): AccountSuggestion[] => {
    if (a.archived) return []
    if (info.currency && info.currency !== currencyOf(a, data)) return []
    if (info.kind && info.kind !== a.kind && !(deposit(info.kind) && deposit(a.kind))) return []
    const linked = data.sourceAccounts.filter((s) => s.accountId === a.id)
    // One connection never lists the same account twice.
    if (source.connectionId !== MANUAL && linked.some((s) => s.connectionId === source.connectionId && s.externalId !== info.externalId)) return []
    const reasons: string[] = []
    let score = 0
    const add = (points: number, reason: string) => { score += points; reasons.push(reason) }
    const masks = [...linked.map((s) => digits(s.mask)), ...(/\d{4}/.test(a.name) ? [digits(a.name)] : [])].filter((m) => m.length >= 2)
    if (mask && masks.length) {
      if (masks.some((m) => m === mask || m.endsWith(mask) || mask.endsWith(m))) add(0.5, `The account number ends in ${mask}`)
      else return []
    }
    const names = [a.institution, ...linked.map((s) => s.name)].map(merchantKey).filter(Boolean)
    if (bank && names.some((n) => n.includes(bank) || bank.includes(n))) add(0.2, 'Same institution')
    if (info.kind === a.kind) add(0.15, 'Same type of account')
    if (info.name && merchantKey(info.name) === merchantKey(a.name)) add(0.25, 'Same name')
    const shared = seen.size ? (hits.get(a.id)?.size ?? 0) / seen.size : 0
    if (shared) add(Math.min(0.7, 0.2 + shared), `${hits.get(a.id)!.size} of the rows are already in this account`)
    return score >= 0.3 ? [{ accountId: a.id, score: Math.min(1, score), reasons }] : []
  }).sort((a, b) => b.score - a.score)
}

/** What a row can be recognised by, when the date and amount are not enough. */
interface Seen { date: string; amount?: number; key?: string }
const heldKey = (name: string) => 'held|' + name.trim().toUpperCase()
const statedKey = (date: string, balance: number) => `stated|${date}|${balance}`
const planKey = (r: { asOf: string; vestedBalance?: number; vestedRatio?: string }) => ['plan', r.asOf, r.vestedBalance, r.vestedRatio].join('|')

export interface Resolved { accounts: PlannedAccount[]; choices: Record<string, AccountChoice>; undecided: string[] }

/** Decides where the rows of each source account go. Existing links win; anything else needs the user's choice. */
export const resolveAccounts = (batch: IncomingBatch, source: ImportSource, data: LedgerData, given: Record<string, AccountChoice>, today: string, createId: () => string): Resolved => {
  const rows = new Map<string, Seen[]>(batch.accounts.map((a) => [a.externalId, []]))
  const invests = new Set<string>()
  const see = (item: { account?: string }, row: Seen) => {
    const key = accountKey(batch, item)
    const list = rows.get(key)
    if (list) list.push(row)
    else rows.set(key, [row])
    return key
  }
  for (const t of batch.transactions) see(t, t)
  for (const a of batch.activities) invests.add(see(a, { date: a.date, amount: a.cash, ...(a.quantity && a.security ? { key: a.date + '|' + shareBucket(securityKey(a.security), a.quantity, a.cash) } : {}) }))
  for (const h of batch.holdings) invests.add(see(h, { date: h.date, ...(h.security.kind === 'cash' ? {} : { key: heldKey(h.security.symbol || h.security.name) }) }))
  for (const r of batch.retirement) invests.add(see(r, { date: r.asOf, key: planKey(r) }))
  for (const b of batch.balances) see(b, { date: b.date, key: statedKey(balanceDate(b), b.balance) })

  const infos = new Map(batch.accounts.map((a) => [a.externalId, a]))
  const choices: Record<string, AccountChoice> = {}
  const undecided: string[] = []
  const fresh = new Map<string, Account>()
  const accounts = [...rows].map(([key, list]): PlannedAccount => {
    const info: SourceAccountInfo = infos.get(key) ?? { externalId: key, name: key }
    const warnings: string[] = []
    const link = key ? data.sourceAccounts.find((s) => s.connectionId === source.connectionId && s.externalId === key) : undefined
    const linkedTo = link?.accountId ? data.accounts.find((a) => a.id === link.accountId) : undefined
    const kind = info.kind ?? (invests.has(key) || source.institution?.kind === 'brokerage' || source.institution?.kind === 'retirement' ? 'investment' as const : source.institution?.kind === 'card' ? 'credit' as const : undefined)
    const suggestions = linkedTo ? [] : suggestAccounts({ ...info, kind }, source, data, list)
    let choice = given[key]
    if (choice && 'use' in choice && !data.accounts.some((a) => a.id === (choice as { use: string }).use)) choice = undefined as unknown as AccountChoice
    const [best, second] = suggestions
    const state: PlannedAccount['state'] = choice ? ('ignore' in choice ? 'ignored' : 'create' in choice ? 'new' : linkedTo?.id === choice.use ? 'linked' : 'chosen')
      : linkedTo ? 'linked' : best && best.score >= 0.5 && best.score - (second?.score ?? 0) >= 0.15 ? 'suggested' : 'undecided'
    if (choice && 'create' in choice) {
      const c = choice.create
      const id = c.id ?? createId()
      const name = tidyText(c.name ?? info.name, 100) || 'Imported account'
      const currency = c.currency ?? info.currency
      const bank = c.institution ?? info.institution?.name ?? source.institution?.name ?? ''
      const account: Account = {
        ...c, id, name, kind: c.kind, institution: bank, color: c.color ?? COLORS[(data.accounts.length + fresh.size) % COLORS.length],
        openingBalance: c.openingBalance ?? 0, openingDate: c.openingDate ?? today, archived: false,
        order: c.order ?? Math.max(-1, ...data.accounts.map((a) => a.order)) + 1 + fresh.size,
        ...(currency && currency !== data.settings.currency ? { currency } : {}),
        ...(info.creditLimit !== undefined && c.creditLimit === undefined ? { creditLimit: info.creditLimit } : {}),
        ...(source.connectionId !== MANUAL && !c.primarySource ? { primarySource: source.connectionId } : {}),
      }
      if (account.currency) warnings.push(`This account is in ${account.currency}. Totals across accounts do not convert currencies.`)
      fresh.set(key, account)
      choice = { create: { ...c, id } }
    }
    if (choice) choices[key] = choice
    const account = fresh.get(key)
    const accountId = account?.id ?? (choice && 'use' in choice ? choice.use : state === 'linked' ? linkedTo!.id : state === 'suggested' ? best.accountId : undefined)
    if (list.length && (state === 'suggested' || state === 'undecided')) undecided.push(key)
    const target = account ?? data.accounts.find((a) => a.id === accountId)
    if (target && info.kind && info.kind !== target.kind) warnings.push(`The source calls this a ${info.kind} account, but ${target.name} is a ${target.kind} account.`)
    if (linkedTo && accountId && accountId !== linkedTo.id) warnings.push(`This source fed ${linkedTo.name} before. Rows already imported there stay there.`)
    const externalId = key || (accountId ? unnamed(accountId) : '')
    const known = link ?? (externalId ? data.sourceAccounts.find((s) => s.connectionId === source.connectionId && s.externalId === externalId) : undefined)
    const from: SourceAccount | undefined = externalId ? {
      ...(known ?? { id: createId(), connectionId: source.connectionId, externalId, lastSeenAt: 0 }),
      name: tidyText(info.name, 100) || known?.name || target?.name || 'Account',
      ...(info.mask ? { mask: info.mask } : {}), ...(info.kind ? { kind: info.kind } : {}), ...(info.currency ? { currency: info.currency } : {}), ...(info.owner ? { owner: info.owner } : {}),
      ...(accountId ? { accountId } : {}),
    } : undefined
    if (!key && from && target) from.name = target.name
    return { key, info: { ...info, ...(kind ? { kind } : {}) }, rows: list.length, state, suggestions, warnings, ...(accountId ? { accountId } : {}), ...(account ? { account } : {}), ...(from ? { source: from } : {}) }
  })
  return { accounts, choices, undecided }
}
