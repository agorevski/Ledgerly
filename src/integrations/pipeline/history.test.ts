import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { addDays } from '@/core/dates'
import { tradeToActivity, type LegacyTrade } from '@/core/legacy'
import { del, newId, put as write, type Change, type ColdData } from '@/core/ledger'
import { readCold, useLedger } from '@/core/store'
import type { ISODate, LedgerData } from '@/core/types'
import { balances, investmentBook, investmentReturn, netWorth, openLots, positions, worthChange } from '@/engine'
import type { SourceActivity, SourceBatch, SourceHolding } from '@/integrations/core'
import { account } from '@/engine/fixtures'
import { act, batch, checked, into, now, put, start } from './fixtures'
import { isPosition, statedCounts, withStatedShares } from './positions'
import saved from './pushed-ledger.json'
import { buildSteps } from './build'
import { loadKnown } from './known'
import { planSteps } from './plan'
import { runSteps } from './steps'
import type { PlanInput } from './types'
import { applyRollback, connectAccounts, heldRows, repairHistory, storeSync } from './index'

const planBatch = (input: PlanInput) => runSteps(planSteps(input))

/* What a source holds but never explained: where those shares are placed in time, and what must never change by it. */

const T = '2026-12-27'
const FROM = '2024-12-27'
const etf = (symbol: string) => ({ externalId: `sec-${symbol}`, symbol, name: `${symbol} fund`, kind: 'etf' as const })
const held = (account: string, symbol: string, quantity: string, price: string, date = T, more: Partial<SourceHolding> = {}): SourceHolding =>
  ({ original: { symbol, quantity }, account, security: etf(symbol), date, quantity, price, value: Math.round(Number(quantity) * Number(price) * 100), ...more })
const did = (account: string, id: string, date: ISODate, kind: SourceActivity['kind'], symbol: string, more: Partial<SourceActivity> = {}) =>
  act(date, kind, { account, externalId: id, security: etf(symbol), ...more })

const link = async (totals: Record<string, number>) => {
  await start({ accounts: [], connections: [] })
  const infos = Object.entries(totals).map(([externalId, balance]) => ({ externalId, name: `Account ${externalId}`, kind: 'investment' as const, balance }))
  await connectAccounts({ id: 'c', providerId: 'plaid', name: 'Broker', status: 'connected', createdAt: 1, schedule: 'manual' }, infos, Object.fromEntries(infos.map((i) => [i.externalId, { create: { name: i.name, kind: i.kind } }])))
}
let step = 0
const sync = async (b: Partial<SourceBatch>, totals: Record<string, number>, today = T) => {
  const accounts = Object.entries(totals).map(([externalId, balance]) => ({ externalId, name: `Account ${externalId}`, kind: 'investment' as const, balance }))
  const connection = now().connections[0]
  const r = await storeSync({ connection, batch: batch({ accounts, checkpoint: `c${++step}`, ...b }), patch: { checkpoint: `c${step}` } }, { today })
  await checked()
  return r
}
const full = (date: ISODate, ...accounts: string[]) => accounts.map((account) => ({ account, date }))
const worth = (...dates: ISODate[]) => dates.map((d) => netWorth(now(), d).net)
const shares = (date = T) => Object.fromEntries(positions(now(), date).map((p) => [p.holding.symbol, p.quantity]))
const starts = () => now().activities.filter((a) => isPosition(a.id)).map((a) => [now().holdings.find((h) => h.id === a.holdingId)!.symbol, a.date, a.kind, a.quantity]).sort()
beforeEach(() => link({ x: 210_000_000 }))

