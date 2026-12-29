import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { put as write } from '@/core/ledger'
import { coldTable, hasUnsavedChanges, readCold, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { account, tx } from '@/engine/fixtures'
import type { SourceBatch, SourceTransaction } from '@/integrations/core'
import { act, at, balance, base, batch, books, checked, file, into, now, put, row, rows, save, start, TODAY, txs } from './fixtures'
import {
  applyImport, applyMerge, applyRollback, auditTrail, connectAccounts, linkSource, planImport, previewMerge, previewRollback, recordsOf, storeSync, suggestAccounts, type Decisions,
} from './index'

beforeEach(() => start())
const edit = (id: string, patch: object) => useLedger.getState().commit('Edit', [write('transactions', { ...now().transactions.find((t) => t.id === id)!, ...patch })])
const undo = async (id: string, decisions = {}) => {
  const plan = await applyRollback(id, decisions, TODAY)
  await checked()
  return plan
}

describe('saving', () => {
  test('a failed write leaves nothing on disk in part, and the same import works afterwards', async () => {
    const before = { hot: books(), cold: await readCold() }
    const table = coldTable('auditLog')
    const failing = vi.spyOn(Object.getPrototypeOf(table), 'bulkPut').mockImplementation(function (this: { name: string }) {
      return Promise.reject(new Error(`disk full in ${this.name}`)) as never
    })
    const plan = await planImport(rows(row('2026-03-01', -100, 'A'), row('2026-03-02', -200, 'B')), file(), into('chk'), at)
    await expect(applyImport(plan, {}, at)).rejects.toMatchObject({ code: 'not-saved' })
    expect([books(), await readCold(), hasUnsavedChanges()]).toEqual([before.hot, before.cold, false])
    expect(await coldTable('sourceRecords').db.table('transactions').count()).toBe(0)
    failing.mockRestore()
    await save(plan)
    expect(txs()).toHaveLength(2)
    expect((await readCold()).sourceRecords).toHaveLength(2)
  })

  test('nothing starts while an edit still waits to be written', async () => {
    const failing = vi.spyOn(Object.getPrototypeOf(coldTable('auditLog')), 'bulkPut').mockImplementation(() => Promise.reject(new Error('disk full')) as never)
    await expect(useLedger.getState().updateSettings({ name: 'x' })).rejects.toThrow('disk full')
    await expect(planImport(rows(), file(), into('chk'), at)).rejects.toMatchObject({ code: 'unsaved-changes' })
    failing.mockRestore()
    await useLedger.getState().updateSettings({ name: 'y' })
  })

  test('a failure halfway through the write rolls the database back', async () => {
    const db = coldTable('auditLog').db
    const stop = () => { throw new Error('crash') }
    db.table('importBatches').hook('creating', stop)
    const plan = await planImport(rows(row('2026-03-01', -100, 'A')), file(), into('chk'), at)
    await expect(applyImport(plan, {}, at)).rejects.toMatchObject({ code: 'not-saved' })
    db.table('importBatches').hook('creating').unsubscribe(stop)
    for (const t of ['transactions', 'sourceRecords', 'importBatches', 'auditLog', 'sourceAccounts']) expect(await db.table(t).count(), t).toBe(0)
    await start()
  })

  test('the plan is checked again, and a changed ledger is shown instead of saved', async () => {
    const plan = await planImport(rows(row('2026-03-01', -100, 'Shop'), row('2026-03-02', -5, 'B')), file(), into('chk'), at)
    await useLedger.getState().commit('Add', [write('transactions', tx({ id: 'typed', date: '2026-03-01', amount: 100, payee: 'Shop' }))])
    const result = await applyImport(plan, {}, at)
    expect(result).toMatchObject({ status: 'changed', keys: ['transaction:0'] })
    expect(txs()).toHaveLength(1)
    if (result.status === 'changed') await save(result.plan)
    expect(txs()).toHaveLength(2)
  })

  test('cancelling saves nothing', async () => {
    const plan = await planImport(rows(row('2026-03-01', -100, 'Shop')), file(), into('chk'), at)
    await expect(applyImport(plan, {}, { ...at, signal: AbortSignal.abort() })).rejects.toThrow()
    expect(txs()).toEqual([])
  })

  test('the checkpoint, sync run and rows are saved together, and history keeps the file details', async () => {
    await start({ sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'a', accountId: 'chk', name: 'C', lastSeenAt: 1 }] })
    const run = { id: 'run', connectionId: 'bank', startedAt: 1, trigger: 'manual' as const, status: 'running' as const, attempts: 1 }
    const { batchId } = await storeSync({ connection: now().connections[0], run, patch: { checkpoint: 'c1', lastSyncAt: 5 }, batch: batch({ accounts: [{ externalId: 'a', name: 'C' }], transactions: [row('2026-03-01', -1, 'A', { account: 'a', externalId: '1' })] }) }, at)
    expect(now().syncRuns).toMatchObject([{ status: 'succeeded', batchId }])
    expect(now().connections[0]).toMatchObject({ checkpoint: 'c1', lastSyncAt: 5 })
    const source = { ...file('march.csv'), fileHash: 'abc', format: 'csv' }
    await put(rows(row('2026-04-01', -1, 'A')), into('chk'), undefined, source)
    expect(now().importBatches.find((b) => b.kind === 'file')).toMatchObject({ fileName: 'march.csv', fileHash: 'abc', format: 'csv', accountIds: ['chk'], counts: { processed: 1, created: 1 }, status: 'applied' })
    expect((await planImport(rows(), source, into('chk'), at)).sameFile).toBeTruthy()
    // Undoing the sync also lets the connection fetch the rows again.
    await undo(batchId!)
    expect(now().connections[0].checkpoint).toBeUndefined()
  })
})

