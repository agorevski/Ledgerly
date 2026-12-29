import { addDays, diffDays } from '@/core/dates'
import { newId } from '@/core/store'
import type { Account, Activity, BalanceSnapshot, Holding, ISODate, SourceRecord, Transaction } from '@/core/types'
import { dec, isKnownBalance, txEffect } from '@/engine'
import type { SourceActivity, SourceBalance, SourceBatch, SourceSecurity, SourceTransaction } from '@/integrations/core'
import { accountKey, resolveAccounts } from './accounts'
import { createClassifier, forMatching, PAYMENT_WORDS, recognise, TRANSFER_WORDS } from './classify'
import { matchRows, type Existing, type Incoming, type Match } from './dedupe'
import { same } from './equal'
import { KnownRows, push, undecided } from './known'
import {
  activityProblem, asActivity, balanceDate, buildActivity, buildTransaction, isCents, directionDoubt, isDate, messageOf, problemOf, valuesOf,
} from './rows'
import { activityBucket, findHolding, holdingKey, impliedCash, likeBucket, shareBucket, tradeBucket } from './securities'
import { bodyOf, exactText, INVALID, securityKey, transactionBody } from './text'
import { isPosition } from './positions'
import { pairSides, WINDOW, type Side } from './transfers'
import type { AppliedActivity, AppliedTransaction, ImportPlan, PlanInput, PlanItem, PlannedAccount, Reason, SourceValues, Target } from './types'

export interface Progress { step: 'checking' | 'comparing' | 'classifying' | 'saving'; done: number; total: number }
type Steps<T> = Generator<Progress, T>
const EVERY = 500
const FUTURE = 7
/** A correction in a file is about recent entries. Older ones with the same reference may only share the number. */
const FAR = 45

const PLAIN: Partial<Record<PlanItem['kind'], string>> = { holding: 'h', balance: 'b', retirement: 'r' }
export const activityBody = (a: SourceActivity) =>
  [a.date, 'a', shareBucket(securityKey(a.security), a.quantity, a.cash), a.kind, a.cash ?? '', exactText(a.description ?? '')].join('|')

/** Rows the user has not touched since the pipeline wrote them. Rows from elsewhere have nothing to compare with. */
export const isUntouched = (known: KnownRows, row: Transaction | Activity) => {
  const applied = known.applied<AppliedTransaction | AppliedActivity>(row.id)
  return !!applied?.row && same(applied.row, row)
}

export const movesMoney = (t: { payee?: string; description: string; memo?: string }, account: Account | undefined, amount: number, classification?: string) => {
  const text = [t.payee, t.description, t.memo].map(forMatching).join(' ')
  return classification === 'transfer' || classification === 'loan-payment' || classification === 'investment' || classification === 'contribution' || classification === 'distribution' || TRANSFER_WORDS.test(text)
    || (PAYMENT_WORDS.test(text) && (/\b(card|crd|cc|loan|mortgage)\b/i.test(text) || ((account?.kind === 'credit' || account?.kind === 'loan') && amount > 0)))
}

/**
 * Versions before the pipeline gave each imported row an `importId`: this key followed by `|` and a number for equal rows.
 * Only rows saved then have one, and a file row still finds such a row by it.
 */
const legacyKey = (accountId: string, t: Pick<SourceTransaction, 'externalId' | 'date' | 'amount' | 'description'>) =>
  t.externalId ? `fit|${accountId}|${t.externalId}|${t.amount}` : `row|${accountId}|${t.date}|${t.amount}|${t.description.toLowerCase().replace(/\s+/g, ' ').trim()}`
const legacyOf = (importId: string) => importId.slice(0, importId.lastIndexOf('|'))

/** Accounts report a current balance without a list of balances. It becomes one, dated today, for synchronised sources. */
const withBalances = (batch: SourceBatch, sync: boolean, today: string): SourceBatch => {
  if (!sync) return batch
  const missing = batch.accounts.filter((a) => a.balance !== undefined && !batch.balances.some((b) => b.account === a.externalId && b.role !== 'opening'))
  return missing.length ? {
    ...batch,
    balances: [...batch.balances, ...missing.map((a): SourceBalance => ({
      account: a.externalId, date: today, balance: a.balance!, role: 'current', ...(a.available !== undefined ? { available: a.available } : {}),
      ...(a.currency ? { currency: a.currency } : {}), original: { balance: a.balance, available: a.available },
    }))],
  } : batch
}

/**
 * Works out what an import would do, without changing anything: checks and normalises each row, matches accounts,
 * finds duplicates, classifies new rows and pairs transfers. The wizard shows the result and collects decisions.
 */