describe('a first synchronisation of shares that were held for years', () => {
  // OLD: 10,000 at $200 and no activity. ACT: 1,000 at $100, of which 10 were bought for $80 on 2 March.
  const holdings = [held('x', 'OLD', '10000', '200'), held('x', 'ACT', '1000', '100')]
  const activities = [did('x', 'a1', '2026-03-02', 'buy', 'ACT', { quantity: '10', price: '80', cash: -80_000 })]

  test('counts them from before the activity begins', async () => {
    const r = await sync({ holdings, activities, activityFrom: full(FROM, 'x') }, { x: 210_000_000 })
    expect(starts()).toEqual([['ACT', '2024-12-26', 'transfer-in', '990'], ['OLD', '2024-12-26', 'transfer-in', '10000']])
    // Before 2 March: 10,000 × 200 + 990 × 80 + $800 in cash = 2,080,000. After it 1,000 × 80, until today's price of 100.
    expect(worth('2024-12-25', '2024-12-26', '2026-03-01', '2026-03-02', '2026-12-26', T)).toEqual([0, 208_000_000, 208_000_000, 208_000_000, 208_000_000, 210_000_000])
    expect(netWorth(now(), '2026-12-26').estimated).toBe(true)
    // Nothing is new during the last year, and what prices were then is not known, so neither is the return.
    expect(worthChange(now(), '2025-12-27', T)).toMatchObject({ tracked: 0, change: 2_000_000, estimated: true })
    expect(investmentReturn(now(), '2025-12-28', T)).toMatchObject({ gain: null, ratio: null, unknown: 'prices', knownFrom: T })
    // When they were bought and what they cost stays unknown.
    const old = now().holdings.find((h) => h.symbol === 'OLD')!
    expect(openLots(now(), old.id, T)).toMatchObject([{ cost: null, gain: null, arrived: '2024-12-26' }])
    expect(openLots(now(), old.id, T)[0].acquired).toBeUndefined()
    expect(now().holdings.flatMap((h) => h.prices)).toHaveLength(2)
    expect(r.report.warnings.join()).toContain('held before the first activity')
    // The same data again changes nothing.
    const before = now()
    await sync({ holdings, activities, activityFrom: full(FROM, 'x') }, { x: 210_000_000 })
    expect([now().activities, now().accounts]).toEqual([before.activities, before.accounts])
  })

  test('without a complete read they are only known from today, and are not a gain', async () => {
    await sync({ holdings: [holdings[0]] }, { x: 200_000_000 })
    expect(starts()).toEqual([['OLD', T, 'transfer-in', '10000']])
    expect(worthChange(now(), '2025-12-27', T)).toMatchObject({ tracked: 200_000_000, change: 0 })
    expect(investmentReturn(now(), '2025-12-28', T)).toMatchObject({ gain: 0 })
  })

  test('cash that was there all along is counted from before as well', async () => {
    await sync({ holdings: [holdings[0]], activityFrom: full(FROM, 'x') }, { x: 203_000_000 })
    expect(worth('2024-12-25', '2024-12-26', T)).toEqual([0, 203_000_000, 203_000_000])
  })
})

test('older history that arrives over several days moves the start back, and never today', async () => {
  const totals = { x: 1_000_000 }
  const buys = [did('x', '1', '2026-11-02', 'buy', 'ACT', { quantity: '10', price: '90', cash: -90_000 }), did('x', '2', '2025-08-04', 'buy', 'ACT', { quantity: '20', price: '50', cash: -100_000 }), did('x', '3', '2025-02-03', 'sell', 'ACT', { quantity: '5', price: '40', cash: 20_000 })]
  const day = (n: number) => addDays(T, n)
  const seen: unknown[] = []
  const say = (n: number) => seen.push([starts(), shares(day(n)), worth(day(n))[0]])
  // 100 shares at $100. The first day brings one purchase, the next days bring more, and later the read is known to be complete.
  await sync({ holdings: [held('x', 'ACT', '100', '100')], activities: buys.slice(0, 1), activityFrom: full('2026-11-02', 'x') }, totals)
  say(0)
  await sync({ holdings: [held('x', 'ACT', '100', '100', day(1))], activities: buys.slice(0, 2), activityFrom: full('2025-08-04', 'x') }, totals, day(1))
  say(1)
  await sync({ holdings: [held('x', 'ACT', '100', '100', day(8))], activities: buys, activityFrom: full('2025-01-03', 'x') }, totals, day(8))
  say(8)
  expect(seen).toEqual([
    [[['ACT', '2026-11-01', 'transfer-in', '90']], { ACT: '100' }, 1_000_000],
    [[['ACT', '2025-08-03', 'transfer-in', '70']], { ACT: '100' }, 1_000_000],
    [[['ACT', '2025-01-02', 'transfer-in', '75']], { ACT: '100' }, 1_000_000],
  ])
  expect(investmentBook(now()).issues).toEqual([])
  // 75 × $40 before the sale, and cash of $1,700: 10,000 − 100 × 100 = 0 today, + 900 + 1,000 − 200.
  expect(worth('2025-01-02', '2025-02-03')).toEqual([300_000 + 170_000, 280_000 + 190_000])
})