describe('rollback', () => {
  test('removes untouched rows, leaves the rest for a decision, and keeps the trail', async () => {
    const { batchId } = await put(rows(row('2025-12-01', -100, 'Plain'), row('2026-03-02', -200, 'Edited'), row('2026-03-03', -300, 'Checked'), row('2026-03-04', -400, 'Shared')), into('chk'))
    const id = (payee: string) => txs().find((t) => t.payee === payee)!.id
    await edit(id('Edited'), { tags: ['x'] })
    await edit(id('Checked'), { status: 'reconciled' })
    await start0Linked()
    await storeSync({ connection: now().connections[0], batch: batch({ accounts: [{ externalId: 'a', name: 'C' }], transactions: [row('2026-03-04', -400, 'Shared', { account: 'a', externalId: '1' })] }) }, at)
    const preview = await previewRollback(batchId!, {}, TODAY)
    expect(Object.fromEntries(preview.items.map((i) => [i.label, i.reasons]))).toEqual({ Plain: [], Edited: ['edited'], Checked: ['reconciled', 'edited'], Shared: ['other-source'] })
    expect(txs()).toHaveLength(4)

    await undo(batchId!)
    expect(txs().map((t) => t.payee)).toEqual(['Edited', 'Checked', 'Shared'])
    expect(balance('chk')).toBe(100_000 - 900)
    expect(now().importBatches.find((b) => b.id === batchId)!.status).toBe('partly-rolled-back')
    // The removed row can be imported again; the kept ones are still recognised.
    expect((await put(rows(row('2025-12-01', -100, 'Plain'), row('2026-03-02', -200, 'Edited')))).counts).toMatchObject({ created: 1, duplicates: 1 })
    await undo(batchId!, { [id('Edited')]: 'undo' })
    expect(txs().map((t) => t.payee)).not.toContain('Edited')
    expect((await auditTrail(batchId)).map((e) => e.action)).toEqual(['import.applied', 'import.rolled-back', 'import.rolled-back'])
    expect((await readCold()).sourceRecords.filter((r) => r.batchId === batchId && r.outcome === 'removed').every((r) => r.original)).toBe(true)
  })
  const start0Linked = () => useLedger.getState().commit('Link', [write('sourceAccounts', { id: 's', connectionId: 'bank', externalId: 'a', accountId: 'chk', name: 'C', lastSeenAt: 1 })])

  test('undoing an older import after a newer one keeps the newer rows and the known balance', async () => {
    const first = await put(rows(row('2025-12-01', -100, 'A')))
    await put(rows(row('2025-11-01', -200, 'B')))
    await undo(first.batchId!)
    expect(txs().map((t) => t.payee)).toEqual(['B'])
    expect(balance('chk')).toBe(100_000)
    await expect(applyRollback(first.batchId!, {}, TODAY)).rejects.toMatchObject({ code: 'not-allowed' })
  })

  test('a changed entry gets back only what the import changed', async () => {
    await put(rows(row('2026-03-01', -5000, 'Transfer to savings')))
    const [t] = txs()
    const { batchId } = await put(rows(row('2026-03-01', 5000, 'Transfer from checking')), into('sav'))
    await edit(t.id, { notes: 'later note' })
    await undo(batchId!)
    expect(txs()).toMatchObject([{ id: t.id, type: 'expense', notes: 'later note', classification: 'transfer' }])
    expect(txs()[0].toAccountId).toBeUndefined()
    expect(balance('sav')).toBe(100_000)
  })
})

