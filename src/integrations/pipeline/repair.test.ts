import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, test, vi } from 'vitest'
import { del, type ColdData } from '@/core/ledger'
import { coldTable, hasUnsavedChanges, readCold, snapshot, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export'
import { balances, positions } from '@/engine'
import { books } from './fixtures'
import { complete, play, TODAY, type Scene } from './scenarios'
import { applyRollback, repairHistory, storeSync } from './index'

/*
 * The rule: for every account, correcting the history leaves today's total and each share count as they were, or makes them
 * what the institution stated. And undoing it gives back the ledger exactly.
 *
 * The ledgers were saved by running the released versions themselves: `play` of scenarios.ts, copied into the sources of
 * a70a249, 94b0e70 and 590ac74. LEDGERS names a folder with more of them, one file for each version.
 */
interface Ledger { name?: string; version?: string; seed: number; scene: Scene; data: LedgerData; cold: ColdData }
const VERSIONS = ['a70a249', '94b0e70', '590ac74']
const read = (path: string | URL) => JSON.parse(gunzipSync(readFileSync(path)).toString()) as Ledger[]
/** The scenes overlap with history.test.ts, so a few are enough by default. SEEDS=40 or more plays the full set. */
const SEEDS = Number(process.env.SEEDS) || 15

const now = () => snapshot()
const today = () => {
  const d = now()
  const total = balances(d, TODAY)
  const held = positions(d, TODAY)
  return Object.fromEntries(d.accounts.map((a) => [a.id, { total: total[a.id], counts: Object.fromEntries(held.filter((p) => p.holding.accountId === a.id).map((p) => [p.holding.symbol, p.quantity])) }]))
}
type Today = ReturnType<typeof today>
const breaks = (before: Today, after: Today, stated: Scene['stated'], plain?: Today) => Object.entries(after).flatMap(([id, a]) => {
  const [b, s, p] = [before[id], stated[id], plain?.[id]]
  return [
    ...(a.total === b?.total || a.total === s?.total || a.total === p?.total ? [] : [`${id} total ${b?.total} became ${a.total}, stated ${s?.total}`]),
    ...Object.entries(a.counts).filter(([k, n]) => n !== (b?.counts[k] ?? '0') && n !== (s?.counts[k] ?? '0') && n !== (p?.counts[k] ?? '0')).map(([k, n]) => `${id} ${k} ${b?.counts[k]} became ${n}, stated ${s?.counts[k]}`),
  ]
})
const load = async (l: Ledger) => {
  await useLedger.getState().replaceAll(structuredClone(l.data), structuredClone(l.cold))
  await useLedger.getState().load()
}
const valid = async () => expect(validateLedger(now(), await readCold())).toEqual({ errors: [], warnings: [] })
const sync = async (batch: Scene['next'], connection = now().connections.find((c) => c.id === 'conn')!) => {
  const r = await storeSync({ connection, batch, patch: { checkpoint: batch.checkpoint } }, { today: TODAY })
  await useLedger.getState().load()
  return r.batchId
}
/** The same work after a save that failed, or when another tab did it first and this one does not know yet. */
const disturbed = async <T>(seed: number, work: () => Promise<T>): Promise<T | undefined> => {
  if (seed % 3 === 1) {
    const before = { books: books(), batches: now().importBatches.length }
    const disk = vi.spyOn(Object.getPrototypeOf(coldTable('auditLog')), 'bulkPut').mockImplementation(() => Promise.reject(new Error('disk full')) as never)
    await work().catch((e: { code?: string }) => expect(e.code).toBe('not-saved'))
    disk.mockRestore()
    expect({ books: books(), batches: now().importBatches.length }).toEqual(before)
    expect(hasUnsavedChanges()).toBe(false)
  }
  const memory = snapshot()
  const result = await work()
  if (seed % 3 === 2) {
    const saved = books()
    useLedger.setState(memory)
    await work().catch((e: { code?: string }) => expect(e.code).toBe('stale-checkpoint'))
    await useLedger.getState().load()
    expect(books()).toEqual(saved)
  }
  return result
}
const outcome = { corrected: 0, alone: 0, right: 0, undone: 0 }
const examine = async (l: Ledger, version: string) => {
  const say = `${version} ${l.seed}: ${l.scene.trail.join(', ')}`
  await load(l)
  const start = { books: books(), today: today() }
  const { batchId } = (await disturbed(l.seed, () => repairHistory(['conn'])))!
  await useLedger.getState().load()
  await valid()
  expect(breaks(start.today, today(), l.scene.stated), `${say}: after the repair`).toEqual([])
  if (batchId) {
    const notes = now().importBatches.find((b) => b.id === batchId)!.warnings
    notes.some((n) => n.includes('left as')) ? outcome.alone++ : outcome.corrected++
    // The notes say that something changed only when it did.
    expect([say, notes.some((n) => n.includes('are now counted from before'))]).toEqual([say, JSON.stringify(books()) !== JSON.stringify(start.books)])
  } else outcome.right++

  /* The next update reads everything */
  const repaired = { books: books(), today: today() }
  const connection = now().connections.find((c) => c.id === 'conn')!
  const full = await disturbed(l.seed, () => sync(complete(l.scene.next), connection))
  await valid()
  const withHistory = { today: today(), books: books() }
  const news = now().activities.filter((a) => a.batchId === full && !a.id.startsWith('position-')).length
  // The same update without the history shows what its entries alone do.
  if (full) {
    await applyRollback(full, {}, TODAY)
    await useLedger.getState().load()
    expect(books(), `${say}: update undone`).toEqual(repaired.books)
    outcome.undone++
  }
  await load(l)
  await repairHistory(['conn'])
  await useLedger.getState().load()
  await sync(l.scene.next)
  expect(breaks(repaired.today, withHistory.today, l.scene.stated, news ? today() : undefined), `${say}: after the update`).toEqual([])

  if (batchId) {
    await load(l)
    await repairHistory(['conn'])
    await useLedger.getState().load()
    await applyRollback(batchId, {}, TODAY)
    await useLedger.getState().load()
    expect(books(), `${say}: repair undone`).toEqual(start.books)
    expect(await repairHistory(['conn'])).toEqual({})
  }
}

describe('ledgers saved by the released versions', () => {
  test.each(VERSIONS)('%s: a repair and a full update keep the rule, and undo is exact', async (version) => {
    const ledgers = process.env.LEDGERS ? read(`${process.env.LEDGERS}/${version}.json.gz`) : read(new URL('./saved-ledgers.json.gz', import.meta.url)).filter((l) => l.version === version)
    const problems: string[] = []
    for (const l of ledgers) try { await examine(l, version) } catch (e) { if (!process.env.LEDGERS) throw e; problems.push((e as Error).message.slice(0, 700)) }
    if (process.env.LEDGERS) (await import('node:fs')).writeFileSync(`${process.env.LEDGERS}/${version}.txt`, [JSON.stringify({ ledgers: ledgers.length, problems: problems.length, ...outcome }), ...problems].join('\n---\n'))
    expect(problems.length).toBe(0)
  }, 3_600_000)
  test('and so do ledgers saved by this one', async () => {
    for (let seed = 10_001; seed <= 10_000 + SEEDS; seed++) {
      const scene = await play(seed)
      await examine({ seed, scene, data: structuredClone(snapshot()), cold: await readCold() }, 'now')
    }
  }, 3_600_000)
})

describe('cases worked out by hand', () => {
  const named = (process.env.LEDGERS ? [] : read(new URL('./saved-ledgers.json.gz', import.meta.url))).filter((l) => l.name)
  const says = () => [today().inv.total, today().inv.counts.VTI]
  const note = () => now().importBatches.findLast((b) => b.format === 'history')?.warnings.join(' ') ?? ''
  const cases = (name: string) => named.filter((l) => l.name === name).map((l) => [l.version!, l] as const)

  // The broker has 110 shares at $125 and $2,500 in cash: $16,250. Ledgerly had 15 shares, from a file and from the connection.
  test.each([...cases('file first'), ...cases('file first, no starting balance')])('a file came before the connection (%s): what the broker states is what the ledger says', async (_, l) => {
    await load(l)
    expect(says()[1]).toBe('15')
    await repairHistory(['conn'])
    expect(says()).toEqual([1_625_000, '110'])
    expect(note()).toContain('now match what the institution states')
    await sync(complete(l.scene.next))
    expect(says()).toEqual([1_625_000, '110'])
  })
  // $12,000 at the broker, which the user had entered. 20 shares at $100 were counted twice, so taking 20 off would leave $10,000.
  test.each(cases('doubled, then corrected by hand'))('a total that the user corrected (%s) is never made wrong', async (version, l) => {
    await load(l)
    const before = says()
    const start = now().accounts
    await repairHistory(['conn'])
    await sync(complete(l.scene.next))
    expect([says(), now().accounts]).toEqual([before, start])
    expect(before[0]).toBe(1_200_000)
    if (version === 'a70a249') {
      expect(note()).toContain('Brokerage was left as it was, because you entered or changed its starting balance')
      expect(note()).not.toContain('now counted')
    }
  })
  test('shares that the user deleted are not brought back', async () => {
    const [[, l]] = cases('file first')
    await load(l)
    await repairHistory(['conn'])
    const row = now().activities.find((a) => a.id.startsWith('position-'))!
    await useLedger.getState().commit('Delete', [del('activities', row.id)])
    await sync(complete(l.scene.next))
    expect(says()[1]).toBe('15')
  })
})