test('sales, splits, closed positions and two accounts', async () => {
  const totals = { x: 1_200_000, y: 500_000 }
  await link(totals)
  const read = {
    holdings: [held('x', 'SPL', '40', '50'), held('x', 'ACT', '100', '100', T, { costBasis: 700_000 }), held('y', 'SPL', '100', '50')],
    activities: [
      did('x', '1', '2025-06-02', 'split', 'SPL', { ratio: '2' }), did('x', '2', '2025-07-01', 'sell', 'SPL', { quantity: '10', price: '60', cash: 60_000 }),
      did('x', '3', '2026-05-04', 'sell', 'GONE', { quantity: '30', price: '100', cash: 300_000 }), did('x', '4', '2026-06-01', 'buy', 'ACT', { quantity: '25', price: '80', cash: -200_000 }),
      did('y', '5', '2025-06-02', 'split', 'SPL', { ratio: '2' }),
    ],
    activityFrom: full(FROM, 'x', 'y'),
  }
  await sync(read, totals)
  // SPL in x: 40 + 10 = 50 after the split, 25 before. GONE: everything that was sold. SPL in y: 100 ÷ 2.
  expect(starts()).toEqual([['ACT', '2024-12-26', 'transfer-in', '75'], ['GONE', '2024-12-26', 'transfer-in', '30'], ['SPL', '2024-12-26', 'transfer-in', '25'], ['SPL', '2024-12-26', 'transfer-in', '50']])
  expect(investmentBook(now()).issues).toEqual([])
  const [x, y] = ['x', 'y'].map((n) => now().sourceAccounts.find((s) => s.externalId === n)!.accountId!)
  expect(balances(now(), T)).toEqual({ [x]: 1_200_000, [y]: 500_000 })
  // x on the first day: 25 × $120, 30 × $100, 75 × $80 and no cash of −1,600: 12,000 − 2,000 − 10,000 − 600 − 3,000 + 2,000 = −1,600.
  expect(balances(now(), '2024-12-26')).toEqual({ [x]: 300_000 + 300_000 + 600_000 - 160_000, [y]: 500_000 })
  // The sale of GONE turned shares into the same amount of cash.
  expect(balances(now(), '2026-05-04')[x] - balances(now(), '2026-05-03')[x]).toBe(0)
  // The stated cost of all 100 shares was $7,000, of which 25 cost $2,000.
  const act1 = positions(now(), T).find((p) => p.holding.symbol === 'ACT')!
  expect([act1.basis, act1.costBasis, act1.unrealised]).toEqual(['known', 700_000, 300_000])
})

test('a holding that an earlier update did not show arrived later, whatever is known about the activity', async () => {
  await sync({ holdings: [held('x', 'OLD', '10', '100', addDays(T, -3))], activityFrom: full(FROM, 'x') }, { x: 100_000 }, addDays(T, -3))
  await sync({ holdings: [held('x', 'OLD', '10', '100'), held('x', 'NEW', '5', '100')], activityFrom: full(FROM, 'x') }, { x: 150_000 })
  expect(starts()).toEqual([['NEW', T, 'transfer-in', '5'], ['OLD', '2024-12-26', 'transfer-in', '10']])
  expect(worthChange(now(), addDays(T, -1), T)).toMatchObject({ tracked: 50_000, change: 0 })
})

/* Ledgers that the version pushed as a70a249 saved itself, made by running that version. */

