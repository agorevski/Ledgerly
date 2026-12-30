import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { del, put as write, type ColdData } from '@/core/ledger'
import { coldTable, hasUnsavedChanges, readCold, snapshot, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { balanceAt, positions } from '@/engine'
import { tx } from '@/engine/fixtures'
import { act, at, batch, books, checked, file, into, now, put, row, rows, start, TODAY, txs } from './fixtures'
import saved from './pushed-ledger.json'
import { applyImport, applyRollback, planImport, repairHistory, storeSync } from './index'

/*
 * Two tabs share one disk and each has its own memory. Here the second tab is this one after its memory was put back to
 * what it was before the first one wrote.
 */
const failOnce = async (work: () => Promise<unknown>) => {
  const spy = vi.spyOn(Object.getPrototypeOf(coldTable('auditLog')), 'bulkPut').mockImplementation(() => Promise.reject(new Error('disk full')) as never)
  await expect(work()).rejects.toMatchObject({ code: 'not-saved' })
  spy.mockRestore()
}
const stale = async (first: () => Promise<unknown>) => {
  const memory = snapshot()
  await first()
  useLedger.setState(memory)
}
const disk = async () => { const memory = books(); await useLedger.getState().load(); expect(books()).toEqual(memory) }
const shares = () => positions(now(), TODAY).map((p) => [p.holding.symbol, p.quantity]).sort()
const vti = { symbol: 'VTI', name: 'VTI' }
const sync = (externalId: string) => storeSync({ connection: now().connections[0], batch: batch({ accounts: [{ externalId: 'a', name: 'A' }], transactions: [row('2026-03-01', -100, 'Shop', { account: 'a', externalId })] }), patch: { checkpoint: externalId } }, at)
beforeEach(() => start({ sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'a', accountId: 'chk', name: 'A', lastSeenAt: 1 }] }))

describe('a write that fails', () => {
  test('changes nothing, also not in memory, and is not kept for later', async () => {
    const before = { hot: books(), cold: await readCold() }
    const plan = await planImport(rows(row('2026-03-01', -100, 'A')), file(), into('chk'), at)
    await failOnce(() => applyImport(plan, {}, at))
    expect([books(), await readCold(), hasUnsavedChanges(), useLedger.getState().saveError]).toEqual([before.hot, before.cold, false, null])
    // Something else that is saved later does not bring it back.
    await useLedger.getState().updateSettings({ name: 'x' })
    await checked()
    expect(txs()).toEqual([])
    expect(await applyImport(plan, {}, at)).toMatchObject({ status: 'applied' })
    expect(txs()).toHaveLength(1)
  })
  test('is not repeated on top of what another tab did meanwhile', async () => {
    const works: (() => Promise<unknown>)[] = [
      () => sync('1'), async () => applyImport(await planImport(rows(row('2026-03-01', -100, 'A')), file(), into('chk'), at), {}, at),
    ]
    for (const work of works) {
      await start({ sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'a', accountId: 'chk', name: 'A', lastSeenAt: 1 }] })
      await failOnce(work)
      await work()
      await useLedger.getState().commit('Later', [write('reminders', { id: 'r', title: 'x', date: TODAY, done: false })])
      await disk()
      expect(txs()).toHaveLength(1)
    }
  })
})

describe('a tab that does not know yet what another one saved', () => {
  test.each([false, true])('replans after a manual match in another tab (intervening local save: %s)', async (localSave) => {
    const plan = await planImport(rows(row('2026-03-01', -100, 'Shop')), file(), into('chk'), at)
    vi.stubGlobal('BroadcastChannel', undefined)
    vi.resetModules()
    const other = await import('@/core/store')
    try {
      await other.useLedger.getState().load()
      const manual = tx({ date: '2026-03-01', amount: 100 })
      await other.useLedger.getState().commit('Manual', [write('transactions', manual)])
      if (localSave) await useLedger.getState().updateSettings({ name: 'Local' })
      expect(txs()).toEqual([])
      const result = await applyImport(plan, {}, at)
      await useLedger.getState().load()
      expect(txs()).toEqual([manual])
      expect(result.status).toBe('changed')
      expect(now().importBatches).toEqual([])
      expect(await readCold()).toEqual({ sourceRecords: [], auditLog: [] })
    } finally {
      other.coldTable('auditLog').db.close()
      vi.unstubAllGlobals()
    }
  })
  test('looks again before it writes', async () => {
    const plan = await planImport(rows(row('2026-03-01', -100, 'A')), file(), into('chk'), at)
    await stale(() => applyImport(plan, {}, at))
    expect(await applyImport(plan, {}, at)).toMatchObject({ status: 'changed' })
    await disk()
    expect(txs()).toHaveLength(1)
    await stale(() => sync('1'))
    await expect(sync('1')).rejects.toMatchObject({ code: 'stale-checkpoint' })
    await disk()
  })
  test('does not lose what the other one edited', async () => {
    const { batchId } = await put(rows(row('2026-03-01', -100, 'A'), row('2026-03-02', -200, 'B')), into('chk'))
    await stale(() => useLedger.getState().commit('Edit', [write('transactions', { ...txs()[0], notes: 'mine' })]))
    await applyRollback(batchId!, {}, TODAY)
    await disk()
    expect(txs().map((t) => t.notes)).toEqual(['mine'])
  })
  test('does not undo, repair or import twice', async () => {
    const { batchId } = await put(batch({ holdings: [{ security: vti, date: '2026-03-31', quantity: '16', original: {} }], activities: [act('2026-02-01', 'buy', { security: vti, quantity: '6', cash: -600 })] }), into('inv'))
    await stale(() => applyRollback(batchId!, {}, TODAY))
    await expect(applyRollback(batchId!, {}, TODAY)).rejects.toMatchObject({ code: 'not-allowed' })

    const { data, cold } = saved.late as unknown as { data: LedgerData; cold: ColdData }
    await useLedger.getState().replaceAll(structuredClone(data), structuredClone(cold))
    await failOnce(() => repairHistory(['conn']))
    await stale(() => repairHistory(['conn']))
    expect(await repairHistory(['conn'])).toEqual({})
    const once = shares()
    await useLedger.getState().updateSettings({ name: 'x' })
    await disk()
    expect(shares()).toEqual(once)
    expect(now().importBatches.filter((b) => b.format === 'history')).toHaveLength(1)
  })
})