export function* planSteps(input: PlanInput): Steps<ImportPlan> {
  const { source, data, today, createId = newId } = input
  const sync = source.kind === 'sync'
  const batch = withBalances(input.batch, sync, today)
  const total = batch.transactions.length + batch.activities.length
  const resolved = resolveAccounts(batch, source, data, input.choices ?? {}, today, createId)
  const planned = new Map(resolved.accounts.map((a) => [a.key, a]))
  const accounts = new Map<string, Account>([...data.accounts, ...resolved.accounts.flatMap((a) => (a.account ? [a.account] : []))].map((a) => [a.id, a]))
  const known = new KnownRows(input.known, data.importBatches, undecided(input.known, source))
  const warnings = [...batch.warnings]

  const transactions = new Map(data.transactions.map((t) => [t.id, t]))
  const activities = new Map(data.activities.map((a) => [a.id, a]))
  const trades = new Map(data.trades.map((t) => [t.id, t]))
  const holdings = new Map(data.holdings.map((h) => [h.id, h]))
  const find = (id: string): Target | undefined =>
    transactions.has(id) ? { table: 'transactions', id } : activities.has(id) ? { table: 'activities', id } : trades.has(id) ? { table: 'trades', id } : undefined

  const items: PlanItem[] = []
  const byKey = new Map<string, PlanItem>()
  const addItem = (i: PlanItem) => { items.push(i); byKey.set(i.key, i); return i }
  const flag = (item: PlanItem, action: PlanItem['action'], reason?: Reason, message?: string) => {
    item.action = action
    delete item.reason
    delete item.message
    if (reason) Object.assign(item, { reason, message: message ?? messageOf(reason) })
  }
  const base = (kind: PlanItem['kind'], index: number, row: { account?: string; warnings?: string[] }, body: string): { item: PlanItem; place?: PlannedAccount; account?: Account } => {
    const key = accountKey(batch, row)
    const place = planned.get(key)
    const account = place?.accountId ? accounts.get(place.accountId) : undefined
    const item = addItem({
      key: `${kind}:${index}`, kind, index, accountKey: key, action: 'create', fingerprint: `${place?.source?.id ?? ''}|${body}`,
      ...(account ? { accountId: account.id } : {}), ...(row.warnings?.length ? { warnings: row.warnings } : {}),
    })
    if (place?.state === 'ignored') flag(item, 'review', 'ignored-account')
    else if (!account) flag(item, 'review', 'ignored-account', 'Choose an account for this row.')
    return { item, place, account }
  }
  const invalid = (item: PlanItem, message: string, reason: Reason = 'invalid') => {
    flag(item, 'reject', reason, message)
    item.fingerprint = INVALID + item.fingerprint
  }
  const wrongCurrency = (account: Account, currency: string | undefined) => {
    const own = account.currency ?? data.settings.currency
    return currency && currency !== own ? `This is in ${currency}, but ${account.name} is in ${own}. Amounts are not converted.` : null
  }
  const found = new Map<string, Holding | undefined>()
  const holdingOf = (s: SourceSecurity, accountId: string) => {
    const key = JSON.stringify([accountId, s.symbol, s.cusip, s.isin, s.name])
    if (!found.has(key)) found.set(key, findHolding(s, accountId, data.holdings, data.securities))
    return found.get(key)
  }
  const doubtful = (row: { confidence?: number }) => row.confidence !== undefined && row.confidence < 1

  /* Checking and normalising */
  const values = new Map<string, SourceValues>()
  const incoming = new Map<string, Incoming[]>()
  let done = 0
  for (const [index, t] of batch.transactions.entries()) {
    if (++done % EVERY === 0) yield { step: 'checking', done, total }
    const problem = problemOf(t)
    const { item, place, account } = base('transaction', index, t, problem ? '' : transactionBody(t.date, t.amount || 0, t.description))
    if (problem) { invalid(item, problem); continue }
    if (item.action !== 'create' || !account || !place) continue
    const money = wrongCurrency(account, t.currency)
    if (money) { invalid(item, money, 'currency'); continue }
    if (account.kind === 'asset') { invalid(item, messageOf('wrong-account'), 'wrong-account'); continue }
    const v = valuesOf(t)
    values.set(item.key, v)
    push(incoming, account.id, {
      key: item.key, sourceId: place.source!.id, date: t.date, bucket: 'cash|' + v.amount, text: v.payee, body: bodyOf(item.fingerprint), pending: !!t.pending, amount: v.amount, values: v,
      movesMoney: movesMoney({ ...t, payee: v.payee }, account, v.amount) || !!t.transferAccount, ...(t.externalId ? { externalId: t.externalId } : {}), ...(t.replaces ? { replaces: t.replaces } : {}),
      ...(sync ? {} : { legacy: legacyKey(account.id, { ...t, amount: v.amount }) }),
    })
  }
  for (const [index, a] of batch.activities.entries()) {
    if (++done % EVERY === 0) yield { step: 'checking', done, total }
    const problem = activityProblem(a)
    const { item, place, account } = base('activity', index, a, problem ? '' : activityBody(a))
    if (problem) { invalid(item, problem); continue }
    if (item.action !== 'create' || !account || !place) continue
    if (account.kind !== 'investment' && (a.security || !a.cash)) { invalid(item, `${messageOf('wrong-account')} Choose an investment account.`, 'wrong-account'); continue }
    const holding = a.security && holdingOf(a.security, account.id)
    push(incoming, account.id, {
      key: item.key, sourceId: place.source!.id, date: a.date, ...(a.security && a.security.kind !== 'cash' ? { holdingId: holding?.id ?? '' } : {}), bucket: likeBucket(holding ? holdingKey(holding) : securityKey(a.security), a.quantity, a.cash), text: a.description ?? '',
      body: bodyOf(item.fingerprint), pending: false, movesMoney: /^(transfer|contribution|distribution)/.test(a.kind), ...(a.externalId ? { externalId: a.externalId } : {}),
      ...(a.cash ? { amount: a.cash } : {}),
    })
  }

  /* Rows the source withdrew */
  const mine = new Set(resolved.accounts.flatMap((a) => (a.source ? [a.source.id] : [])).concat(data.sourceAccounts.filter((s) => s.connectionId === source.connectionId).map((s) => s.id)))
  const replaced = new Set(batch.transactions.flatMap((t) => (t.replaces ? [t.replaces] : [])))
  const again = new Set([...batch.transactions, ...batch.activities].flatMap((t) => (t.externalId === undefined ? [] : [t.externalId, `${accountKey(batch, t)}|${t.externalId}`])))
  const leaving = new Set<string>()
  const rowOf = (r: SourceRecord | undefined) => (r?.targetId ? transactions.get(r.targetId) ?? activities.get(r.targetId) : undefined)
  const withdraw = (index: number, id: string) => {
    const from = batch.removedAccounts?.[index]
    if (again.has(from === undefined ? id : `${from}|${id}`)) return
    // The numbers of one bank say nothing about the rows of another.
    const scope = from !== undefined ? [planned.get(from)?.source?.id] : sync ? [...mine] : resolved.accounts.map((a) => a.source?.id)
    const records = scope.flatMap((s) => (s ? known.byId.get(`${s}|${id}`) ?? [] : []))
    const record = records.findLast((r) => rowOf(r)) ?? records.at(-1)
    const row = rowOf(record)
    const held = records.findLast((r) => r.outcome === 'review')
    const place = record && resolved.accounts.find((a) => a.source?.id === record.sourceAccountId)
    const item = addItem({
      key: `removal:${index}`, kind: 'removal', index, accountKey: place?.key ?? '', action: 'remove',
      fingerprint: record?.fingerprint ?? `|removed|${id}`, ...(row ? { accountId: row.accountId, target: find(row.id)! } : {}),
    })
    if (held) item.heldBy = held.id
    if (!record || !row) { flag(item, 'duplicate', record && !held ? 'deleted' : 'unknown-id'); item.repeat = true; return }
    // The posted form took over the pending entry, so withdrawing the pending one changes nothing.
    if (sync && known.byTarget.get(row.id)!.findLast((r) => r.sourceAccountId === record.sourceAccountId && r.externalId !== undefined && r.outcome !== 'review')?.externalId !== id) { flag(item, 'duplicate', 'superseded'); delete item.target; item.repeat = true; return }
    const near = incoming.get(row.accountId)?.reduce((m, r) => (r.date < m ? r.date : m), '9999')
    const others = known.byTarget.get(row.id)!.some((r) => r.sourceAccountId !== record.sourceAccountId && r.outcome !== 'review')
    if ('status' in row && row.status === 'reconciled') flag(item, 'review', 'reconciled')
    else if (!sync && (new Set(records.flatMap((r) => rowOf(r)?.id ?? [])).size > 1 || (near && near < '9999' && diffDays(row.date, near) > FAR))) flag(item, 'review', 'repeated-id', 'This file may use the reference for another entry.')
    else if (!known.byTarget.get(row.id)!.some((r) => r.outcome === 'created')) flag(item, 'review', 'linked', 'The source only confirmed an entry you already had, so it was not removed.')
    else if (others || ('type' in row && row.type === 'transfer')) flag(item, 'review', 'linked')
    else if (!isUntouched(known, row)) flag(item, 'review', 'edited')
    else leaving.add(row.id)
  }
  for (const [index, id] of batch.removed.entries()) if (!replaced.has(id)) withdraw(index, id)

  /* Duplicates, one account at a time */
  const existing = new Map<string, Existing[]>([...incoming.keys()].map((id) => [id, []]))
  const sources = new Map<string, Set<string>>()
  for (const s of [...data.sourceAccounts, ...resolved.accounts.flatMap((a) => (a.source ? [a.source] : []))]) {
    if (!s.accountId) continue
    const set = sources.get(s.accountId) ?? new Set<string>()
    sources.set(s.accountId, set.add(s.id))
  }
  const unconfirmed = (t: Transaction, accountId: string) =>
    t.type === 'transfer' && !known.byTarget.get(t.id)?.some((r) => r.outcome !== 'review' && sources.get(accountId)?.has(r.sourceAccountId ?? ''))
  if (existing.size) {
    let n = 0
    for (const t of data.transactions) {
      if (++n % 5000 === 0) yield { step: 'comparing', done: 0, total }
      for (const id of t.toAccountId && t.toAccountId !== t.accountId ? [t.accountId, t.toAccountId] : [t.accountId]) {
        const list = existing.get(id)
        if (!list) continue
        const amount = txEffect(t, id)
        // A transfer shows the outgoing side. The sources of this account may have given another day and name.
        const side = t.type === 'transfer' ? known.byTarget.get(t.id)?.findLast((r) => r.outcome !== 'review' && sources.get(id)?.has(r.sourceAccountId ?? '') && 'payee' in ((r.applied as AppliedTransaction | undefined)?.source ?? {})) : undefined
        const { date, payee } = (side?.applied as AppliedTransaction | undefined)?.source ?? t
        const legacy = t.importId && !known.byTarget.has(t.id) ? legacyOf(t.importId) : undefined
        list.push({
          table: 'transactions', id: t.id, date, bucket: 'cash|' + amount, text: payee, pending: t.status === 'pending', amount, openTransfer: unconfirmed(t, id),
          ...(known.byTarget.has(t.id) ? {} : { body: transactionBody(t.date, amount, t.payee) }), ...(legacy ? { legacy } : {}),
        })
      }
    }
    // Shares taken from a statement are not an entry of their own. They give way when the real ones arrive.
    for (const a of data.activities) if (!isPosition(a.id)) existing.get(a.accountId)?.push({ table: 'activities', id: a.id, date: a.date, bucket: activityBucket(a, a.holdingId ? holdings.get(a.holdingId) : undefined), text: a.description ?? '', pending: false, openTransfer: false })
    for (const t of data.trades) {
      const h = holdings.get(t.holdingId)
      if (h && !activities.has(t.id)) existing.get(h.accountId)?.push({ table: 'trades', id: t.id, date: t.date, bucket: tradeBucket(t, h), text: '', pending: false, openTransfer: false })
    }
  }
  const matches = new Map<string, Match>()
  done = 0
  for (const [accountId, rows] of incoming) {
    const run = matchRows(rows, { known, find, existing: existing.get(accountId)!, sources: sources.get(accountId) ?? new Set(), trustIds: sync, leaving })
    let step = run.next()
    while (!step.done) { yield { step: 'comparing', done: Math.min(total, (done += 250)), total }; step = run.next() }
    for (const [key, m] of step.value) matches.set(key, m)
  }
  // A pending row whose posted form did not take its place is still withdrawn.
  if (replaced.size) {
    const claimed = new Set([...matches.values()].flatMap((m) => [m.outdated?.externalId, m.state === 'known' && m.reason === 'pending-posted' ? m.record?.externalId : undefined]))
    for (const [index, id] of batch.removed.entries()) if (replaced.has(id) && !claimed.has(id)) withdraw(index, id)
  }

  /* Classifying, and building the rows to be written */
  const corrections = new Set<string>()
  for (const [id, records] of known.byTarget) {
    const t = transactions.get(id)
    if (!t?.categoryId || !records.length) continue
    const applied = known.applied<AppliedTransaction>(id)
    if (applied?.row && 'tags' in applied.row && (applied.row.categoryId !== t.categoryId || applied.chosen?.includes('categoryId'))) corrections.add(id)
  }
  const classifier = createClassifier(data, corrections)
  const named = (t: SourceTransaction, from: Account) => {
    const name = t.transferAccount?.trim().toLowerCase()
    if (!name) return undefined
    const tail = name.replace(/\D/g, '').slice(-4)
    const hit = [...accounts.values()].find((a) => a.id !== from.id && a.name.trim().toLowerCase() === name)?.id
      ?? resolved.accounts.find((a) => a.accountId && a.accountId !== from.id && (a.key.toLowerCase() === name || (tail.length === 4 && a.info.mask?.endsWith(tail))))?.accountId
      ?? data.sourceAccounts.find((s) => s.accountId && s.accountId !== from.id && (s.name.toLowerCase() === name || (tail.length === 4 && s.mask?.endsWith(tail))))?.accountId
    return hit && accounts.has(hit) ? hit : undefined
  }
  /* A pending entry whose amount the user fixed, by splitting or reconciling it, cannot take the place of one row of several */
  const partial = new Map<string, Target>()
  if (sync) {
    const postings = new Map<string, { key: string; amount: number; externalId?: string }[]>()
    for (const item of items) if (item.kind === 'transaction' && batch.transactions[item.index].replaces !== undefined && values.has(item.key)) {
      const { replaces, externalId } = batch.transactions[item.index]
      push(postings, `${planned.get(item.accountKey)?.source?.id}|${replaces}`, { key: item.key, amount: values.get(item.key)!.amount, ...(externalId === undefined ? {} : { externalId }) })
    }
    for (const [id, rows] of postings) {
      const pending = known.byId.get(id)?.at(-1)
      const t = transactions.get(pending?.targetId ?? '')
      if (!pending || !t || !(t.status === 'reconciled' || t.splits?.length)) continue
      const [sourceId, own] = [pending.sourceAccountId, pending.externalId]
      const isNew = rows.filter((r) => !known.byId.has(`${sourceId}|${r.externalId}`))
      const before = known.byTarget.get(t.id)!.some((r) => r.sourceAccountId === sourceId && r.externalId !== undefined && r.externalId !== own && r.outcome !== 'review')
      if (before || isNew.some((r) => r.amount !== txEffect(t, t.accountId))) for (const r of isNew) partial.set(r.key, { table: 'transactions', id: t.id })
    }
  }
  const sides: Side[] = []
  done = 0
  for (const item of items) {
    if (item.kind !== 'transaction' && item.kind !== 'activity') continue
    if (++done % EVERY === 0) yield { step: 'classifying', done, total }
    const match = matches.get(item.key)
    if (!match) continue
    const account = accounts.get(item.accountId!)!
    const row = item.kind === 'transaction' ? batch.transactions[item.index] : batch.activities[item.index]
    if (match.outdated) item.heldBy = match.outdated.id
    if (match.state === 'known') {
      if (match.target) item.target = match.target
      flag(item, 'duplicate', match.reason)
      const { record, target } = match
      if (match.reason === 'waiting' && record) item.heldBy = record.id
      item.repeat = match.reason === 'waiting' || match.reason === 'declined' || (!!record && record.externalId === row.externalId && record.fingerprint === item.fingerprint)
      if (record && target && record.sourceAccountId === item.fingerprint.slice(0, item.fingerprint.indexOf('|')) && changed(item, record, target)) {
        flag(item, 'update', match.reason, match.reason === 'pending-posted' ? 'The pending entry has posted.' : 'The source changed this entry.')
        item.repeat = false
        item.recordId = record.id
      }
      if (item.action === 'duplicate') continue
    } else if (match.state === 'match') {
      item.target = match.target
      flag(item, 'match', match.reason)
    } else if (match.state === 'review') {
      item.candidates = match.candidates
      flag(item, 'review', match.reason)
    }
    if (item.kind === 'transaction') draftTransaction(item, row as SourceTransaction, account)
    else draftActivity(item, row as SourceActivity, account)
    const whole = partial.get(item.key)
    if (whole) {
      flag(item, 'review', 'amount-changed', 'A pending entry that you split or reconciled has posted with another amount, or as several entries. Choose what to keep.')
      item.candidates = [{ ...whole, score: 0.6, gap: Math.abs(diffDays(transactions.get(whole.id)!.date, row.date)), similar: true }]
      delete item.recordId
    }
    if (doubtful(row) && item.action !== 'review') flag(item, 'review', 'uncertain', row.warnings?.[0])
    const foreign = item.kind === 'activity' ? wrongCurrency(account, row.currency ?? (row as SourceActivity).security?.currency) : null
    if (foreign) flag(item, 'review', 'currency', `${foreign} Enter the amount in the currency of the account to import it.`)
    if (item.action === 'create' && row.date > addDays(today, FUTURE)) flag(item, 'review', 'future')
    if (item.action === 'create' && item.draft) {
      const side = sideOf(item, account, row)
      if (side) sides.push(side)
    }
  }

  function changed(item: PlanItem, record: SourceRecord, target: Target): boolean {
    if (item.kind === 'transaction' && target.table !== 'trades') {
      const before = (record.applied as AppliedTransaction | undefined)?.source ?? known.applied<AppliedTransaction>(target.id, record.sourceAccountId)?.source
      return !!before && !same(before, values.get(item.key)!)
    }
    if (item.kind !== 'activity' || target.table === 'trades') return false
    const before = (record.applied as AppliedActivity | undefined)?.source ?? known.applied<AppliedActivity>(target.id, record.sourceAccountId)?.source
    const a = batch.activities[item.index]
    return !!before && !same(before, activityValues(a, a.cash ?? impliedCash(a) ?? (before as Activity).cash))
  }
  function draftTransaction(item: PlanItem, t: SourceTransaction, account: Account) {
    const v = values.get(item.key)!
    const subject = { payee: v.payee, description: t.description, memo: v.memo, amount: v.amount, accountId: account.id, accountKind: account.kind, category: t.category }
    const kind = account.kind === 'investment' ? asActivity(v, recognise(subject)?.classification) : undefined
    if (kind) {
      item.draft = { table: 'activities', row: buildActivity({ kind, date: v.date, cash: v.amount, description: [v.payee, v.memo].filter(Boolean).join(' · '), original: null }, account.id, v.amount, undefined, createId()) }
      return
    }
    const to = named(t, account)
    const c = to ? {} : classifier.classify(subject)
    const row = buildTransaction(t, v, account, c, classifier, createId, to)
    item.draft = { table: 'transactions', row }
    if (to) item.transfer = { state: 'certain', accountId: to, others: 0 }
    if (c.source && row.categoryId) item.categorySource = c.source
    if (c.classification) item.classification = c.classification
  }
  function draftActivity(item: PlanItem, a: SourceActivity, account: Account) {
    if (account.kind !== 'investment') {
      const t: SourceTransaction = { date: a.date, amount: a.cash!, description: a.description, original: a.original, ...(a.externalId ? { externalId: a.externalId } : {}) }
      values.set(item.key, valuesOf(t))
      return draftTransaction(item, t, account)
    }
    const holding = a.security && a.security.kind !== 'cash' ? holdingOf(a.security, account.id) : undefined
    const implied = a.cash ?? impliedCash(a)
    let row = buildActivity(a, account.id, implied ?? 0, holding?.id, createId())
    if (a.security?.kind === 'cash' && (a.kind === 'buy' || a.kind === 'sell' || a.kind === 'reinvest')) {
      // A cash fund is cash here, so moving into it changes nothing. A reinvested payment still arrived.
      const amount = dec(a.quantity)?.abs().times(dec(a.price) ?? 1).times(100).toDecimalPlaces(0).toNumber()
      const { quantity: _q, price: _p, holdingId: _h, ...rest } = row
      row = a.kind === 'reinvest' && !a.cash ? { ...rest, kind: 'dividend', cash: amount ?? 0 } : { ...rest, kind: 'other', cash: 0 }
      item.warnings = [...(item.warnings ?? []), messageOf('sweep')]
      if (a.kind === 'reinvest' && !a.cash && amount === undefined && item.action === 'create') flag(item, 'review', 'missing-cash')
    } else if (a.cash === undefined && implied !== 0 && item.action !== 'update') {
      if (item.action === 'create' || item.action === 'match') flag(item, 'review', 'missing-cash')
      item.warnings = [...(item.warnings ?? []), implied === undefined ? messageOf('missing-cash') : 'The amount was worked out from the shares, price and fee.']
    }
    const unclear = directionDoubt(a, row)
    if (unclear && (item.action === 'create' || item.action === 'match')) flag(item, 'review', 'direction', unclear)
    else if (unclear) item.warnings = [...(item.warnings ?? []), unclear]
    item.draft = { table: 'activities', row }
  }
  function sideOf(item: PlanItem, account: Account, row: SourceTransaction | SourceActivity): Side | undefined {
    const d = item.draft!
    if (d.table === 'activities') {
      const a = d.row
      if (!a.cash || a.holdingId || a.quantity || !canBeTransfer(a)) return undefined
      return { id: item.key, accountId: account.id, date: a.date, amount: a.cash, hint: true, free: true, incoming: true }
    }
    const v = values.get(item.key)!
    if (!v.amount || d.row.splits?.length) return undefined
    if (d.row.type === 'transfer') return { id: item.key, accountId: account.id, date: v.date, amount: v.amount, hint: true, named: item.transfer!.accountId, free: true, incoming: true }
    return {
      id: item.key, accountId: account.id, date: v.date, amount: v.amount, free: item.categorySource !== 'rule', incoming: true,
      hint: movesMoney({ payee: v.payee, description: row.description, memo: v.memo }, account, v.amount, d.row.classification),
    }
  }

  /* Transfers between owned accounts */
  if (sides.length) {
    const dates = sides.map((s) => s.date)
    const from = addDays(dates.reduce((m, d) => (d < m ? d : m)), -7)
    const to = addDays(dates.reduce((m, d) => (d > m ? d : m)), 7)
    const claimed = new Set(items.flatMap((i) => (i.target ? [i.target.id] : [])))
    const sizes = new Set(sides.map((s) => Math.abs(s.amount)))
    for (const t of data.transactions) {
      if (t.type === 'transfer' || t.date < from || t.date > to || t.splits?.length || t.recurringId || !sizes.has(Math.abs(t.amount)) || claimed.has(t.id) || leaving.has(t.id)) continue
      const account = accounts.get(t.accountId)
      const amount = txEffect(t, t.accountId)
      if (!amount || account?.kind === 'asset') continue
      const ownWords = known.byTarget.has(t.id) ? isUntouched(known, t) : !t.categoryId && !t.importId
      sides.push({ id: t.id, accountId: t.accountId, date: t.date, amount, hint: movesMoney({ description: t.payee, memo: t.notes }, account, amount, t.classification), free: ownWords && t.status !== 'reconciled', incoming: false })
    }
    for (const a of data.activities) {
      if (a.date < from || a.date > to || a.holdingId || a.quantity || !a.cash || !canBeTransfer(a) || claimed.has(a.id) || leaving.has(a.id)) continue
      sides.push({ id: a.id, accountId: a.accountId, date: a.date, amount: a.cash, hint: true, free: known.byTarget.has(a.id) && isUntouched(known, a), incoming: false })
    }
    for (const p of pairSides(sides)) {
      const link = (one: Side, two: Side) => {
        const item = byKey.get(one.id)
        if (!item || !one.incoming) return
        if (p.state === 'possible') keepApart(item)
        item.transfer = { state: p.state, accountId: two.accountId, others: p.others, ...(two.incoming ? { key: two.id } : { target: find(two.id)! }) }
      }
      link(p.out, p.into)
      link(p.into, p.out)
    }
  }
  /* A source that names the other account must not move money there that may have been recorded already */
  const naming = items.filter((i) => i.draft?.table === 'transactions' && i.draft.row.type === 'transfer' && i.transfer && !i.transfer.key && !i.transfer.target)
  if (naming.length) {
    const spoken = new Set(items.flatMap((i) => (i.transfer?.key ? [i.transfer.key] : i.transfer?.target ? [i.transfer.target.id] : [])))
    const wanted = new Set(naming.map((i) => i.transfer!.accountId))
    const seen = new Map<string, { id: string; date: ISODate; key?: true; open: boolean }[]>()
    const note = (accountId: string, amount: number, entry: { id: string; date: ISODate; key?: true; open: boolean }) => { if (wanted.has(accountId) && amount && !spoken.has(entry.id)) push(seen, `${accountId}|${amount}`, entry) }
    for (const t of data.transactions) if (t.type !== 'transfer' && !leaving.has(t.id)) note(t.accountId, txEffect(t, t.accountId), { id: t.id, date: t.date, open: !t.splits?.length })
    for (const a of data.activities) if (!a.holdingId && !a.quantity && canBeTransfer(a) && !leaving.has(a.id)) note(a.accountId, a.cash, { id: a.id, date: a.date, open: true })
    for (const i of items) if ((i.action === 'create' || i.action === 'review') && i.draft && i.accountId && !naming.includes(i)) {
      const d = i.draft
      if (d.table === 'activities' ? !d.row.holdingId && !d.row.quantity && canBeTransfer(d.row) : d.row.type !== 'transfer')
        note(i.accountId, d.table === 'activities' ? d.row.cash : txEffect(d.row, i.accountId), { id: i.key, date: d.row.date, key: true, open: !(d.table === 'transactions' && d.row.splits?.length) })
    }
    for (const item of naming) {
      const { amount, date } = values.get(item.key)!
      const accountId = item.transfer!.accountId
      const near = (seen.get(`${accountId}|${-amount}`) ?? []).filter((e) => !spoken.has(e.id) && Math.abs(diffDays(e.date, date)) <= WINDOW)
      if (!near.length) continue
      const best = near.reduce((a, b) => (Math.abs(diffDays(b.date, date)) < Math.abs(diffDays(a.date, date)) ? b : a))
      spoken.add(best.id)
      keepApart(item)
      if (best.open) item.transfer = { state: 'possible', accountId, others: near.length - 1, ...(best.key ? { key: best.id } : { target: find(best.id)! }) }
    }
  }
  /** Turns a transfer back into an entry of its own account alone. */
  function keepApart(item: PlanItem) {
    if (item.draft?.table !== 'transactions' || item.draft.row.type !== 'transfer') return
    const t = batch.transactions[item.index]
    const v = values.get(item.key)!
    const account = accounts.get(item.accountId!)!
    const c = classifier.classify({ payee: v.payee, description: t.description, memo: v.memo, amount: v.amount, accountId: account.id, accountKind: account.kind, category: t.category })
    item.draft = { table: 'transactions', row: buildTransaction(t, v, account, { ...c, classification: c.classification ?? 'transfer' }, classifier, createId) }
    delete item.transfer
  }

  /* Facts */
  const repeated = (item: PlanItem) => {
    const record = known.byBody.get(bodyOf(item.fingerprint))?.find((r) => sources.get(item.accountId!)?.has(r.sourceAccountId ?? '') && r.outcome !== 'rejected')
    if (!record) return false
    flag(item, 'duplicate', record.outcome === 'review' ? 'waiting' : 'same-row')
    if (record.targetId) item.target = { table: item.kind === 'balance' ? 'balanceSnapshots' : 'retirementDetails', id: record.targetId }
    item.repeat = true
    return true
  }
  const check = (item: PlanItem, row: { confidence?: number }) => { if (doubtful(row)) flag(item, 'review', 'uncertain') }
  done = 0
  const facts = batch.holdings.length + batch.balances.length + batch.retirement.length
  for (const [index, h] of batch.holdings.entries()) {
    if (++done % EVERY === 0) yield { step: 'comparing', done, total: facts }
    const ok = isDate(h.date) && (h.quantity === undefined || dec(h.quantity)) && [h.value, h.costBasis].every((c) => c === undefined || isCents(c)) && (h.price === undefined || dec(h.price)) && (h.quantity !== undefined || h.value !== undefined)
    const { item, account } = base('holding', index, h, [h.date, PLAIN.holding, securityKey(h.security).replaceAll('|', ' '), h.quantity ?? '', h.value ?? '', h.costBasis ?? ''].join('|'))
    if (!ok) { invalid(item, 'The date, quantity or value is missing or not valid.'); continue }
    if (item.action !== 'create' || !account) continue
    if (account.kind !== 'investment') { invalid(item, `${messageOf('wrong-account')} Choose an investment account.`, 'wrong-account'); continue }
    const money = wrongCurrency(account, h.security.currency)
    if (money) { invalid(item, money, 'currency'); continue }
    if (!repeated(item)) check(item, h)
    if (h.quantity === undefined && h.security.kind !== 'cash') item.warnings = [...(item.warnings ?? []), 'The source gives a value but no number of shares. The value is kept for reference and no position is created.']
  }
  const stated = new Map<string, BalanceSnapshot>()
  const statedKey = (s: Pick<BalanceSnapshot, 'accountId' | 'date' | 'source'>) => [s.accountId, s.date, s.source].join('|')
  for (const s of data.balanceSnapshots) if (!isKnownBalance(s) && !stated.has(statedKey(s))) stated.set(statedKey(s), s)
  for (const [index, b] of batch.balances.entries()) {
    if (++done % EVERY === 0) yield { step: 'comparing', done, total: facts }
    const ok = isDate(b.date) && isCents(b.balance)
    const date = ok ? balanceDate(b) : ''
    const { item, account } = base('balance', index, b, [date, PLAIN.balance, b.balance, sync ? 'p' : 's', b.available ?? ''].join('|'))
    if (!ok) { invalid(item, 'The date or balance is missing or not valid.'); continue }
    if (item.action !== 'create' || !account) continue
    const money = wrongCurrency(account, b.currency)
    if (money) { invalid(item, money, 'currency'); continue }
    if (repeated(item)) continue
    const kind: BalanceSnapshot['source'] = sync ? 'provider' : 'statement'
    const there = stated.get(statedKey({ accountId: account.id, date, source: kind }))
    if (there) {
      item.target = { table: 'balanceSnapshots', id: there.id }
      if (there.balance === b.balance) flag(item, 'duplicate', 'same-row')
      else flag(item, sync ? 'update' : 'review', sync ? undefined : 'balance-conflict')
    }
    if ((item.action as PlanItem['action']) !== 'duplicate') check(item, b)
  }
  for (const [index, r] of batch.retirement.entries()) {
    if (++done % EVERY === 0) yield { step: 'comparing', done, total: facts }
    const ok = isDate(r.asOf) && (r.vestedBalance === undefined || isCents(r.vestedBalance)) && (r.vestedRatio === undefined || dec(r.vestedRatio)) && (r.vestingSchedule ?? []).every((x) => Number.isFinite(x.years) && dec(x.ratio))
    const { item, account } = base('retirement', index, r, [r.asOf, PLAIN.retirement, r.vestedBalance ?? '', r.vestedRatio ?? '', JSON.stringify([r.vestingSchedule, r.matchFormula]).replaceAll('|', '/')].join('|'))
    if (!ok) { invalid(item, 'The date, vested balance or percentage is not valid.'); continue }
    if (item.action !== 'create' || !account) continue
    if (account.kind !== 'investment') { invalid(item, `${messageOf('wrong-account')} Choose an investment account.`, 'wrong-account'); continue }
    if (repeated(item)) continue
    const there = data.retirementDetails.find((d) => d.accountId === account.id && d.asOf === r.asOf && d.origin === 'imported')
    if (there) { item.target = { table: 'retirementDetails', id: there.id }; flag(item, 'update') }
    if (r.sources?.length) item.warnings = [...(item.warnings ?? []), 'Balances per contribution source are kept only in the original record.']
    check(item, r)
  }

  const twin = source.fileHash ? data.importBatches.find((b) => b.fileHash === source.fileHash && b.status === 'applied') : undefined
  return {
    batch, source, today, choices: resolved.choices, accounts: resolved.accounts, items, undecided: resolved.undecided, warnings,
    ...(twin ? { sameFile: { batchId: twin.id, createdAt: twin.createdAt } } : {}),
  }
}