type Name = keyof typeof saved
const load = async (name: Name, change: (d: LedgerData) => LedgerData = (d) => d) => {
  const { data, cold } = saved[name] as unknown as { data: LedgerData; cold: ColdData }
  await useLedger.getState().replaceAll(change(structuredClone(data)), structuredClone(cold))
}
const again = (): Partial<SourceBatch> => ({
  holdings: [held('inv-a', 'OLD', '10000', '200', T, { costBasis: 90_000_000 }), held('inv-a', 'ACT', '1000', '100'), held('inv-a', 'SPL', '40', '50'), held('inv-b', 'OLD', '250', '200')],
  activities: [
    did('inv-a', 'a1', '2026-03-02', 'buy', 'ACT', { quantity: '10', price: '80', cash: -80_000, description: 'buy ACT' }), did('inv-a', 'a2', '2026-05-04', 'sell', 'GONE', { quantity: '30', price: '100', cash: 300_000, description: 'sell GONE' }),
    did('inv-a', 'a3', '2026-06-01', 'split', 'SPL', { ratio: '2', description: 'split SPL' }), did('inv-a', 'a4', '2025-01-15', 'dividend', 'OLD', { cash: 50_000, description: 'dividend OLD' }),
  ],
  activityFrom: full(FROM, 'inv-a', 'inv-b'),
})
const placed = (date: ISODate) => [['ACT', date, 'transfer-in', '990'], ['GONE', date, 'transfer-in', '30'], ['OLD', date, 'transfer-in', '10000'], ['OLD', date, 'transfer-in', '250'], ['SPL', date, 'transfer-in', '20']]
const named = (name: string) => now().accounts.find((a) => a.name === name)!
/** Shares and value by account, so that the same fund in two accounts stays apart. */
const today = () => [positions(now(), T).map((p) => [now().accounts.find((a) => a.id === p.holding.accountId)!.name, p.holding.symbol, p.quantity].join(' ')).sort(), ['Brokerage', 'Roth IRA', 'Checking', 'Car loan'].map((n) => balances(now(), T)[named(n).id])]
const right = [['Brokerage ACT 1000', 'Brokerage GONE 0', 'Brokerage OLD 10000', 'Brokerage SPL 40', 'Roth IRA OLD 250'], [212_500_000, 5_000_000, 300_000, -900_000]]
const real = () => byId(now().activities.filter((a) => !isPosition(a.id)))
const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))
const books = () => { const d = now(); return { accounts: byId(d.accounts), activities: byId(d.activities), holdings: byId(d.holdings).map((h) => h.symbol) } }
const syncOld = async () => {
  const totals: Record<string, number> = { 'inv-a': right[1][0] as number, 'inv-b': right[1][1] as number, chk: right[1][2] as number, loan: right[1][3] as number }
  const accounts = now().sourceAccounts.map((s) => ({ externalId: s.externalId, name: s.name, kind: s.kind!, balance: totals[s.externalId] }))
  const r = await storeSync({ connection: now().connections[0], batch: batch({ accounts, checkpoint: 'new', ...again() }), patch: { checkpoint: 'new' } }, { today: T })
  await checked()
  return r
}

