import { addDays, todayISO } from '@/core/dates'
import { put, type Change } from '@/core/ledger'
import type { ImportBatch, ISODate, LedgerData } from '@/core/types'
import { changedCounts, countsChanged, datesOnly, keepsToday, pricedOn, startingCashError, type Stated } from '@/engine'
import { auditTrail, batchRecords, byUser, heldRecords, loadStated, type ByUser } from './known'
import { isPosition, settleSteps, withClosed, type FullRead, type StatedCount } from './positions'
import { runResponsive, withFallback } from './steps'
import { inTurn, onCurrentData, save, type RunOptions } from './turn'
import type { ImportAudit, UndoEntry } from './types'
import { Work } from './work'

/*
 * Compatibility with what earlier versions saved. Ledgers of users may still hold it, so none of this is removed
 * because the current version no longer writes such data.
 */

/** Marks the import that `repairHistory` makes. */
const REPAIR = 'history'
/** What the repair of one account changes, and in plain words what it did or why it did not. */
interface Repaired { work: Work; text: string }
interface RepairFacts extends ByUser { stated: StatedCount[]; waiting: ReadonlySet<string | undefined> }

/** Tries the whole correction, then only days, and keeps what leaves today's total and share counts right. */
function* repairAccount(data: LedgerData, read: FullRead, facts: RepairFacts, batchId: string, today: ISODate): Generator<void, Repaired | undefined> {
  const account = data.accounts.find((a) => a.id === read.accountId)!
  const byHand = facts.edited.has(account.id)
  const balances = data.balanceSnapshots.filter((s) => s.accountId === account.id && s.source === 'provider' && s.date === read.date)
  const balance = balances.length === 1 ? balances[0] : undefined
  const says: Stated = { accountId: account.id, date: read.date, counts: read.facts, ...(balance ? { balance } : {}) }
  function* attempt(only?: ReadonlySet<string>): Generator<void, Work> {
    const work = new Work(data)
    let n = 0
    const list = read.facts.filter((f) => !only || only.has(f.holdingId))
    const since = new Map(list.map((f) => [f.holdingId, read.since]))
    // The same ledger always gives the same ids, so doing this twice can never add anything twice.
    const moves = yield* settleSteps(work, facts.stated, {
      createId: () => `${REPAIR}-${account.id}-${++n}`, now: Date.now(), fresh: list, since, only: new Set(since.keys()), edited: facts.edited, deleted: facts.deleted, batchId,
    })
    if (byHand) return work
    if (!only && balance && !facts.waiting.has(account.id) && countsChanged(data, work.ledger(), balance, moves) && pricedOn(work.ledger(), account.id, read.date)) {
      const error = startingCashError(work.ledger(), balance)
      if (error) work.put('accounts', { ...account, openingBalance: account.openingBalance + error })
    }
    const next = work.get('accounts', account.id)!
    const day = addDays(read.since, -1)
    if (next.openingBalance && next.openingDate > day) work.put('accounts', { ...next, openingDate: day })
    return work
  }
  const changes = (w: Work) => w.undo(() => false).length > 0
  const { result, way } = yield* withFallback<void, Work>([
    () => attempt(),
    function* ([full]) {
      yield
      return yield* attempt(datesOnly(data.holdings, data, full.ledger(), says, today))
    },
    // eslint-disable-next-line require-yield -- withFallback takes generators, and this last way needs nothing from the caller.
    function* () { return new Work(data) },
  ], (w, tried) => (tried.length ? changes(w) && keepsToday(data, w.ledger(), { ...says, counts: [], balance: undefined }, today) : !changes(w) || keepsToday(data, w.ledger(), says, today)))
  if (way === 0) {
    if (!changes(result)) return undefined
    const changed = changedCounts(data, result.ledger(), says, today)
    const cash = result.get('accounts', account.id)!.openingBalance !== account.openingBalance
    return { work: result, text: `${account.name}: shares held before the first activity are now counted from before it. ${changed.size
      ? `Share counts that were wrong now match what the institution states${cash ? ', and the starting cash was worked out again so that the total does too' : ''}.` : 'Share counts and today’s total are the same as before.'}` }
  }
  const why = byHand ? 'you entered or changed its starting balance' : facts.waiting.has(account.id) ? 'some of its rows wait for your review'
    : !balance ? 'there is no single balance from the institution to compare it with' : !pricedOn(data, account.id, read.date) ? 'some of its holdings have no price for that day' : 'its records do not add up to what the institution states'
  return way === 1
    ? { work: result, text: `${account.name}: shares held before the first activity are now counted from before it, where that changes only days. Other share counts were left as they were, because ${why}. Compare them with what the institution shows.` }
    : { work: result, text: `${account.name} was left as it was, because ${why}. Some of its share counts or dates may be wrong. Compare them with what the institution shows.` }
}

/**
 * Puts right what earlier versions saved: shares without a known history were dated on the day of the synchronisation.
 * Works only from what is stored. `connectionIds` are connections whose updates always had everything the source could give, so
 * their earliest activity shows how far back it goes. The next full update goes further where it can. Runs once for each
 * connection, appears in the import history, and can be undone there. An account whose total or share counts of today
 * would become wrong is left as it is, and the entry in the history says so.
 */
