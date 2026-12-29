import { addDays, diffDays } from '@/core/dates'
import type { ISODate, SourceRecord } from '@/core/types'
import type { SourceTransaction } from '@/integrations/core'
import { entryOf, heldOf, isTx } from './applied'
import { same } from './equal'
import { push, type KnownRows } from './known'
import { bodyOf, merchantKey, similarText } from './text'
import type { Candidate, Reason, Target } from './types'

/**
 * Versions before the pipeline gave each imported row an `importId`: this key followed by `|` and a number for equal rows.
 * Only rows saved then have one, and a file row still finds such a row by it.
 */
export const legacyKey = (accountId: string, t: Pick<SourceTransaction, 'externalId' | 'date' | 'amount' | 'description'>) =>
  t.externalId ? `fit|${accountId}|${t.externalId}|${t.amount}` : `row|${accountId}|${t.date}|${t.amount}|${t.description.toLowerCase().replace(/\s+/g, ' ').trim()}`
export const legacyOf = (importId: string) => importId.slice(0, importId.lastIndexOf('|'))

/** An incoming row, reduced to what can be compared. */
export interface Incoming {
  key: string
  sourceId: string
  externalId?: string
  /** Pending row this one replaces. */
  replaces?: string
  date: ISODate
  /** Rows in different buckets are never the same event: the signed amount, or the security and shares. */
  bucket: string
  text: string
  body: string
  /** The holding an activity is about, or '' when the ledger does not have it yet. */
  holdingId?: string
  /** Key used by the importer before this pipeline, without its counter. */
  legacy?: string
  pending: boolean
  /** The wording says that money moved between accounts. */
  movesMoney: boolean
  /** Signed cents, to compare a pending charge with the final amount. */
  amount?: number
  /** Everything the source says, to tell apart rows that share a fingerprint. */
  values?: unknown
}

/** A ledger row that touches the account. */
export interface Existing extends Target {
  date: ISODate
  bucket: string
  text: string
  pending: boolean
  amount?: number
  body?: string
  legacy?: string
  /** A transfer whose side in this account has not been confirmed by a source yet. */
  openTransfer: boolean
}

export type Match = (
  | { state: 'new' }
  | { state: 'known'; reason: Reason; record?: SourceRecord; target?: Target }
  | { state: 'match'; reason: Reason; target: Target }
  | { state: 'review'; reason: Reason; candidates: Candidate[] }
) & {
  /** An older version of this row waits for review. This one takes its place there. */
  outdated?: SourceRecord
}

export interface MatchContext {
  known: KnownRows
  /** The row with this id, if it still exists. */
  find: (id: string) => Target | undefined
  existing: Existing[]
  /** Source accounts that feed this account. */
  sources: ReadonlySet<string>
  /** Whether an id proves identity. Files reuse and change ids; synchronised sources do not. */
  trustIds: boolean
  /** Ledger rows the same batch removes. */
  leaving: ReadonlySet<string>
}

/** Days two likely duplicates may be apart: with similar wording, with any wording, and from pending to posted. */
const NEAR = 5
const ANY_TEXT = 3
const POSTING = 10
/** The same payee and amount this often is a habit, such as a daily coffee, not one entry that moved. */
const HABIT = 3
/** A reference that this many rows of one file share is a constant, not a reference. */
const SHARED_ID = 100
/** Up to `CROWD` equal amounts near one date are all compared. In a larger crowd each row looks at `FEW` of its own. */
const CROWD = 200
const FEW = 20
/** Restaurants and fuel pumps settle for a different amount than they first ask for. */
const closeAmount = (pending: number, posted: number) => Math.sign(pending) === Math.sign(posted) && Math.abs(posted - pending) <= Math.abs(pending) * 0.35

/** Position of the first entry on or after a day, in a list sorted by date. */
const firstFrom = (list: Existing[], date: ISODate) => {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].date < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The part of a fingerprint that a changed description leaves alone. */
const core = (body: string) => {
  const parts = body.split('|')
  return parts[1] === 't' ? parts[2] : parts.slice(2, 4).join('|')
}
/** What a fingerprint says in words, with the kind of activity. */
const wordsOf = (body: string) => {
  const parts = body.split('|')
  return parts[1] === 't' ? parts.slice(3).join('|') : [parts[4], ...parts.slice(6)].join(' ')
}
const idOf = (sourceId: string, externalId: string) => sourceId + '|' + externalId
const family = (legacy: string | undefined) => legacy?.slice(0, 3)