describe.each(['once', 'late'] as Name[])('a ledger saved by the pushed version (%s)', (name) => {
  test('is put right by the next update, without duplicates, and undo brings it back', async () => {
    await load(name)
    const before = books()
    const rows = real()
    const { batchId } = await syncOld()
    expect(starts()).toEqual(placed('2024-12-26'))
    expect(real()).toEqual(rows)
    expect(today()).toEqual(right)
    // Over the last year nothing in the investment accounts is new.
    const r = worthChange(now(), '2025-12-27', T)
    expect(now().accounts.map((a, i) => [a.name, r.accounts[i].tracked]).sort()).toEqual([['Brokerage', 0], ['Car loan', -900_000], ['Checking', 300_000], ['Roth IRA', 0]])
    expect(named('Brokerage').openingDate).toBe('2024-12-26')
    await applyRollback(batchId!, {}, T)
    expect(books()).toEqual(before)
  })

  test('is put right at once from what is stored, once, and undo brings it back', async () => {
    await load(name)
    const before = books()
    const { batchId } = await repairHistory(['conn'])
    await checked()
    // The earliest stored activity is the dividend of 15 January 2025.
    expect(starts()).toEqual(placed('2025-01-14'))
    expect(today()).toEqual(right)
    expect(await repairHistory(['conn'])).toEqual({})
    // The next update can go further.
    const next = await syncOld()
    expect([starts(), today()]).toEqual([placed('2024-12-26'), right])
    await applyRollback(next.batchId!, {}, T)
    expect(starts()).toEqual(placed('2025-01-14'))
    await applyRollback(batchId!, {}, T)
    expect(books()).toEqual(before)
    // Once undone, it is not done again behind the user's back.
    expect(await repairHistory(['conn'])).toEqual({})
  })

  test('undoing the first update afterwards leaves nothing of it', async () => {
    await load(name)
    await repairHistory(['conn'])
    for (const b of [...now().importBatches].reverse()) if (b.status === 'applied') await applyRollback(b.id, {}, T)
    expect(now().activities).toEqual([])
  })

  test('what the user changed stays: a date, a cost, a purchase price and a starting balance', async () => {
    const mine = (d: LedgerData): LedgerData => {
      const symbol = (id?: string) => d.holdings.find((h) => h.id === id)!.symbol
      return {
        ...d, accounts: d.accounts.map((a) => (a.name === 'Brokerage' ? { ...a, openingDate: '2026-02-01' } : a)),
        activities: d.activities.map((a) => (!isPosition(a.id) ? a : symbol(a.holdingId) === 'OLD' && a.quantity === '10000' ? { ...a, kind: 'buy' as const, date: '2019-05-01', price: '90', costBasis: 90_000_000 } : symbol(a.holdingId) === 'ACT' ? { ...a, costBasis: 1_234_500 } : a)),
      }
    }
    await load(name, mine)
    await repairHistory(['conn'])
    await syncOld()
    const at = (symbol: string, quantity: string) => now().activities.find((a) => isPosition(a.id) && a.quantity === quantity && now().holdings.find((h) => h.id === a.holdingId)!.symbol === symbol)
    expect(at('OLD', '10000')).toMatchObject({ kind: 'buy', date: '2019-05-01', price: '90', costBasis: 90_000_000 })
    if (name === 'once') expect(at('ACT', '990')).toMatchObject({ date: '2024-12-26', costBasis: 1_234_500 })
    expect(named('Brokerage').openingDate).toBe('2026-02-01')
    // With the starting balance as the user wants it, correct share counts would make a wrong total of the doubled ones.
    if (name === 'once') return expect(today()[0]).toEqual(right[0])
    expect(today()[0]).toContain('Brokerage ACT 1010')
    expect(now().importBatches.filter((b) => b.warnings.join().match(/Brokerage was left as it was|Brokerage was not corrected in full|where that changes only days/))).toHaveLength(2)
  })
  test('nothing is repaired for a connection that is not asked about', async () => {
    await load(name)
    const before = books()
    expect(await repairHistory(['other'])).toEqual({})
    expect(books()).toEqual(before)
  })
})

const loadKnownFor = (activities: SourceActivity[]) => loadKnown(batch({ activities }), { connectionId: 'c', kind: 'sync' }, now())

/* A balance that was known before */

describe('activity that explains stated shares leaves today’s total alone', () => {
  // The account held $10,000 on 1 January, and 10 shares worth $1,000 were stated for 31 March.
  const known = (openingDate: ISODate) => start({ accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 1_000_000, openingDate })] })
  const statement = batch({ holdings: [{ original: {}, security: etf('VTI'), date: '2026-03-31', quantity: '10', price: '100', value: 100_000 }] })
  const total = () => balances(now(), T).inv
  test.each([['2026-01-01', 'after'], ['2026-03-01', 'before']])('with a balance known on %s, %s which the purchase was made', async (date) => {
    await known(date)
    await put(statement, into('inv'), { openings: { inv: 'included' } })
    expect(total()).toBe(1_000_000)
    // Bought in two parts, at another price than on the statement.
    await put(batch({ activities: [act('2026-02-02', 'buy', { security: etf('VTI'), quantity: '4', price: '90', cash: -36_000 })] }), into('inv'))
    expect([total(), shares()]).toEqual([1_000_000, { VTI: '10' }])
    await put(batch({ activities: [act('2026-02-03', 'buy', { security: etf('VTI'), quantity: '6', price: '95', cash: -57_000 })] }), into('inv'))
    expect([total(), shares(), starts()]).toEqual([1_000_000, { VTI: '10' }, []])
    // What happened after the statement is new.
    await put(batch({ activities: [act('2026-04-02', 'sell', { security: etf('VTI'), quantity: '10', price: '110', cash: 110_000 })] }), into('inv'))
    expect([total(), shares()]).toEqual([1_010_000, { VTI: '0' }])
  })
})

