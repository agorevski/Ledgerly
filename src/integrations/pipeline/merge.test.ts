import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { put as write } from '@/core/ledger'
import { readCold, useLedger } from '@/core/store'
import { tradeToActivity, type LegacyTrade } from '@/core/legacy'
import type { Activity, Holding, LedgerData } from '@/core/types'
import { investmentBook, positions } from '@/engine'
import { account, tx } from '@/engine/fixtures'
import { act, balance, base, batch, checked, into, now, put, row, rows, start, TODAY, txs } from './fixtures'
import { applyMerge, applyRollback, previewMerge, previewRollback, type MergeOptions } from './index'

const world = (d: Partial<LedgerData> = {}) => start({
  accounts: base().accounts.concat(account({ id: 'dup', kind: 'checking', openingBalance: 100_000, openingDate: '2026-01-01' }), account({ id: 'inv2', kind: 'investment', openingDate: '2026-01-01' })), ...d,
})
beforeEach(() => world())
const merge = async (from: string, to: string, options: MergeOptions = {}) => {
  const plan = await applyMerge(from, to, { balance: 'into', ...options }, TODAY)
  await checked()
  return plan
}
const undo = async (id: string, decisions = {}) => {
  const plan = await applyRollback(id, decisions, TODAY)
  await checked()
  return plan
}
const DAY = '2026-03-01'
const holding = (id: string, accountId: string, symbol = 'VTI'): Holding => ({ id, accountId, symbol, name: symbol, assetClass: 'other', color: '', prices: [] })
const activity = (a: Partial<Activity>): Activity => ({ id: 'a', accountId: 'inv', holdingId: 'h', date: DAY, kind: 'buy', quantity: '10', cash: -100_000, fee: 0, createdAt: 1, ...a })
/** A purchase typed as a trade by an earlier version, as it reads since it was moved into activities. */
const trade = (t: Partial<LegacyTrade> = {}, accountId = 'inv') => tradeToActivity({ id: 't', holdingId: 'h', date: DAY, kind: 'buy', shares: 10, price: 10_000, fee: 0, ...t }, accountId)
const shares = () => Object.fromEntries(now().holdings.map((h) => [h.symbol, investmentBook(now()).holdings.get(h.id)!.held.toNumber()]))

describe('undoing an import after a merge', () => {
  test('keeps an entry typed by hand that the imported copy was combined into', async () => {
    await world({ transactions: [tx({ id: 'own', date: DAY, amount: 100, notes: 'lunch with Ann' })] })
    const { batchId } = await put(rows(row(DAY, -100, 'Shop'), row('2026-03-02', -200, 'Other')), into('dup'))
    await merge('dup', 'chk')
    const undone = await undo(batchId!)
    expect([undone.removed, txs().map((t) => t.id)]).toEqual([1, ['own']])
    expect(txs()[0].notes).toBe('lunch with Ann')
  })
  test('asks before removing an imported row that took in one typed by hand', async () => {
    await world({ transactions: [tx({ id: 'own', accountId: 'dup', date: DAY, amount: 100 })] })
    const { batchId } = await put(rows(row(DAY, -100, 'Shop')))
    await merge('dup', 'chk')
    expect((await previewRollback(batchId!, {}, TODAY)).items).toMatchObject([{ reasons: ['other-source'], decision: 'keep' }])
    await undo(batchId!)
    expect(txs()).toHaveLength(1)
  })
  test('keeps investment activity and trades typed by hand', async () => {
    for (const own of [{ activities: [activity({ id: 'own' })] }, { activities: [trade({ id: 'own' })] }]) for (const [from, to] of [['inv2', 'inv'], ['inv', 'inv2']]) {
      await world({ holdings: [holding('h', 'inv')], ...own })
      const { batchId } = await put(batch({ activities: [act(DAY, 'buy', { security: { symbol: 'VTI', name: 'VTI' }, quantity: '10', price: '100', cash: -100_000 })] }), into('inv2'))
      await merge(from, to)
      expect(shares()).toEqual({ VTI: 10 })
      await undo(batchId!)
      expect(shares(), `${own.activities[0].price ? 'trade' : 'activity'} ${from}`).toEqual({ VTI: 10 })
    }
  })
  test('a merge saved by an earlier version is recognised', async () => {
    await world({ transactions: [tx({ id: 'own', date: DAY, amount: 100 })] })
    const { batchId } = await put(rows(row(DAY, -100, 'Shop')), into('dup'))
    await merge('dup', 'chk')
    const own = now().transactions[0]
    await useLedger.getState().commit('Old', (await readCold()).sourceRecords.map((r) => write('sourceRecords', { ...r, outcome: 'created', applied: { ...(r.applied as object), row: own } })))
    await undo(batchId!)
    expect(txs().map((t) => t.id)).toEqual(['own'])
  })
  test('does not touch the account and holding that others were merged into', async () => {
    await world({ holdings: [holding('h', 'inv')] })
    const { batchId } = await put(batch({ accounts: [{ externalId: 'n', name: 'New', kind: 'investment' }], activities: [act(DAY, 'buy', { account: 'n', security: { symbol: 'VTI', name: 'VTI' }, quantity: '10', price: '100', cash: -100_000 })] }), { n: { create: { kind: 'investment' } } })
    const created = now().accounts.find((a) => a.name === 'New')!
    await merge(created.id, 'inv')
    await undo(batchId!)
    expect([now().holdings.map((h) => h.id), now().accounts.some((a) => a.id === 'inv'), shares()]).toEqual([['h'], true, { VTI: 0 }])
  })
})

