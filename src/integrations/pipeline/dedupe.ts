import { addDays, diffDays } from '@/core/dates'
import type { ISODate, SourceRecord } from '@/core/types'
import { same } from './equal'
import { push, type KnownRows } from './known'
import { bodyOf, merchantKey, similarText } from './text'
import type { Candidate, Reason, Target } from './types'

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

export type Match =
  | { state: 'new' }
  | { state: 'known'; reason: Reason; record?: SourceRecord; target?: Target }
  | { state: 'match'; reason: Reason; target: Target }
  | { state: 'review'; reason: Reason; candidates: Candidate[] }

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
const idOf = (sourceId: string, externalId: string) => sourceId + '|' + externalId
const family = (legacy: string | undefined) => legacy?.slice(0, 3)

/**
 * Compares incoming rows of one account with the ledger, in the order of IMPORT.md 4.2: the source's id, then an exact
 * fingerprint, then likeness. Every existing row answers for one incoming row at most, so two equal purchases stay two.
 * Likeness alone never decides: those rows go to review.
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

  /** Rows of one earlier import that the user matched to the same entry are each recognised again. */
  const answered = new Set<string>()
  const open = (r: SourceRecord) => !used.has(r.id) && !(r.targetId && taken.has(r.targetId) && !answered.has(r.targetId + r.batchId))
  const settle = (row: Incoming, record: SourceRecord, reason: Reason) => {
    used.add(record.id)
    if (record.targetId) answered.add(record.targetId + record.batchId)
    const target = targetOf(record)
    if (record.outcome === 'review') return void out.set(row.key, { state: 'known', reason: 'waiting', record })
    if (record.outcome === 'rejected') return void out.set(row.key, { state: 'known', reason: 'declined', record })
    if (target) taken.add(target.id)
    out.set(row.key, target ? { state: 'known', reason, record, target } : { state: 'known', reason: 'deleted', record })
  }

  /* 1 and 2: the source's own id */
  const inBatch = new Map<string, Incoming[]>()
  for (const r of rows) if (r.externalId !== undefined) push(inBatch, idOf(r.sourceId, r.externalId), r)
  const replaced = new Set(rows.flatMap((r) => (r.replaces ? [idOf(r.sourceId, r.replaces)] : [])))
  for (const row of rows) {
    if (pause()) yield
    if (row.externalId === undefined) continue
    const id = idOf(row.sourceId, row.externalId)
    const twins = inBatch.get(id)!
    if (c.trustIds) {
      // The final version of a row, or its posted form, is in this batch as well.
      if (twins[twins.length - 1] !== row || replaced.has(id)) { out.set(row.key, { state: 'known', reason: 'superseded' }); continue }
      const record = c.known.byId.get(id)?.at(-1)
      const before = row.replaces ? c.known.byId.get(idOf(row.sourceId, row.replaces))?.at(-1) : undefined
      if (record) settle(row, record, 'same-id')
      else if (before && before.outcome !== 'review') settle(row, before, 'pending-posted')
      continue
    }
    const latest = new Map<string, SourceRecord>()
    for (const r of c.known.byId.get(id) ?? []) if (!used.has(r.id)) latest.set(r.targetId ?? r.id, r)
    const options = [...latest.values()].filter(open)
    const known = options.find((r) => bodyOf(r.fingerprint) === row.body) ?? options.find((r) => core(bodyOf(r.fingerprint)) === core(row.body))
    if (known) {
      settle(row, known, 'same-id')
      for (const r of c.known.byId.get(id)!) if ((r.targetId ?? r.id) === (known.targetId ?? known.id)) used.add(r.id)
    } else if (options.length && twins.length === 1) {
      const target = targetOf(options[0])
      if (target) out.set(row.key, { state: 'review', reason: 'amount-changed', candidates: [{ ...target, score: 0.6, gap: 0, similar: true }] })
    } else if (twins.findIndex((t) => t.body === row.body) < twins.indexOf(row)) out.set(row.key, { state: 'review', reason: 'repeated-id', candidates: [] })
  }

  /* 3: exact fingerprint */
  const legacy = new Map<string, Existing[]>()
  const plain = new Map<string, Existing[]>()
  for (const e of c.existing) {
    if (e.legacy) push(legacy, e.legacy, e)
    if (e.body && !c.known.byTarget.has(e.id)) push(plain, e.body, e)
  }
  const sourcesOf = (id: string) => (c.known.byTarget.get(id) ?? []).filter((r) => r.outcome !== 'review')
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
    const usable = (r: SourceRecord) => c.sources.has(r.sourceAccountId ?? '') && open(r)
    const question = JSON.stringify([pass, row.sourceId, row.externalId !== undefined, row.body, pass === 'unchanged' && records ? row.values : 0])
    if (pass !== 'other') {
      const anonymous = next(records, question, (r) => r.sourceAccountId === row.sourceId && usable(r) && (row.externalId === undefined || r.externalId === undefined)
        && (pass === 'own' || same((r.applied as { source?: unknown } | undefined)?.source, row.values)))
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
    const old = other || !row.legacy ? undefined : next(legacy.get(row.legacy), 'legacy' + row.legacy, free)
    const match = other ?? old ?? next(plain.get(row.body), 'plain' + row.body, free)
    if (!match) continue
    taken.add(match.id)
    out.set(row.key, { state: 'match', reason: other || old ? 'same-row' : 'same-entry', target: { table: match.table, id: match.id } })
  }

  /* 4: likeness */
  const rest = rows.filter((r) => !out.has(r.key))
  if (rest.length) {
    const left = c.existing.filter((e) => !taken.has(e.id) && !c.leaving.has(e.id))
    const buckets = new Map<string, Existing[]>()
    for (const e of left) push(buckets, e.bucket, e)
    for (const list of buckets.values()) list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    const pending = left.filter((e) => e.pending && e.amount !== undefined)
    const range = new Map<string, [ISODate, ISODate]>()
    for (const r of rows) {
      const [a, b] = range.get(r.sourceId) ?? [r.date, r.date]
      range.set(r.sourceId, [r.date < a ? r.date : a, r.date > b ? r.date : b])
    }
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
      if (c.trustIds || (row.externalId !== undefined && mine.some((r) => r.externalId !== undefined))) return
      // When the file covers the day of the older row but no longer has it, that row may have changed its date or text.
      const [from, to] = range.get(row.sourceId)!
      const covered = e.date >= from && e.date <= to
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
  return out
}