test('undoing a purchase that the pushed version had counted twice leaves the stated count', async () => {
  // As that version saved it: 10 shares stated, and the purchase of the same 10 added beside them.
  await start()
  await put(batch({ holdings: [{ original: {}, security: etf('VTI'), date: '2026-03-31', quantity: '10' }] }), into('inv'))
  const alone = now().activities
  const { batchId } = await put(batch({ activities: [act('2026-02-02', 'buy', { security: etf('VTI'), quantity: '10', price: '90', cash: -90_000 })] }), into('inv'))
  await useLedger.getState().commit('As before', alone.map((a) => write('activities', a)))
  expect(shares()).toEqual({ VTI: '20' })
  await applyRollback(batchId!, {}, T)
  expect(shares()).toEqual({ VTI: '10' })
})

test('a year of daily updates does not hold up the page', async () => {
  const symbols = Array.from({ length: 20 }, (_, i) => `F${i}`)
  const first = '2025-12-01'
  await link({ x: 0 })
  const activities = Array.from({ length: 2000 }, (_, i) => did('x', `t${i}`, addDays('2025-01-01', i % 330), 'buy', symbols[i % 20], { quantity: '1', price: '10', cash: -1000 }))
  await sync({ holdings: symbols.map((s) => held('x', s, '150', '10', first)), activities, activityFrom: full('2025-01-01', 'x') }, { x: 3_000_000 }, first)
  const accountId = now().accounts[0].id
  const byHolding = new Map(now().holdings.map((h) => [h.symbol, h.id]))
  const facts = Array.from({ length: 365 }, (_, d) => symbols.map((s) => ({ id: `r${d}${s}`, batchId: now().importBatches[0].id, kind: 'holding' as const, sourceAccountId: now().sourceAccounts[0].id, fingerprint: `${now().sourceAccounts[0].id}|${addDays(first, d + 1)}|h|${s}|150||`, original: {}, outcome: 'created' as const, targetId: byHolding.get(s)!, applied: { holdingId: byHolding.get(s)!, date: addDays(first, d + 1), quantity: '150' } }))).flat()
  await useLedger.getState().replaceAll(now(), { ...(await readCold()), sourceRecords: [...(await readCold()).sourceRecords, ...facts] })
  const late = addDays(first, 366)
  const known = await loadKnownFor(activities)
  let longest = 0
  const plan = planBatch({ batch: batch({ accounts: [{ externalId: 'x', name: 'Account x' }], activities: symbols.map((s, i) => did('x', `n${i}`, addDays(first, 360), 'buy', s, { quantity: '1', price: '10', cash: -1000 })), holdings: symbols.map((s) => held('x', s, '151', '10', late)) }), source: { connectionId: 'c', kind: 'sync' }, data: now(), known, today: late })
  const steps = buildSteps({ plan, data: now(), known, now: 1, unattended: true })
  const started = performance.now()
  for (let at = performance.now(), s = steps.next(); !s.done; s = steps.next()) { longest = Math.max(longest, performance.now() - at); at = performance.now() }
  expect(known.filter((r) => r.kind === 'holding').length).toBeGreaterThan(7000)
  expect([performance.now() - started < 1500, longest < 250], `${performance.now() - started} ms, ${longest} ms at once`).toEqual([true, true])
  expect(accountId).toBeTruthy()
})

test('undoing an import does not slow down with the square of the rows that wait', async () => {
  const n = 2000
  const doubtful = (d: string) => batch({ transactions: Array.from({ length: n }, (_, i) => ({ date: d, amount: -i - 1, description: `Row ${i}`, confidence: 0.5, original: { i } })) })
  await start()
  const one = await put(doubtful('2026-03-01'), into('chk'))
  await put(doubtful('2026-03-01'), into('chk'))
  const started = performance.now()
  await applyRollback(one.batchId!, {}, T)
  expect(performance.now() - started).toBeLessThan(1500)
  expect(await heldRows()).toHaveLength(n)
}, 60_000)

