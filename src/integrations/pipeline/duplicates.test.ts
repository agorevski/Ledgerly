import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { put as write, readCold, useLedger } from '@/core/store'
import type { Connection } from '@/core/types'
import { toTransactions, prepareImport } from '@/data/import'
import { tx } from '@/engine/fixtures'
import type { SourceBatch } from '@/integrations/core'
import { act, actions, at, balance, base, batch, books, checked, file, into, now, put, row, rows, save, start, TODAY, txs } from './fixtures'
import { applyRollback, planImport, planReview, storeSync } from './store'

beforeEach(() => start())
const bank = () => now().connections[0] as Connection
const linked = { sourceAccounts: [{ id: 's-bank', connectionId: 'bank', externalId: 'acc', accountId: 'chk', name: 'Checking', lastSeenAt: 1 }] }
const sync = async (b: Partial<SourceBatch>, checkpoint?: string) => {
  const r = await storeSync({ connection: bank(), batch: batch({ accounts: [{ externalId: 'acc', name: 'Checking' }], ...b }), ...(checkpoint ? { patch: { checkpoint } } : {}) }, at)
  await checked()
  return r.report
}
const edit = (id: string, patch: object) => useLedger.getState().commit('Edit', [write('transactions', { ...txs().find((t) => t.id === id)!, ...patch })])

describe('files', () => {
  test('identical purchases in one file are kept, and importing it again changes nothing', async () => {
    const coffee = row('2026-03-02', -450, 'COFFEE BAR 12')
    const b = rows(coffee, coffee, row('2026-03-03', -2000, 'Books'))
    expect((await put(b)).counts).toMatchObject({ processed: 3, created: 3 })
    const before = books()
    const again = await put(b)
    expect(again.counts).toMatchObject({ processed: 3, created: 0, duplicates: 3 })
    expect(books()).toMatchObject({ transactions: before.transactions, accounts: before.accounts })
    // A third equal purchase in a later export is new.
    expect((await put(rows(coffee, coffee, coffee))).counts).toMatchObject({ created: 1, duplicates: 2 })
  })

  test('overlapping exports add only what is new, including a habit just past the overlap', async () => {
    const day = (d: number) => row(`2026-03-${String(d).padStart(2, '0')}`, -450, 'Coffee Bar')
    await put(rows(...[1, 2, 3, 4, 5].map(day)))
    expect((await put(rows(...[4, 5, 6, 7].map(day)))).counts).toMatchObject({ created: 2, duplicates: 2, review: 0 })
    expect(txs()).toHaveLength(7)
  })

  test('a changed description or a small date shift goes to review, never away', async () => {
    await put(rows(row('2026-03-01', -900, 'Lunch'), row('2026-03-02', -4000, 'AMZN MKTP 1'), row('2026-03-05', -7000, 'Garden Centre'), row('2026-03-20', -100, 'Stamp')))
    const plan = await planImport(rows(row('2026-03-01', -900, 'Lunch'), row('2026-03-02', -4000, 'Amazon Marketplace'), row('2026-03-07', -7000, 'Garden Centre'), row('2026-03-20', -100, 'Stamp')), file(), into('chk'), at)
    expect(actions(plan)).toEqual(['duplicate:same-row', 'review:possible', 'review:possible', 'duplicate:same-row'])
    const report = await save(plan, { items: { 'transaction:1': { do: 'match', targetId: plan.items[1].candidates![0].id }, 'transaction:2': { do: 'import' } } })
    expect(report.counts).toMatchObject({ created: 1, duplicates: 3, review: 0 })
    expect(txs()).toHaveLength(5)
    expect(txs().filter((t) => t.payee === 'Amazon Marketplace')).toHaveLength(1)
  })

  test('references: reused with another amount, repeated in one file, and renewed on every download', async () => {
    await put(rows(row('2026-03-01', -100, 'A', { externalId: 'r1' }), row('2026-03-02', -200, 'B', { externalId: 'r2' })))
    const plan = await planImport(rows(
      row('2026-03-09', -999, 'Other', { externalId: 'r1' }), row('2026-03-02', -200, 'B', { externalId: 'x2' }),
      row('2026-03-10', -50, 'C', { externalId: 'r3' }), row('2026-03-10', -50, 'C', { externalId: 'r3' }), row('2026-03-11', -60, 'D', { externalId: 'r3' }),
    ), file(), into('chk'), at)
    expect(actions(plan)).toEqual(['review:amount-changed', 'review:new-id', 'create', 'review:repeated-id', 'create'])
  })

  test('rows imported by the earlier importer and entries typed by hand are recognised', async () => {
    const drafts = [{ line: 1, date: '2026-03-01', amount: -1234, payee: 'Corner Shop' }, { line: 2, date: '2026-03-02', amount: 5000, payee: 'Refund', fitId: 'F1' }]
    const old = toTransactions(prepareImport(drafts, 'chk', base()), { accountId: 'chk', categories: base().categories, now: 1 })
    // The user renamed one since, so only its older import id can identify it.
    await start({ transactions: [{ ...old[0], payee: 'My shop', date: '2026-03-04' }, old[1], tx({ id: 'typed', date: '2026-03-03', amount: 700, payee: 'Baker' })] })
    const report = await put(rows(row('2026-03-01', -1234, 'Corner Shop'), row('2026-03-02', 5000, 'Refund', { externalId: 'F1' }), row('2026-03-03', -700, 'BAKER'), row('2026-03-08', -1, 'New')))
    expect(report.counts).toMatchObject({ created: 1, duplicates: 3, review: 0 })
    expect(txs().find((t) => t.payee === 'My shop')).toBeTruthy()
  })

  test('a row the user deleted or declined does not come back', async () => {
    const b = rows(row('2026-03-01', -100, 'A'), row('2026-03-02', -200, 'B'))
    await put(b, into('chk'), { items: { 'transaction:1': { do: 'skip' } } })
    await useLedger.getState().commit('Delete', [{ table: 'transactions', id: txs()[0].id, row: null }])
    const plan = await planImport(b, file(), into('chk'), at)
    expect(actions(plan)).toEqual(['duplicate:deleted', 'duplicate:declined'])
    expect((await save(plan)).counts.created).toBe(0)
  })

  test('bad rows are rejected with their original, and uncertain ones wait until they are decided', async () => {
    const b = batch({
      transactions: [row('2026-02-30', -100, 'Bad date'), row('2026-03-01', 1.5, 'Bad amount'), row('2026-03-01', -100, 'Euro', { currency: 'EUR' }), row('2026-03-02', -300, 'Blurry', { confidence: 0.6 })],
      errors: [{ message: 'Unreadable', original: ['?'], location: { row: 9 } }],
    })
    const report = await put(b)
    expect(report.counts).toMatchObject({ processed: 5, created: 0, rejected: 4, review: 1 })
    expect(txs()).toEqual([])
    const { sourceRecords } = await readCold()
    expect(sourceRecords.filter((r) => r.outcome === 'rejected').map((r) => r.original)).toContainEqual(['?'])
    // The same file again leaves one row waiting, not two.
    await put(b)
    expect((await readCold()).sourceRecords.filter((r) => r.outcome === 'review')).toHaveLength(1)

    const [review] = await planReview(report.reviewIds, at)
    expect((await save(review, { items: { 'transaction:0': { do: 'import' } } })).counts.created).toBe(1)
    expect(txs()).toMatchObject([{ payee: 'Blurry', amount: 300 }])
    expect((await readCold()).sourceRecords.filter((r) => r.outcome === 'review')).toEqual([])
    expect((await put(rows(row('2026-03-02', -300, 'Blurry')))).counts).toMatchObject({ created: 0, duplicates: 1 })
  })
})