export const repairHistory = (connectionIds: string[], o: RunOptions = {}): Promise<{ batchId?: string }> =>
  inTurn(async () => {
    const today = o.today ?? todayISO()
    const { data, read } = await onCurrentData(async (d) => {
      const reads: { connectionId: string; from: FullRead }[] = []
      const holdings = (accountId: string) => d.holdings.filter((h) => h.accountId === accountId).map((h) => h.id)
      const done = new Set(d.importBatches.flatMap((b) => (b.format === REPAIR ? [b.connectionId] : [])))
      const stated: StatedCount[] = []
      for (const connectionId of connectionIds.filter((id) => !done.has(id))) {
        const batches = new Set(d.importBatches.filter((b) => b.connectionId === connectionId && b.kind === 'sync' && b.status !== 'rolled-back').map((b) => b.id))
        const since = d.activities.reduce((m, a) => (a.batchId && batches.has(a.batchId) && !isPosition(a.id) && a.date < m ? a.date : m), '9999')
        if (since === '9999') continue
        for (const s of d.sourceAccounts) {
          // Two connections of one account would each explain it in their own way.
          if (s.connectionId !== connectionId || !s.accountId || reads.some((r) => r.from.accountId === s.accountId)) continue
          const all = await loadStated(holdings(s.accountId))
          const mine = all.filter((f) => batches.has(f.batchId ?? ''))
          // An update that already knew where the history begins has done this.
          if (!mine.length || mine.some((f) => f.since)) continue
          const [first, date] = [mine[0].date, mine.at(-1)!.date]
          const facts = [...new Map(mine.filter((f) => f.date === date).map((f) => [f.holdingId, f])).values()]
          // What the first list did not show arrived later.
          const early = new Set(mine.filter((f) => f.date === first).map((f) => f.holdingId))
          const seen = new Set(mine.map((f) => f.holdingId))
          reads.push({ connectionId, from: { accountId: s.accountId, since, date, facts: withClosed(d, { accountId: s.accountId, since, date, facts }).filter((f) => early.has(f.holdingId) || !seen.has(f.holdingId)) } })
          for (const f of all) stated.push(f)
        }
      }
      if (!reads.length) return { reads, facts: undefined }
      const waiting = new Set((await heldRecords()).map((r) => d.sourceAccounts.find((s) => s.id === r.sourceAccountId)?.accountId))
      return { reads, facts: { waiting, stated, ...(await byUser(new Set(reads.map((r) => r.from.accountId)), d)) } }
    })
    let last: string | undefined
    const changes: Change[] = []
    for (const connectionId of new Set(read.reads.map((r) => r.connectionId))) {
      const batchId = `${REPAIR}-${connectionId}`
      const mine = read.reads.filter((r) => r.connectionId === connectionId).map((r) => r.from)
      const undo: UndoEntry[] = []
      const texts: string[] = []
      for (const r of mine) {
        const result = await runResponsive((function* () {
          const steps = repairAccount(data, r, read.facts!, batchId, today)
          let step = steps.next()
          while (!step.done) { yield { step: 'saving' as const, done: 0, total: mine.length }; step = steps.next() }
          return step.value
        })(), o)
        if (!result) continue
        changes.push(...result.work.changes())
        undo.push(...result.work.undo(() => false))
        texts.push(result.text)
      }
      if (!texts.length) continue
      last = batchId
      const at = Date.now()
      const counts = { processed: 0, created: 0, updated: 0, duplicates: 0, review: 0, rejected: 0, removed: 0 }
      const detail: ImportAudit = { undo, repeats: true, report: { counts, matched: 0, declined: 0, conflicts: [] } }
      changes.push(
        put('importBatches', { id: batchId, createdAt: at, connectionId, kind: 'sync', format: REPAIR, accountIds: mine.map((r) => r.accountId), counts, status: 'applied', warnings: ['Ledgerly checked this history by itself. Nothing was fetched.', ...texts] }),
        put('auditLog', { id: `${batchId}-applied`, at, action: 'import.applied', batchId, detail }),
      )
    }
    if (changes.length) await save(data, changes)
    return last ? { batchId: last } : {}
  })

/**
 * Later imports of the same accounts by versions that counted the rows that were already here, but did not say which
 * ones. Undoing `batchId` asks about the entries such an import may contain, until the same file is imported again.
 */
export const unsureImports = async (batchId: string, data: LedgerData): Promise<ImportBatch[]> => {
  const unsure: ImportBatch[] = []
  const batch = data.importBatches.find((b) => b.id === batchId)
  const noted = async (id: string) => (await auditTrail(id)).some((e) => e.action === 'import.applied' && (e.detail as ImportAudit).repeats)
  for (const b of data.importBatches) {
    if (!batch || b.id === batchId || b.status === 'rolled-back' || b.createdAt < batch.createdAt || !b.counts.duplicates || !b.accountIds.some((a) => batch.accountIds.includes(a))) continue
    if (await noted(b.id)) continue
    if ((await batchRecords(b.id)).filter((r) => r.outcome === 'duplicate' || r.outcome === 'matched').length >= b.counts.duplicates) continue
    const again = data.importBatches.filter((x) => x.fileHash && x.fileHash === b.fileHash && x.createdAt > b.createdAt && x.status !== 'rolled-back')
    if (!(await Promise.all(again.map((x) => noted(x.id)))).some(Boolean)) unsure.push(b)
  }
  return unsure
}