describe('an edit made while an update is being written', () => {
  const link = { sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'a', accountId: 'chk', name: 'A', lastSeenAt: 1 }] }
  const proto = Object.getPrototypeOf(coldTable('auditLog'))
  /** Edits at one of the writes to disk. Returns how many writes there were in all. */
  const editing = async (nth: number, edit: () => unknown, work: () => Promise<unknown>) => {
    const real = proto.bulkPut
    let n = 0
    const spy = vi.spyOn(proto, 'bulkPut').mockImplementation(function (this: unknown, ...a: unknown[]) {
      if (++n === nth) Dexie.ignoreTransaction(edit as () => void)
      return real.apply(this, a)
    })
    try { await work() } finally { spy.mockRestore() }
    return n
  }
  const posted = () => storeSync({ connection: now().connections[0], batch: batch({ accounts: [{ externalId: 'a', name: 'A' }], transactions: [row('2026-03-02', -1200, 'Cafe', { account: 'a', externalId: 'new', replaces: 'old' })], removed: ['old'] }), patch: { checkpoint: '2' } }, at)
  const pending = async () => {
    await start(link)
    await storeSync({ connection: now().connections[0], batch: batch({ accounts: [{ externalId: 'a', name: 'A' }], transactions: [row('2026-03-01', -1000, 'Cafe', { account: 'a', externalId: 'old', pending: true })] }), patch: { checkpoint: '1' } }, at)
  }
  const commit = (...c: Parameters<typeof write>[]) => useLedger.getState().commit('Edit', c.map((x) => write(...x)))

  test('keeps both, at whichever write it happens', async () => {
    await pending()
    const writes = await editing(0, () => undefined, posted)
    expect(writes).toBeGreaterThan(3)
    for (let nth = 1; nth <= writes; nth++) {
      await pending()
      let edited = false
      await editing(nth, () => { if (!edited) { edited = true; void commit(['transactions', { ...txs()[0], notes: 'mine' }]) } }, posted)
      expect(txs(), `write ${nth}`).toMatchObject([{ amount: 1200, status: 'cleared', notes: 'mine' }])
      await disk()
      await checked()
    }
  })
  test('of an account does not bring back its old starting balance', async () => {
    await start({ ...link, accounts: snapshot().accounts.map((a) => (a.id === 'chk' ? { ...a, openingDate: '2026-02-01' } : a)) })
    const work = async () => applyImport(await planImport(rows(row('2026-01-10', -5_000, 'Early')), file(), into('chk'), at), {}, at)
    const total = () => balanceAt(now(), 'chk', TODAY)
    const before = total()
    let edited = false
    await editing(1, () => { if (!edited) { edited = true; void commit(['accounts', { ...now().accounts.find((a) => a.id === 'chk')!, name: 'Renamed' }]) } }, work)
    expect(now().accounts.find((a) => a.id === 'chk')).toMatchObject({ name: 'Renamed' })
    const kept = total()
    await disk()
    expect([before - 5_000, before]).toContain(kept)
    // The same import without an edit gives the same balance.
    await start({ ...link, accounts: snapshot().accounts.map((a) => (a.id === 'chk' ? { ...a, openingBalance: 100_000, openingDate: '2026-02-01' } : a)) })
    await work()
    expect(total()).toBe(kept)
  })
  test('that deletes the account leaves nothing behind without one', async () => {
    await start(link)
    let edited = false
    await editing(1, () => { if (!edited) { edited = true; void useLedger.getState().commit('Delete', [del('accounts', 'chk'), write('sourceAccounts', { ...now().sourceAccounts[0], accountId: undefined })]) } }, () => sync('1'))
    expect(now().accounts.some((a) => a.id === 'chk')).toBe(false)
    expect(txs()).toEqual([])
    await disk()
  })
  test('a commit that fails at the very end puts the screen back to what is on disk', async () => {
    await start(link)
    const before = books()
    const db = coldTable('auditLog').db as unknown as { transaction: (...a: unknown[]) => Promise<unknown> }
    const real = db.transaction.bind(db)
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce((...a: unknown[]) => real(a[0], a[1], async () => {
      await (a[2] as () => Promise<void>)()
      throw new Error('disk full')
    }))
    await expect(sync('1')).rejects.toMatchObject({ code: 'not-saved' })
    spy.mockRestore()
    expect(books()).toEqual(before)
    expect(hasUnsavedChanges()).toBe(false)
    await disk()
  })
})