describe('purchases typed as trades and as activities', () => {
  test('the same purchase in both forms counts once', async () => {
    const forms = { trade: (id: string, h: string) => trade({ id, holdingId: h }, h === 'h' ? 'inv' : 'inv2'), activity: (id: string, h: string) => activity({ id, holdingId: h, accountId: h === 'h' ? 'inv' : 'inv2' }) }
    for (const a of ['trade', 'activity'] as const) for (const b of ['trade', 'activity'] as const) {
      await world({ holdings: [holding('h', 'inv'), holding('h2', 'inv2')], activities: [forms[a]('x', 'h2'), forms[b]('y', 'h')] })
      const plan = await merge('inv2', 'inv')
      expect(plan.pairs, `${a} ${b}`).toMatchObject([{ fromId: 'x', intoId: 'y', kind: 'investment', match: 'exact', combine: true }])
      expect(plan.shares).toMatchObject([{ symbol: 'VTI', from: '10', into: '10', after: '10' }])
      expect(shares()).toEqual({ VTI: 10 })
    }
  })
  test('a purchase that differs a little is asked about, and the share count shows both answers', async () => {
    await world({ holdings: [holding('h', 'inv'), holding('h2', 'inv2')], activities: [trade({ date: '2026-03-02', fee: 500 }), activity({ id: 'x', holdingId: 'h2', accountId: 'inv2' })] })
    const plan = await previewMerge('inv2', 'inv', { balance: 'into' }, TODAY)
    expect([plan.pairs[0].match, plan.pairs[0].combine, plan.shares[0].after]).toEqual(['likely', false, '20'])
    const joined = await previewMerge('inv2', 'inv', { balance: 'into', pairs: { x: true }, values: { x: { terms: 'into' } } }, TODAY)
    expect([joined.shares[0].after, joined.undecided]).toEqual(['10', 0])
    await merge('inv2', 'inv', { pairs: { x: true }, values: { x: { terms: 'into' } } })
    expect(now().activities).toMatchObject([{ id: 't', date: '2026-03-02', fee: 500, cash: -100_500 }])
  })
  test('a sale that chose a combined purchase as its lot stays valid', async () => {
    await world({ holdings: [holding('h', 'inv'), holding('h2', 'inv2')], activities: [trade(), activity({ id: 'x', holdingId: 'h2', accountId: 'inv2' }), activity({ id: 's', holdingId: 'h2', accountId: 'inv2', kind: 'sell', date: '2026-04-01', quantity: '4', cash: 50_000, lots: [{ activityId: 'x', quantity: '4' }] })] })
    await merge('inv2', 'inv')
    expect(shares()).toEqual({ VTI: 6 })
  })
  test('contributions from different sources are two events', async () => {
    await world({ holdings: [holding('h', 'inv'), holding('h2', 'inv2')], activities: [activity({ id: 'x', holdingId: 'h2', accountId: 'inv2', kind: 'contribution', cash: 0, contribution: 'employer-match' }), activity({ id: 'y', kind: 'contribution', cash: 0, contribution: 'employee-roth' })] })
    expect((await previewMerge('inv2', 'inv', { balance: 'into' }, TODAY)).pairs).toMatchObject([{ match: 'likely', combine: false }])
  })
})