describe('synchronised sources', () => {
  beforeEach(() => start(linked))
  const t = (id: string, date: string, amount: number, description: string, more = {}) => row(date, amount, description, { account: 'acc', externalId: id, ...more })

  test('equal purchases with different ids are both kept, and a repeat of the same data changes nothing', async () => {
    const b = { transactions: [t('1', '2026-03-01', -450, 'Coffee'), t('2', '2026-03-01', -450, 'Coffee')] }
    expect((await sync(b, 'c1')).counts.created).toBe(2)
    expect(bank().checkpoint).toBe('c1')
    const before = books().transactions
    // It is noted, so that undoing the first one keeps what the second one has as well.
    expect((await sync(b, 'c2')).counts).toMatchObject({ created: 0, duplicates: 2 })
    expect(books().transactions).toEqual(before)
    expect((await sync({}, 'c2')).batchId).toBeUndefined()
    expect(bank().checkpoint).toBe('c2')
    expect((await sync({ transactions: [t('3', '2026-03-01', -450, 'Coffee')] })).counts.created).toBe(1)
  })

  test('pending becomes posted without losing what the user changed', async () => {
    await sync({ transactions: [t('p', '2026-03-01', -2000, 'BISTRO HOLD', { pending: true })] })
    const [p] = txs()
    expect(p.status).toBe('pending')
    await edit(p.id, { payee: 'Date night', categoryId: 'food', tags: ['fun'] })
    const report = await sync({ transactions: [t('q', '2026-03-03', -2400, 'BISTRO 44', { replaces: 'p' })], removed: ['p'] })
    expect(txs()).toMatchObject([{ id: p.id, status: 'cleared', amount: 2400, date: '2026-03-03', payee: 'Date night', categoryId: 'food', tags: ['fun'] }])
    expect(report).toMatchObject({ counts: { updated: 1, created: 0, removed: 0 }, conflicts: [{ field: 'payee', yours: 'Date night', theirs: 'BISTRO 44' }] })
    // The next copy is known by its new id and does not raise the conflict again.
    expect((await sync({ transactions: [t('q', '2026-03-03', -2400, 'BISTRO 44')] })).conflicts).toEqual([])
  })

  test('pending without a link is proposed, and both versions in one batch make one row', async () => {
    await sync({ transactions: [t('p', '2026-03-01', -2000, 'Bistro', { pending: true }), t('p2', '2026-03-05', -100, 'Kiosk', { pending: true }), t('q2', '2026-03-06', -100, 'Kiosk', { replaces: 'p2' })] })
    expect(txs().map((x) => x.status).sort()).toEqual(['cleared', 'pending'])
    const report = await sync({ transactions: [t('q', '2026-03-02', -2300, 'Bistro')] })
    expect(report.counts).toMatchObject({ created: 0, review: 1 })
  })

  test('changes update untouched fields only, and splits and reconciled entries keep their amount', async () => {
    await sync({ transactions: [t('1', '2026-03-01', -1000, 'Shop'), t('2', '2026-03-02', -1000, 'Market'), t('3', '2026-03-03', -1000, 'Third')] })
    const [a, b] = txs()
    await edit(a.id, { splits: [{ id: 'x', categoryId: 'food', amount: 400 }, { id: 'y', categoryId: 'home', amount: 600 }] })
    await edit(b.id, { status: 'reconciled' })
    const report = await sync({ transactions: [t('1', '2026-03-04', -1100, 'Shop'), t('2', '2026-03-02', -1200, 'Market'), t('3', '2026-03-03', -1300, 'Third shop')] })
    expect(txs()).toMatchObject([{ amount: 1000, status: 'reconciled' }, { amount: 1300, payee: 'Third shop' }, { date: '2026-03-04', amount: 1000 }])
    expect(report.conflicts.map((c) => c.field)).toEqual(['amount', 'amount'])
  })

  test('removals delete untouched rows and ask about edited, reconciled and shared ones', async () => {
    await put(rows(row('2026-03-04', -400, 'Shared')))
    await sync({ transactions: [t('1', '2026-03-01', -100, 'Plain'), t('2', '2026-03-02', -200, 'Edited'), t('3', '2026-03-03', -300, 'Checked'), t('4', '2026-03-04', -400, 'Shared')] })
    expect(txs()).toHaveLength(4)
    const id = (payee: string) => txs().find((x) => x.payee === payee)!.id
    await edit(id('Edited'), { notes: 'mine' })
    await edit(id('Checked'), { status: 'reconciled' })
    const report = await sync({ removed: ['1', '2', '3', '4', 'never-seen'] })
    expect(report.counts).toMatchObject({ removed: 1, review: 3, duplicates: 1 })
    expect(txs().map((x) => x.payee).sort()).toEqual(['Checked', 'Edited', 'Shared'])
    const [review] = await planReview(report.reviewIds, at)
    await save(review, { items: { 'removal:0': { do: 'remove' } } })
    expect(txs()).toHaveLength(2)
    // A withdrawn id that returns is a new row.
    expect((await sync({ transactions: [t('1', '2026-03-01', -100, 'Plain')] })).counts.created).toBe(1)
  })

  test('two sources of one account: equal rows join, different wording is reviewed, and the ids are remembered', async () => {
    await put(rows(row('2026-03-01', -100, 'Shop'), row('2026-03-02', -5000, 'AMZN MKTP US')))
    const b = { transactions: [t('1', '2026-03-01', -100, 'Shop'), t('2', '2026-03-03', -5000, 'Amazon')] }
    expect((await sync(b)).counts).toMatchObject({ created: 0, duplicates: 1, review: 1 })
    expect(txs()).toHaveLength(2)
    expect((await sync({ transactions: [t('1', '2026-03-02', -100, 'Shop')] })).counts.updated).toBe(1)
  })

  test('rows of an account that is not linked wait and can be brought in later', async () => {
    const other = { accounts: [{ externalId: 'new', name: 'Joint' }], transactions: [row('2026-03-01', -100, 'X', { account: 'new', externalId: '9' })] }
    const report = await sync(other)
    expect(report.counts).toMatchObject({ review: 1, created: 0 })
    const [plan] = await planReview(report.reviewIds, at)
    const chosen = await planImport(plan.batch, plan.source, into('sav', 'new'), at)
    expect((await save(chosen)).counts.created).toBe(1)
    expect(balance('sav')).toBe(99_900)
  })
})

test('two splits on one day in the same words are told apart by their holding, also after an undo', async () => {
  const security = (symbol: string) => ({ symbol, name: `Fund ${symbol}`, kind: 'etf' as const })
  const buy = (s: string) => act('2026-01-06', 'buy', { security: security(s), quantity: s === 'AAA' ? '9' : '1', cash: -1000 })
  const split = (s: string) => act('2026-01-25', 'split', { security: security(s), ratio: '2' })
  const splits = () => now().activities.filter((a) => a.kind === 'split').map((a) => now().holdings.find((h) => h.id === a.holdingId)!.symbol).sort()
  await start()
  await put(batch({ activities: [buy('AAA'), buy('BBB'), split('BBB')] }), into('inv'))
  const { batchId } = await put(batch({ activities: [split('AAA'), split('BBB')] }), into('inv'))
  expect(splits()).toEqual(['AAA', 'BBB'])
  await applyRollback(batchId!, {}, TODAY)
  expect(splits()).toEqual(['BBB'])
  await put(batch({ activities: [split('AAA'), split('BBB')] }), into('inv'))
  await put(batch({ activities: [split('BBB'), split('AAA')] }), into('inv'))
  expect(splits()).toEqual(['AAA', 'BBB'])
})