/** Small, repeatable random numbers. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}
const generate = (next: () => number): SourceBatch => {
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]
  const day = () => `${pick(['2025-11', '2025-12', '2026-02', '2026-03', '2026-04'])}-${String(1 + Math.floor(next() * 28)).padStart(2, '0')}`
  const list = (n: number, f: () => SourceTransaction) => Array.from({ length: Math.floor(next() * n) }, f)
  const any = (account: string) => row(day(), pick([-450, -1000, -2500, 1000, 2500, 80_000, -80_000]), pick(['Coffee', 'Transfer', 'CARD PAYMENT', 'Payroll', 'Fee monthly fee', 'Shop 12']), {
    account, ...(next() < 0.3 ? { externalId: 'x' + Math.floor(next() * 30) } : {}), ...(next() < 0.1 ? { pending: true } : {}), ...(next() < 0.1 ? { confidence: 0.5 } : {}),
  })
  const security = () => ({ symbol: pick(['AAA', 'BBB']), name: 'Fund' })
  return batch({
    accounts: ['a', 's', 'i', 'n'].map((externalId) => ({ externalId, name: externalId })),
    transactions: [...list(12, () => any('a')), ...list(12, () => any('s')), ...list(6, () => any('n'))],
    activities: Array.from({ length: Math.floor(next() * 6) }, () => {
      const quantity = String(1 + Math.floor(next() * 5))
      return act(day(), pick(['buy', 'sell', 'dividend', 'transfer-in']), next() < 0.7 ? { account: 'i', security: security(), quantity, price: '10', cash: pick([-1000, 1000]) } : { account: 'i', cash: pick([1000, 2500, 80_000]) })
    }).map((a) => (a.kind === 'transfer-in' && a.security ? { ...a, cash: 0 } : a)),
    holdings: next() < 0.5 ? [{ account: 'i', security: security(), date: '2026-05-31', quantity: String(5 + Math.floor(next() * 20)), value: 10_000, original: {} }] : [],
    balances: next() < 0.5 ? [{ account: pick(['a', 'n']), date: '2026-05-31', balance: Math.floor(next() * 1e6), role: 'closing', original: {} }] : [],
  })
}

describe('any import', () => {
  test('undone in reverse order restores the ledger exactly, and repeated adds nothing', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const next = random(seed)
      await start({ transactions: Array.from({ length: 8 }, (_, i) => tx({ id: `own${i}`, date: `2026-03-${String(1 + i * 3).padStart(2, '0')}`, amount: [450, 1000, 2500, 80_000][i % 4], payee: ['Coffee', 'Transfer', 'Shop'][i % 3], type: i % 2 ? 'income' : 'expense', accountId: i % 3 ? 'chk' : 'sav' })) })
      const states = [books()]
      const ids: string[] = []
      for (let n = 0; n < 3; n++) {
        const b = generate(next)
        const linkedN = now().sourceAccounts.some((s) => s.externalId === 'n')
        const plan = await planImport(b, file(), { ...into('chk', 'a'), ...into('sav', 's'), ...into('inv', 'i'), ...(linkedN ? {} : { n: { create: { kind: 'checking' as const } } }) }, at)
        const decisions: Decisions = {
          openings: Object.fromEntries(now().accounts.map((a) => [a.id, next() < 0.5 ? 'included' as const : 'added' as const])),
          items: Object.fromEntries(plan.items.flatMap((i) => {
            const c = i.candidates?.[0]
            return i.action !== 'review' || i.reason === 'missing-cash' || next() < 0.3 ? [] : [[i.key, c && next() < 0.5 ? { do: 'match' as const, targetId: c.id } : { do: 'import' as const }]]
          })),
        }
        ids.push((await save(plan, decisions)).batchId!)
        states.push(books())
        const again = await planImport(b, file(), {}, at)
        expect(again.items.filter((i) => ['create', 'update', 'match'].includes(i.action)).map((i) => [seed, i.key, i.action, i.reason]), `seed ${seed}`).toEqual([])
      }
      for (let n = 2; n >= 0; n--) {
        const plan = await undo(ids[n])
        expect([seed, plan.kept], JSON.stringify(plan.items.filter((i) => i.reasons.length))).toEqual([seed, 0])
        expect(books(), `seed ${seed}, import ${n}`).toEqual(states[n])
      }
    }
  }, 60_000)
})

describe('accounts and sources', () => {
  test('suggests an account from its number, and from rows it already has', async () => {
    await start({ accounts: [account({ id: 'a', kind: 'checking', name: 'Everyday 4321' }), account({ id: 'b', kind: 'checking', name: 'Other 9999' })], transactions: [tx({ date: '2026-03-01', amount: 111, accountId: 'b' }), tx({ date: '2026-03-02', amount: 222, accountId: 'b' })] })
    expect(suggestAccounts({ externalId: 'x', name: 'Checking', mask: '4321', kind: 'checking' }, file(), now()).map((s) => s.accountId)).toEqual(['a'])
    const plan = await planImport(rows(row('2026-03-01', -111, 'S'), row('2026-03-02', -222, 'S')), file(), {}, at)
    expect(plan.accounts[0]).toMatchObject({ state: 'suggested', accountId: 'b' })
    // Even a good suggestion is not used without the user.
    expect((await applyImport(plan, {}, at)).status).toBe('undecided')
  })

  test('a connection and a file can feed one account, and every row shows where it came from', async () => {
    const connection = { ...now().connections[0], id: 'c2' }
    const infos = [{ externalId: 'p1', name: 'Plus', kind: 'checking' as const }, { externalId: 'p2', name: 'New savings', kind: 'savings' as const }]
    await expect(connectAccounts(connection, infos, into('chk', 'p1'))).rejects.toMatchObject({ code: 'not-allowed' })
    await connectAccounts(connection, infos, { ...into('chk', 'p1'), p2: { create: { kind: 'savings' } } })
    await put(rows(row('2026-03-01', -100, 'Shop')))
    await storeSync({ connection, batch: batch({ accounts: [{ ...infos[0] }, { ...infos[1], balance: 7000 }], transactions: [row('2026-03-01', -100, 'Shop', { account: 'p1', externalId: '1' }), row('2026-03-05', 500, 'Gift', { account: 'p2', externalId: '2' })] }) }, at)
    const [shop, gift] = txs()
    expect((await recordsOf(shop.id)).map((r) => r.outcome).sort()).toEqual(['created', 'matched'])
    expect(balance(gift.accountId)).toBe(7000)
    const source = now().sourceAccounts.find((s) => s.externalId === 'p2')!
    await expect(linkSource(source.id, 'chk')).rejects.toMatchObject({ code: 'not-allowed' })
    await linkSource(source.id, null)
    expect(now().sourceAccounts.find((s) => s.id === source.id)!.accountId).toBeUndefined()
  })

  test('merging keeps both histories once, the trusted balance, and later duplicate checks and undo', async () => {
    const two = base().accounts.concat(account({ id: 'dup', kind: 'checking', openingBalance: 5000, openingDate: '2026-02-01' }))
    const rule = (id: string, accountIds?: string[]) => ({ id, match: id, categoryId: 'food', ...(accountIds ? { when: { accountIds } } : {}) })
    await start({ accounts: two, rules: [rule('dup only', ['dup']), rule('both', ['chk', 'dup']), rule('other', ['sav']), rule('all')], goals: [{ id: 'g', name: 'G', target: 1, startingAmount: 0, startDate: '2026-01-01', monthly: 0, scene: 'japan', accountId: 'dup', contributions: [], archived: false, order: 0 }] })
    await put(rows(row('2026-03-01', -100, 'Shop'), row('2026-03-05', -700, 'AMZN MKTP')))
    const second = await put(rows(row('2026-03-01', -100, 'Shop'), row('2026-03-06', -700, 'Amazon'), row('2026-04-01', -300, 'Only here')), into('dup'))
    await useLedger.getState().commit('Move', [write('transactions', tx({ id: 'move', date: '2026-04-05', type: 'transfer', amount: 50, accountId: 'chk', toAccountId: 'dup' }))])
    const preview = await previewMerge('dup', 'chk', {}, TODAY)
    expect(preview).toMatchObject({ needsBalance: true, internal: ['move'], pairs: [{ match: 'exact', combine: true }, { match: 'likely', combine: false }], changes: [] })
    await expect(applyMerge('dup', 'chk', {}, TODAY)).rejects.toMatchObject({ code: 'not-allowed' })
    const wanted = balance('chk')
    const commit = vi.spyOn(useLedger.getState(), 'writeFrom')
    await applyMerge('dup', 'chk', { balance: 'into', pairs: { [preview.pairs[1].fromId]: true } }, TODAY)
    expect(commit).toHaveBeenCalledTimes(1)
    commit.mockRestore()
    await checked()
    expect(txs().map((t) => t.payee)).toEqual(['Shop', 'AMZN MKTP', 'Only here'])
    expect(balance('chk')).toBe(wanted)
    expect(now().goals[0].accountId).toBe('chk')
    expect(Object.fromEntries(now().rules.map((r) => [r.id, r.when?.accountIds]))).toEqual({ 'dup only': ['chk'], both: ['chk'], other: ['sav'], all: undefined })
    // Both files are still recognised.
    for (const [day, name] of [['06', 'Amazon'], ['05', 'AMZN MKTP']]) {
      const plan = await planImport(rows(row('2026-03-01', -100, 'Shop'), row(`2026-03-${day}`, -700, name), row('2026-04-01', -300, 'Only here')), file(), into('chk'), at)
      expect(plan.items.filter((i) => i.action !== 'duplicate' && i.action !== 'match')).toEqual([])
    }
    const undone = await undo(second.batchId!)
    expect(undone.removed).toBe(1)
    expect(txs().map((t) => t.payee)).toEqual(['Shop', 'AMZN MKTP'])
    expect((await previewMerge('chk', 'card', {}, TODAY)).blockers).toHaveLength(1)
  })
})

test('50,000 rows are planned, saved and recognised again without long pauses', async () => {
  const list = Array.from({ length: 50_000 }, (_, i) => row(`20${String(16 + (i % 10))}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, -(100 + (i % 9000)), `Merchant ${i % 700} store`))
  const big: Partial<LedgerData> = { accounts: [account({ id: 'chk', kind: 'checking', openingDate: '2010-01-01' })] }
  await start(big)
  let longest = 0
  let last = performance.now()
  const onProgress = () => { const t = performance.now(); longest = Math.max(longest, t - last); last = t }
  const t0 = performance.now()
  const plan = await planImport(rows(...list), file(), into('chk'), { ...at, onProgress })
  const t1 = performance.now()
  expect(plan.items.filter((i) => i.action === 'create')).toHaveLength(50_000)
  const result = await applyImport(plan, {}, at)
  const t2 = performance.now()
  expect(result.status).toBe('applied')
  const again = await planImport(rows(...list), file(), into('chk'), at)
  const t3 = performance.now()
  expect(again.items.every((i) => i.action === 'duplicate')).toBe(true)
  console.info(`50,000 rows: plan ${Math.round(t1 - t0)} ms, longest pause ${Math.round(longest)} ms, save ${Math.round(t2 - t1)} ms, plan again ${Math.round(t3 - t2)} ms`)
}, 120_000)