/** Employer money never comes from another account of the user's. */
const canBeTransfer = (a: Pick<Activity, 'kind' | 'contribution'>) =>
  a.kind === 'transfer-in' || a.kind === 'transfer-out' || a.kind === 'distribution' || (a.kind === 'contribution' && (!a.contribution || a.contribution === 'rollover'))

export const activityValues = (a: SourceActivity, cash: number | undefined): Partial<Activity> => {
  const { id: _i, accountId: _a, createdAt: _c, holdingId: _h, ...rest } = buildActivity(a, '', cash ?? 0, undefined, '')
  return rest
}

export const runSteps = <T>(steps: Generator<Progress, T>): T => {
  let s = steps.next()
  while (!s.done) s = steps.next()
  return s.value
}
/** Runs without blocking the page: gives control back about every 12 milliseconds. */
export const runResponsive = async <T>(steps: Generator<Progress, T>, o: { signal?: AbortSignal; onProgress?: (p: Progress) => void } = {}): Promise<T> => {
  let started = performance.now()
  let s = steps.next()
  while (!s.done) {
    if (performance.now() - started > 12) {
      o.onProgress?.(s.value)
      await new Promise((resolve) => setTimeout(resolve))
      o.signal?.throwIfAborted()
      started = performance.now()
    }
    s = steps.next()
  }
  return s.value
}

const signature = (i: PlanItem) => [i.action, i.accountId, i.target?.id, i.transfer?.state, i.transfer?.key ?? i.transfer?.target?.id, i.draft?.table === 'transactions' ? i.draft.row.categoryId : ''].join('|')
/** Rows for which a new plan of the same batch proposes something else, because the ledger changed in the meantime. */
export const planDifferences = (before: ImportPlan, after: ImportPlan): string[] => {
  const now = new Map(after.items.map((i) => [i.key, signature(i)]))
  const then = new Set(before.items.map((i) => i.key))
  return [...before.items.filter((i) => now.get(i.key) !== signature(i)).map((i) => i.key), ...(before.items.length === after.items.length ? [] : after.items.filter((i) => !then.has(i.key)).map((i) => i.key))]
}