/**
 * Compares incoming rows of one account with the ledger: the source's id, then an exact fingerprint, then likeness.
 * docs/financial-data-architecture.md explains it. Every existing row answers for one incoming row at most, so two equal
 * purchases stay two. Likeness decides only for the single clear fit of an open transfer side. Other rows go to review.
 */
export function* matchRows(given: Incoming[], c: MatchContext): Generator<void, Map<string, Match>> {
  const uses = new Map<string, number>()
  if (!c.trustIds) for (const r of given) if (r.externalId !== undefined) uses.set(idOf(r.sourceId, r.externalId), (uses.get(idOf(r.sourceId, r.externalId)) ?? 0) + 1)
  const rows = given.map((r): Incoming => {
    if (r.externalId === undefined || (uses.get(idOf(r.sourceId, r.externalId)) ?? 0) <= SHARED_ID) return r
    const { externalId: _e, ...rest } = r
    return rest
  })
  const out = new Map<string, Match>()
  const taken = new Set<string>()
  const used = new Set<string>()
  let n = 0
  const pause = () => ++n % 1000 === 0
  const targetOf = (r: SourceRecord) => (r.targetId ? c.find(r.targetId) : undefined)
  const sourcesOf = (id: string) => (c.known.byTarget.get(id) ?? []).filter((r) => r.outcome !== 'review')

  /** Rows of one earlier import that the user matched to the same entry are each recognised again. */
  const answered = new Set<string>()
  const open = (r: SourceRecord) => !used.has(r.id) && !(r.targetId && taken.has(r.targetId) && !answered.has(r.targetId + r.batchId))
  const outdated = new Map<string, SourceRecord>()
  const settle = (row: Incoming, record: SourceRecord, reason: Reason) => {
    used.add(record.id)
    const held = record.outcome === 'review' ? heldOf(record) : undefined
    const pending = held?.held === 'transaction' && !!held.item.pending
    // The source changed a row nobody has decided about yet, so the new version is looked at instead.
    if (held?.item && record.sourceAccountId === row.sourceId && (bodyOf(record.fingerprint) !== row.body || pending !== row.pending)) return void outdated.set(row.key, record)
    if (record.targetId) answered.add(record.targetId + record.batchId)
    const target = targetOf(record)
    if (record.outcome === 'review') return void out.set(row.key, { state: 'known', reason: 'waiting', record })
    if (record.outcome === 'rejected') return void out.set(row.key, { state: 'known', reason: 'declined', record })
    if (target) taken.add(target.id)
    out.set(row.key, target ? { state: 'known', reason, record, target } : { state: 'known', reason: 'deleted', record })
  }

  const range = new Map<string, [ISODate, ISODate]>()
  const present = new Set<string>()
  for (const r of rows) {
    const [a, b] = range.get(r.sourceId) ?? [r.date, r.date]
    range.set(r.sourceId, [r.date < a ? r.date : a, r.date > b ? r.date : b])
    present.add(idOf(r.sourceId, r.body))
  }
  /**
   * Some banks number the rows of every file from 1, so an equal reference and amount prove nothing by themselves. It is
   * the same row when the payee agrees and the date did not move, or when this file covers the old day without the row.
   */
  const reused = (row: Incoming, old: string): 'same' | 'maybe' | 'different' => {
    const date = old.slice(0, 10)
    const gap = Math.abs(diffDays(date, row.date))
    const [from, to] = range.get(row.sourceId)!
    const moved = date >= from && date <= to && !present.has(idOf(row.sourceId, old))
    if (gap > POSTING && !moved) return 'different'
    const payee = merchantKey(wordsOf(old))
    return gap <= POSTING && (!gap || moved) && (payee === merchantKey(wordsOf(row.body)) || payee === merchantKey(row.text)) ? 'same' : 'maybe'
  }

  /* 1 and 2: the source's own id */
  const inBatch = new Map<string, Incoming[]>()
  for (const r of rows) if (r.externalId !== undefined) push(inBatch, idOf(r.sourceId, r.externalId), r)
  const replaced = new Set(rows.flatMap((r) => (r.replaces ? [idOf(r.sourceId, r.replaces)] : [])))
  /** One pending charge can post as several rows. The one closest in amount takes its place, and the others are new. */
  const heirs = new Map<string, Incoming>()
  let posted: Map<string, Existing[]> | undefined
  if (c.trustIds) for (const r of rows) {
    if (!r.replaces || (r.externalId !== undefined && c.known.byId.has(idOf(r.sourceId, r.externalId)))) continue
    const id = idOf(r.sourceId, r.replaces)
    const before = c.known.byId.get(id)?.at(-1)
    if (!before) continue
    // Another posted row may have taken its place in an earlier import.
    const last = sourcesOf(before.targetId ?? '').findLast((x) => x.sourceAccountId === r.sourceId && x.externalId !== undefined)
    if (last && last.externalId !== r.replaces) continue
    const off = (x: Incoming) => Math.abs((x.amount ?? 0) - Number(core(bodyOf(before.fingerprint))))
    // Another source may already have brought the final amount. Then that is the entry, and the pending one only goes away.
    if (off(r)) {
      if (!posted) for (const e of (posted = new Map()) && c.existing) if (!e.pending) push(posted, e.bucket, e)
      const there = posted.get(r.bucket)?.some((e) => e.id !== before.targetId && Math.abs(diffDays(e.date, r.date)) <= NEAR && similarText(e.text, r.text) && !sourcesOf(e.id).some((x) => x.sourceAccountId === r.sourceId))
      if (there) continue
    }
    const best = heirs.get(id)
    if (!best || off(r) < off(best)) heirs.set(id, r)
  }
  /** Rows that are known word for word go first, so that a row that only shares the reference cannot take their place. */
  const claim = (row: Incoming, known: SourceRecord) => {
    settle(row, known, 'same-id')
    for (const r of c.known.byId.get(idOf(row.sourceId, row.externalId!))!) if ((r.targetId ?? r.id) === (known.targetId ?? known.id)) used.add(r.id)
  }
  const optionsFor = (row: Incoming) => {
    const latest = new Map<string, SourceRecord>()
    for (const r of c.known.byId.get(idOf(row.sourceId, row.externalId!)) ?? []) if (!used.has(r.id)) latest.set(r.targetId ?? r.id, r)
    return [...latest.values()].filter(open)
  }
  const maybes: { row: Incoming; record: SourceRecord; equal: boolean; old: string }[] = []
  if (!c.trustIds) for (const row of rows) {
    if (pause()) yield
    const known = row.externalId === undefined ? undefined : optionsFor(row).find((r) => bodyOf(r.fingerprint) === row.body)
    if (known) claim(row, known)
  }
  for (const row of rows) {
    if (pause()) yield
    if (row.externalId === undefined || out.has(row.key) || outdated.has(row.key)) continue
    const id = idOf(row.sourceId, row.externalId)
    const twins = inBatch.get(id)!
    if (c.trustIds) {
      // The final version of a row, or its posted form, is in this batch as well.
      if (twins[twins.length - 1] !== row || replaced.has(id)) { out.set(row.key, { state: 'known', reason: 'superseded' }); continue }
      const record = c.known.byId.get(id)?.at(-1)
      const heir = row.replaces !== undefined && heirs.get(idOf(row.sourceId, row.replaces)) === row
      if (record) settle(row, record, 'same-id')
      else if (heir) settle(row, c.known.byId.get(idOf(row.sourceId, row.replaces!))!.at(-1)!, 'pending-posted')
      continue
    }
    const options = optionsFor(row).map((r) => ({ r, body: bodyOf(r.fingerprint) })).map((o) => ({ ...o, equal: core(o.body) === core(row.body), verdict: reused(row, o.body) }))
    const same = options.find((o) => o.equal && o.verdict === 'same')
    const maybe = options.find((o) => o.equal && o.verdict === 'maybe') ?? (twins.length === 1 ? options.find((o) => !o.equal && o.verdict !== 'different' && targetOf(o.r)) : undefined)
    if (same) claim(row, same.r)
    else if (maybe) maybes.push({ row, record: maybe.r, equal: maybe.equal, old: maybe.body })
    else if (twins.findIndex((t) => t.body === row.body) < twins.indexOf(row)) out.set(row.key, { state: 'review', reason: 'repeated-id', candidates: [] })
  }

  /* 3: exact fingerprint */
  const legacy = new Map<string, Existing[]>()
  const plain = new Map<string, Existing[]>()
  for (const e of c.existing) {
    if (e.legacy) push(legacy, e.legacy, e)
    if (e.body && !c.known.byTarget.has(e.id)) push(plain, e.body, e)
  }
  const named = (id: string, sourceId: string) => sourcesOf(id).filter((r) => r.sourceAccountId === sourceId)
  /**
   * The first entry that fits. Entries never become available again in this step, so rows that ask the same question
   * continue where the last one stopped. Without this, thousands of equal rows would each go through all the others.
   */
  const places = new Map<string, number>()
  const next = <T>(list: T[] | undefined, question: string, fits: (entry: T) => boolean): T | undefined => {
    if (!list) return undefined
    let i = places.get(question) ?? 0
    while (i < list.length && !fits(list[i])) i++
    places.set(question, i)
    return list[i]
  }
  const free = (e: Target | undefined): e is Target => !!e && !taken.has(e.id)
  // Each source recognises its own rows first, so that another source's wording cannot claim them.
  for (const pass of ['unchanged', 'own', 'other'] as const) for (const row of rows) {
    if (pause()) yield
    if (out.has(row.key)) continue
    const records = c.known.byBody.get(row.body)
    // Equal words about another holding are another event.
    const elsewhere = (r: SourceRecord) => {
      const written = r.kind === 'activity' ? entryOf(r)?.row : undefined
      const holding = written && !isTx(written) ? written.holdingId : undefined
      return row.holdingId !== undefined && holding !== undefined && holding !== row.holdingId
    }
    const usable = (r: SourceRecord) => c.sources.has(r.sourceAccountId ?? '') && open(r) && !elsewhere(r)
    const question = JSON.stringify([pass, row.sourceId, row.externalId !== undefined, row.body, row.holdingId, pass === 'unchanged' && records ? row.values : 0])
    if (pass !== 'other') {
      const anonymous = next(records, question, (r) => r.sourceAccountId === row.sourceId && usable(r) && (row.externalId === undefined || r.externalId === undefined)
        && (pass === 'own' || same(entryOf(r)?.source, row.values)))
      if (anonymous) settle(row, anonymous, 'same-row')
      continue
    }
    const own = c.trustIds ? undefined : next(records, question + 'own', (r) => r.sourceAccountId === row.sourceId && usable(r) && free(targetOf(r)))
    const renamed = own && targetOf(own)
    if (renamed) {
      taken.add(renamed.id)
      out.set(row.key, { state: 'review', reason: 'new-id', candidates: [{ ...renamed, score: 0.9, gap: 0, similar: true }] })
      continue
    }
    // A row this source already named under another id is a different purchase.
    const theirs = next(records, question + 'other', (r) => {
      const t = r.sourceAccountId !== row.sourceId && usable(r) ? targetOf(r) : undefined
      return free(t) && !(row.externalId !== undefined && named(t.id, row.sourceId).some((n) => n.externalId !== undefined))
    })
    const other = theirs && targetOf(theirs)
    const byId = !!row.legacy?.startsWith('fit|')
    const old = other || !row.legacy ? undefined : next(legacy.get(row.legacy), 'legacy' + row.legacy + (byId ? row.body + row.text : ''), (e) => free(e) && (!byId || reused(row, e.body!) === 'same'))
    const doubt = other || old || !byId ? undefined : legacy.get(row.legacy!)?.find((e) => free(e) && reused(row, e.body!) === 'maybe')
    if (doubt) {
      taken.add(doubt.id)
      out.set(row.key, { state: 'review', reason: 'possible', candidates: [{ table: doubt.table, id: doubt.id, score: 0.6, gap: Math.abs(diffDays(doubt.date, row.date)), similar: similarText(doubt.text, row.text) }] })
      continue
    }
    const match = other ?? old ?? next(plain.get(row.body), 'plain' + row.body, free)
    if (!match) continue
    taken.add(match.id)
    out.set(row.key, { state: 'match', reason: other || old ? 'same-row' : 'same-entry', target: { table: match.table, id: match.id } })
  }

  // Only now is it clear whether the older row is somewhere else in the file.
  for (const { row, record, equal, old } of maybes) {
    if (out.has(row.key) || used.has(record.id) || (record.targetId && taken.has(record.targetId))) continue
    const target = targetOf(record)
    used.add(record.id)
    if (target) taken.add(target.id)
    out.set(row.key, {
      state: 'review', reason: equal ? 'possible' : 'amount-changed',
      candidates: target ? [{ ...target, score: 0.6, gap: Math.abs(diffDays(old.slice(0, 10), row.date)), similar: similarText(wordsOf(old), row.text) }] : [],
    })
  }

  /* 4: likeness */
  const rest = rows.filter((r) => !out.has(r.key))
  if (rest.length) {
    const left = c.existing.filter((e) => !taken.has(e.id) && !c.leaving.has(e.id))
    const buckets = new Map<string, Existing[]>()
    for (const e of left) push(buckets, e.bucket, e)
    for (const list of buckets.values()) list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    const pending = left.filter((e) => e.pending && e.amount !== undefined)
    const habits = new Map<string, number>()
    const habit = (e: { bucket: string; text: string }) => e.bucket + '|' + merchantKey(e.text)
    const contested = new Set(rest.filter((r) => buckets.has(r.bucket)).map((r) => r.bucket))
    for (const e of [...rows, ...left]) if (contested.has(e.bucket)) habits.set(habit(e), (habits.get(habit(e)) ?? 0) + 1)

    interface Pair { row: Incoming; e: Existing; score: number; gap: number; similar: boolean; reason: Reason }
    const pairs: Pair[] = []
    const consider = (row: Incoming, e: Existing) => {
      const gap = Math.abs(diffDays(e.date, row.date))
      if (gap > POSTING) return
      const similar = similarText(e.text, row.text)
      const mine = named(e.id, row.sourceId)
      const add = (score: number, reason: Reason = 'possible') => void pairs.push({ row, e, score: score - gap * 0.04, gap, similar, reason })
      if (e.pending && !row.pending && (mine.length > 0 || !sourcesOf(e.id).length)) {
        if (row.bucket !== e.bucket) { if (similar && closeAmount(e.amount!, row.amount!)) add(0.6, 'pending-posted') }
        else if (similar || gap <= ANY_TEXT) add(0.85, 'pending-posted')
        return
      }
      if (row.bucket !== e.bucket) return
      if (e.openTransfer && !mine.length && gap <= NEAR) return add(row.movesMoney || similar ? 0.95 : 0.5, 'transfer-side')
      const sameSource = mine.length > 0 || (!!e.legacy && family(e.legacy) === family(row.legacy))
      if (!sameSource) {
        if (similar ? gap <= NEAR : gap <= ANY_TEXT) add(similar ? 0.8 : 0.45)
        return
      }
      if (c.trustIds) return
      // When the file covers the day of the older row but no longer has it, that row may have changed its date or text.
      const [from, to] = range.get(row.sourceId)!
      const covered = e.date >= from && e.date <= to
      if (!covered && row.externalId !== undefined && mine.some((r) => r.externalId !== undefined)) return
      if (covered ? gap <= (similar ? NEAR : 0) : similar && gap <= ANY_TEXT && habits.get(habit(row))! < HABIT) add(covered ? 0.75 : 0.55)
    }
    const turns = new Map<string, number>()
    for (const row of rest) {
      if (pause()) yield
      const list = buckets.get(row.bucket) ?? []
      const lo = firstFrom(list, addDays(row.date, -POSTING))
      const size = firstFrom(list, addDays(row.date, POSTING + 1)) - lo
      const crowded = size > CROWD
      const turn = crowded ? turns.get(row.bucket) ?? 0 : 0
      if (crowded) turns.set(row.bucket, turn + 1)
      for (let i = 0; i < (crowded ? FEW : size); i++) consider(row, list[lo + ((turn + i) % size)])
      if (!row.pending && row.amount !== undefined && pending.length <= 300) for (const e of pending) if (e.bucket !== row.bucket) consider(row, e)
    }
    const byRow = new Map<string, Pair[]>()
    const strongSides = new Map<string, number>()
    const isStrong = (p: Pair) => p.reason === 'transfer-side' && p.score > 0.7
    for (const p of pairs) {
      push(byRow, p.row.key, p)
      if (isStrong(p)) strongSides.set(p.e.id, (strongSides.get(p.e.id) ?? 0) + 1)
    }
    pairs.sort((a, b) => b.score - a.score || (a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : 0))
    for (const p of pairs) {
      if (out.has(p.row.key) || taken.has(p.e.id)) continue
      taken.add(p.e.id)
      const all = byRow.get(p.row.key)!
      // The transfer itself says that this side exists. With a single fit on both sides there is nothing to decide.
      if (isStrong(p) && strongSides.get(p.e.id) === 1 && all.filter(isStrong).length === 1) {
        out.set(p.row.key, { state: 'match', reason: 'transfer-side', target: { table: p.e.table, id: p.e.id } })
        continue
      }
      const others = all.filter((x) => x !== p).sort((a, b) => b.score - a.score)
      out.set(p.row.key, {
        state: 'review', reason: p.reason,
        candidates: [p, ...others].slice(0, 5).map((x) => ({ table: x.e.table, id: x.e.id, score: Math.max(0, x.score), gap: x.gap, similar: x.similar })),
      })
    }
  }

  // Two sources of one account in the same batch cannot be compared through the ledger yet.
  const first = new Map<string, Incoming>()
  for (const row of rows) {
    if (out.has(row.key)) continue
    const twin = first.get(row.body)
    if (!twin) first.set(row.body, row)
    out.set(row.key, twin && twin.sourceId !== row.sourceId ? { state: 'review', reason: 'two-sources', candidates: [] } : { state: 'new' })
  }
  for (const [key, record] of outdated) out.set(key, { ...out.get(key)!, outdated: record })
  return out
}