/* Entries typed by hand */

describe('a purchase typed by hand behind stated shares', () => {
  /** Typed as a trade by an earlier version, and moved into activities since. */
  const trade = (more: Partial<LegacyTrade> = {}) => tradeToActivity({ id: 'mine', holdingId: now().holdings[0].id, date: '2026-02-02', kind: 'buy', shares: 4, price: 5000, fee: 0, ...more }, now().holdings[0].accountId)
  test('by an earlier version, with nothing to check the total against, is left alone and mentioned', async () => {
    await start()
    const statement = (date: ISODate) => batch({ holdings: [{ ...held('', 'OLD', '10', '100', date), account: undefined }] })
    await put(statement('2026-03-31'), into('inv'))
    await useLedger.getState().commit('Typed', [write('activities', trade())])
    const total = balances(now(), T).inv
    const report = await put(statement('2026-04-30'), into('inv'))
    expect([shares(), balances(now(), T).inv]).toEqual([{ OLD: '14' }, total])
    expect(report.quantities).toMatchObject([{ stated: '10', calculated: '14' }])
    expect(report.warnings.join()).toContain('not corrected in full')
  })
  test('is taken into account by a complete read as well', async () => {
    await sync({ holdings: [held('x', 'OLD', '10', '100')], activityFrom: full(FROM, 'x') }, { x: 100_000 })
    await useLedger.getState().commit('Typed', [write('activities', trade({ alreadyOwned: true }))])
    await sync({ holdings: [held('x', 'OLD', '10', '100', addDays(T, 1))], activityFrom: full(FROM, 'x') }, { x: 100_000 }, addDays(T, 1))
    expect([starts(), shares()]).toEqual([[['OLD', '2024-12-26', 'transfer-in', '6']], { OLD: '10' }])
  })
})

describe('activity typed in the app', () => {
  const type = (kind: 'buy' | 'sell', date: ISODate, quantity: string, cash: number) => ({ id: `mine-${kind}`, accountId: 'inv', holdingId: now().holdings[0].id, date, kind, quantity, cash, fee: 0, createdAt: 9 })
  const settled = async (...changes: Change[]) => { await useLedger.getState().commit('Typed', withStatedShares(now(), changes, statedCounts((await readCold()).sourceRecords), { createId: newId, now: 1 })); await checked() }
  test('explains stated shares, and deleting it brings them back, with the same total all along', async () => {
    await start({ accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 500_000, openingDate: '2026-01-01' })] })
    await put(batch({ holdings: [{ original: {}, security: etf('VTI'), date: '2026-03-31', quantity: '10', price: '100', value: 100_000 }] }), into('inv'), { openings: { inv: 'included' } })
    const before = now()
    await settled(write('activities', type('buy', '2026-02-02', '4', -30_000)))
    expect([shares('2026-02-02'), shares(), balances(now(), T).inv]).toEqual([{ VTI: '4' }, { VTI: '10' }, 500_000])
    await settled(write('activities', type('sell', '2026-04-20', '3', 33_000)))
    // A later sale is news: 7 × 100 in shares, 4,000 + 330 in cash.
    expect([shares(), balances(now(), T).inv]).toEqual([{ VTI: '7' }, 503_000])
    await settled(del('activities', 'mine-sell'))
    await settled(del('activities', 'mine-buy'))
    expect([shares('2026-02-02'), shares(), now().accounts]).toEqual([{ VTI: '0' }, { VTI: '10' }, before.accounts])
  })
  test('stated shares that the user deletes stay away', async () => {
    await start()
    await put(batch({ holdings: [{ original: {}, security: etf('VTI'), date: '2026-03-31', quantity: '10' }] }), into('inv'))
    await settled(del('activities', now().activities[0].id))
    expect(now().activities).toEqual([])
  })
})

/* Random histories */