describe('what the user entered', () => {
  test('notes, tags, category and splits move to the row that stays', async () => {
    const splits = [{ id: 's1', categoryId: 'food', amount: 60 }, { id: 's2', categoryId: 'home', amount: 40, note: 'soap' }]
    await world({ transactions: [
      tx({ id: 'x', accountId: 'dup', date: DAY, amount: 100, payee: 'Zed', notes: 'lunch', tags: ['work', 'a'], splits }),
      tx({ id: 'x2', accountId: 'dup', date: '2026-03-02', amount: 200, categoryId: 'food' }),
    ] })
    await put(rows(row(DAY, -100, 'Zed'), row('2026-03-02', -200, 'Shop')))
    const plan = await merge('dup', 'chk')
    expect(plan.pairs.map((p) => p.differences)).toEqual([[], []])
    expect(txs()).toMatchObject([{ notes: 'lunch', tags: ['work', 'a'], splits }, { categoryId: 'food' }])
    expect(txs().every((t) => t.accountId === 'chk' && t.batchId)).toBe(true)
  })
  test('two values that differ are asked about, and nothing is saved before the answer', async () => {
    const two = [tx({ id: 'x', accountId: 'dup', date: DAY, amount: 100, notes: 'mine', tags: ['a'], categoryId: 'food' }), tx({ id: 'y', date: DAY, amount: 100, notes: 'yours', tags: ['b'], categoryId: 'home' })]
    await world({ transactions: two })
    const plan = await previewMerge('dup', 'chk', {}, TODAY)
    expect([plan.undecided, plan.changes, plan.pairs[0].differences.map((d) => [d.field, d.choice])]).toEqual([2, [], [['notes', undefined], ['category', undefined]]])
    await expect(applyMerge('dup', 'chk', {}, TODAY)).rejects.toMatchObject({ code: 'not-allowed' })
    await merge('dup', 'chk', { values: { x: { notes: 'both', category: 'from' } } })
    expect(txs()).toMatchObject([{ id: 'y', notes: 'yours\nmine', tags: ['b', 'a'], categoryId: 'food' }])
  })
  test('a category the user set is proposed over one that was worked out', async () => {
    await world({ rules: [{ id: 'r', match: 'shop', categoryId: 'home' }], transactions: [tx({ id: 'x', accountId: 'dup', date: DAY, amount: 100, categoryId: 'food' })] })
    await put(rows(row(DAY, -100, 'Shop')))
    const plan = await merge('dup', 'chk')
    expect(plan.pairs[0].differences).toMatchObject([{ field: 'category', choice: 'from' }])
    expect(txs()[0].categoryId).toBe('food')
  })
})

describe('other accounts', () => {
  test('a payment that is a transfer in one of the two stays a transfer', async () => {
    for (const [transferIn, expenseIn] of [['dup', 'chk'], ['chk', 'dup']]) for (const [from, to] of [['dup', 'chk'], ['chk', 'dup']]) {
      await world({ transactions: [tx({ id: 'move', type: 'transfer', accountId: transferIn, toAccountId: 'sav', date: DAY, amount: 100, payee: 'To savings' }), tx({ id: 'spend', accountId: expenseIn, date: DAY, amount: 100, payee: 'Payment', categoryId: 'food', notes: 'n' })] })
      const before = balance('sav')
      const [pair] = (await previewMerge(from, to, {}, TODAY)).pairs
      expect(pair).toMatchObject({ match: 'likely', combine: false })
      const plan = await merge(from, to, { pairs: { [pair.fromId]: true } })
      expect(txs()).toMatchObject([{ id: 'move', type: 'transfer', accountId: to, toAccountId: 'sav', notes: 'n' }])
      expect(plan.pairs[0].lost).toMatchObject([{ field: 'category' }])
      expect(balance('sav')).toBe(before)
    }
  })
  test('two transfers with another account both stay, because that account counts both', async () => {
    const move = (id: string, accountId: string, toAccountId: string) => tx({ id, type: 'transfer', accountId, toAccountId, date: DAY, amount: 100, payee: 'Move' })
    await world({ transactions: [move('x', 'dup', 'sav'), move('y', 'chk', 'sav'), move('z', 'dup', 'card')] })
    const before = [balance('sav'), balance('card')]
    const plan = await merge('dup', 'chk', { pairs: { x: true, z: true } })
    expect([plan.pairs, plan.keptTransfers, txs().length]).toEqual([[], [{ fromId: 'x', intoId: 'y' }], 3])
    expect([balance('sav'), balance('card')]).toEqual(before)
  })
})

describe('merging accounts that hold stated share counts', () => {
  const vti = { symbol: 'VTI', name: 'VTI' }
  const statement = (date: string, quantity: string) => batch({ holdings: [{ security: vti, date, quantity, price: '100', value: Number(quantity) * 10_000, original: {} }] })
  const on = (date: string) => positions(now(), date).filter((p) => p.holding.symbol === 'VTI').reduce((n, p) => n + Number(p.quantity), 0)
  test('keeps one series, whatever days they were stated on', async () => {
    for (const [from, to] of [['inv2', 'inv'], ['inv', 'inv2']]) {
      await world()
      await put(statement('2026-03-31', '10'), into('inv'))
      await put(statement('2026-04-30', '12'), into('inv2'))
      const total = balance(to)
      const plan = await merge(from, to)
      expect([on('2026-03-31'), on('2026-04-30'), on(TODAY)], from).toEqual([10, 12, 12])
      expect(plan.shares).toMatchObject([{ after: '12' }])
      expect(balance(to)).toBe(total)
      // The next statement agrees, so nothing changes.
      await put(statement('2026-05-31', '12'), into(to))
      expect([on(TODAY), balance(to)]).toEqual([12, total])
    }
  })
  test('a purchase in one of them explains what the other only stated', async () => {
    await put(batch({ activities: [act('2026-02-02', 'buy', { security: vti, quantity: '10', price: '100', cash: -100_000 })] }), into('inv'))
    await put(statement('2026-03-31', '10'), into('inv2'))
    await merge('inv2', 'inv')
    expect([on('2026-02-02'), on(TODAY), now().activities.length]).toEqual([10, 10, 1])
  })
})