const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const SEEDS = Number(process.env.SEEDS) || 60
test('whatever arrives in whatever order, share counts, cash and today’s value are what the institution stated', async () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = random(seed * 104729)
    const pick = (n: number) => Math.floor(next() * n)
    /** What really happened, worked out here without the engine. Everything before `from` is hidden from the source. */
    const from = addDays(T, -700)
    const accounts = ['x', 'y'].slice(0, 1 + pick(2))
    const truth = accounts.flatMap((account) => ['AAA', 'BBB', 'CCC'].slice(0, 1 + pick(3)).flatMap((symbol) => {
      let count = pick(4) ? 1 + pick(50) : 0
      const first = count
      const price = 1 + pick(90)
      const rows = Array.from({ length: pick(6) }, (_, i) => {
        const date = addDays(from, 5 + i * 100 + pick(90))
        const kind = count && !pick(5) ? 'split' as const : count > 1 && pick(2) ? 'sell' as const : 'buy' as const
        const n = kind === 'sell' ? (pick(3) ? 1 + pick(count - 1) : count) : 1 + pick(20)
        count = kind === 'split' ? count * 2 : kind === 'sell' ? count - n : count + n
        const id = `${account}${symbol}${i}`
        return did(account, id, date, kind, symbol, kind === 'split' ? { ratio: '2' } : { quantity: String(n), price: String(price), cash: (kind === 'buy' ? -1 : 1) * n * price * 100 })
      })
      return [{ account, symbol, first, count, price, rows }]
    }))
    const cash = Object.fromEntries(accounts.map((a) => [a, pick(100_000)]))
    const totals = Object.fromEntries(accounts.map((a) => [a, cash[a] + truth.reduce((s, t) => s + (t.account === a ? t.count * t.price * 100 : 0), 0)]))
    await link(totals)
    const trail: string[] = []
    const say = () => `seed ${seed}: ${trail.join(', ')}`
    const holds = (date: ISODate) => {
      const ids = new Map(now().sourceAccounts.map((s) => [s.externalId, s.accountId!]))
      for (const a of accounts) expect([a, balances(now(), date)[ids.get(a)!]], say()).toEqual([a, totals[a]])
      const count = (t: (typeof truth)[number]) => positions(now(), date).find((p) => p.holding.symbol === t.symbol && p.holding.accountId === ids.get(t.account))?.quantity ?? '0'
      for (const t of truth) expect([t.account, t.symbol, count(t)], say()).toEqual([t.account, t.symbol, String(t.count)])
    }
    const all = truth.flatMap((t) => t.rows)
    // The newest activity comes first, and sometimes the source says how far back it reaches.
    const cuts = [...Array.from({ length: 1 + pick(3) }, () => addDays(from, pick(700))).sort().reverse(), from]
    const ids: string[] = []
    for (const [i, cut] of cuts.entries()) {
      const date = addDays(T, i)
      const known = i === cuts.length - 1 || pick(3) > 0
      trail.push(`since ${cut}${known ? '' : ' unsaid'}`)
      const { batchId } = await sync({
        holdings: truth.filter((t) => t.count).map((t) => held(t.account, t.symbol, String(t.count), String(t.price), date)), activities: all.filter((r) => r.date >= cut), ...(known ? { activityFrom: full(cut, ...accounts) } : {}),
      }, totals, date)
      if (batchId) ids.push(batchId)
      holds(date)
    }
    // With everything read, the past is as it was, apart from prices nobody knows.
    const accountOf = new Map(now().sourceAccounts.map((s) => [s.externalId, s.accountId!]))
    for (const t of truth) {
      const p = positions(now(), addDays(from, -1)).find((x) => x.holding.symbol === t.symbol && x.holding.accountId === accountOf.get(t.account))
      expect([t.account, t.symbol, p?.quantity ?? '0'], say()).toEqual([t.account, t.symbol, String(t.first)])
    }
    expect(investmentBook(now()).issues, say()).toEqual([])
    expect(now().activities.filter((a) => !isPosition(a.id)).length, say()).toBe(all.length)
    // Undoing everything, in any order, leaves nothing.
    while (ids.length) await applyRollback(ids.splice(pick(ids.length), 1)[0], {}, T)
    expect(now().activities, say()).toEqual([])
  }
}, 3_600_000)

test('the source records of the pushed version are still there after a repair', async () => {
  await load('once')
  const before = (await readCold()).sourceRecords
  await repairHistory(['conn'])
  expect((await readCold()).sourceRecords).toEqual(before)
})
