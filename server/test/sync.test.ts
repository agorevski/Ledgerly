import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Connection, SyncRun } from '@/core/types'
import type { SourceBatch } from '@/integrations/core'
import { createSyncEngine } from '@/integrations/sync'
import { start, type Harness } from './harness.ts'
import { accounts, page, plaidError, transaction } from './mock-plaid.ts'

let h: Harness
beforeEach(async () => void (h = await start()))
afterEach(() => h.close())

const sync = (connection: Connection, signal?: AbortSignal) => h.provider.synchronize({ connection, signal })
const next = (connection: Connection, batch: SourceBatch): Connection => ({ ...connection, checkpoint: batch.checkpoint })
const cursors = () => h.plaid.to('/transactions/sync').map((b) => b.cursor)

test('pairs, saves keys, connects and exchanges the token', async () => {
  expect(await h.provider.status()).toMatchObject({ state: 'not-configured' })
  await h.pair()
  expect(await h.provider.status()).toMatchObject({ state: 'not-configured' })
  expect((await h.setup()).status).toBe(200)
  expect(await h.provider.status()).toMatchObject({ state: 'ready' })

  const made = await h.link()
  expect(made).toMatchObject({ name: 'First Test Bank', accounts: [{ externalId: 'acc-checking', balance: 120342, available: 110000, kind: 'checking' }] })
  expect(h.plaid.to('/link/token/create')[0]).toMatchObject({ products: ['transactions'], transactions: { days_requested: 730 } })
  expect(h.plaid.to('/item/public_token/exchange')).toEqual([{ public_token: 'public-sandbox-mock-token' }])
  expect(await h.provider.capabilitiesOf(made.connection)).toEqual(new Set(['connect', 'accounts', 'balances', 'history', 'incremental', 'refresh', 'transactions', 'pending']))
})

test('wrong keys are refused and never replace working ones', async () => {
  await h.pair()
  await h.setup()
  const reply = await h.setup({ secret: 'a-mistyped-secret' })
  expect(reply.json.error.code).toBe('not-configured')
  expect(await h.provider.validateCredentials()).toEqual({ state: 'ready' })
})

test('first sync reads every page, later syncs only what changed', async () => {
  const c = await h.ready()
  const pages: Record<string, ReturnType<typeof page>> = {
    '': page('c1', { has_more: true, added: [transaction('a', 12.34), transaction('b', -1500), transaction('gone', 1)] }),
    c1: page('c2', { added: [transaction('pending', 20, { pending: true })], modified: [transaction('a', 12.35)], removed: [{ transaction_id: 'gone', account_id: 'acc-checking' }] }),
    c2: page('c3', { added: [transaction('posted', 23.5, { pending_transaction_id: 'pending' })], removed: [{ transaction_id: 'pending', account_id: 'acc-checking' }] }),
  }
  h.plaid.on('/transactions/sync', (b) => pages[String(b.cursor ?? '')])

  const first = await sync(c)
  expect(first.transactions.map((t) => [t.externalId, t.amount, t.pending])).toEqual([['a', -1235, false], ['b', 150000, false], ['pending', -2000, true]])
  expect(first.removed).toEqual(['gone'])
  expect(first.balances).toMatchObject([{ balance: 120342, date: '2026-12-26' }])

  const second = await sync(next(c, first))
  expect(second.transactions).toMatchObject([{ externalId: 'posted', replaces: 'pending', amount: -2350, pending: false }])
  expect(second.removed).toEqual(['pending'])
  expect(cursors()).toEqual([undefined, 'c1', 'c2'])
})

test('a change during paging restarts from the original cursor', async () => {
  const c = await h.ready()
  h.plaid.on('/transactions/sync', (b, call) => {
    if (b.cursor === 'mid') return call === 2 ? plaidError('TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION', 'TRANSACTIONS_ERROR') : page('end')
    return page('mid', { has_more: true, added: [transaction(call === 1 ? 'stale' : 'fresh', 1)] })
  })
  const batch = await sync({ ...c, checkpoint: '{"v":1,"cursor":"origin"}' })
  expect(cursors()).toEqual(['origin', 'mid', 'origin', 'mid'])
  expect(batch.transactions.map((t) => t.externalId)).toEqual(['fresh'])
  expect(batch.checkpoint).toContain('"end"')
})

test('nothing ready yet is reported as such, not as an empty account', async () => {
  const c = await h.ready()
  h.plaid.on('/transactions/sync', () => page('', { transactions_update_status: 'NOT_READY' }))
  await expect(sync(c)).rejects.toMatchObject({ code: 'not-ready', retryAfterMs: 30000 })
})

test.each([
  ['expired login', () => plaidError('ITEM_LOGIN_REQUIRED'), { code: 'needs-login' }],
  ['rate limit', () => plaidError('RATE_LIMIT', 'RATE_LIMIT_EXCEEDED', 429, { 'retry-after': '7' }), { code: 'rate-limited', retryAfterMs: 7000 }],
  ['dropped connection', () => 'drop' as const, { code: 'network' }],
  ['institution outage', () => plaidError('INSTITUTION_DOWN', 'INSTITUTION_ERROR'), { code: 'network' }],
  ['not JSON', () => ({ body: '<html>' }), { code: 'unknown' }],
])('%s becomes a provider error', async (_name, reply, expected) => {
  const c = await h.ready()
  h.plaid.on('/transactions/sync', reply)
  const error = await sync(c).catch((e: unknown) => e as Error)
  expect(error).toMatchObject(expected)
  expect((error as Error).message).not.toContain('internal detail')
})

test('an expired login is repaired without a new connection', async () => {
  const c = await h.ready()
  h.plaid.state.itemError = { error_code: 'ITEM_LOGIN_REQUIRED', error_type: 'ITEM_ERROR' }
  await expect(sync(c)).rejects.toMatchObject({ code: 'needs-login' })
  h.plaid.state.itemError = null
  expect((await h.link('banking', c)).id).toBe(c.id)
  expect(h.plaid.to('/link/token/create')[1]).toMatchObject({ access_token: 'access-sandbox-mock-1' })
  expect(h.plaid.to('/link/token/create')[1]).not.toHaveProperty('products')
  expect(h.plaid.state.issued).toBe(1)
})

test('cancelling stops the request to Plaid', async () => {
  const c = await h.ready()
  h.plaid.on('/transactions/sync', () => 'hang')
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 100)
  await expect(sync(c, controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
  h.plaid.on('/transactions/sync', () => page('ok'))
  await expect.poll(() => sync(c).then(() => 'ok', () => 'busy')).toBe('ok')
})

test('a stopped service is told apart from other failures', async () => {
  const c = await h.ready()
  await h.server.close()
  await expect(sync(c)).rejects.toMatchObject({ code: 'service-unavailable' })
  expect(await h.provider.status()).toMatchObject({ state: 'unavailable' })
})

const investment = (id: string, more = {}) => ({
  investment_transaction_id: id, account_id: 'acc-401k', security_id: 's1', date: '2026-12-01', name: id, quantity: 1, amount: 10, price: 10, fees: 0,
  type: 'buy', subtype: 'buy', iso_currency_code: 'USD', unofficial_currency_code: null, ...more,
})
const security = { security_id: 's1', name: 'Test Fund', ticker_symbol: 'TSTFX', type: 'mutual fund', iso_currency_code: 'USD' }
const investments = (all: unknown[], total = all.length) => (b: Record<string, any>) => ({
  body: { accounts: [], securities: [security], total_investment_transactions: total, investment_transactions: all.slice(b.options.offset, b.options.offset + 2), item: {}, request_id: 'r' },
})

test('investments: pages by offset, starts again when the total moves, and keeps every digit', async () => {
  h.plaid.state.products = ['investments']
  h.plaid.state.accounts = [accounts.k401]
  const c = await h.ready('investments')
  expect(h.plaid.to('/link/token/create')[0]).toMatchObject({ products: ['investments'] })
  const all = ['a', 'b', 'c'].map((id) => investment(id))
  h.plaid.on('/investments/transactions/get', (b, call) => investments(all, call === 2 ? 4 : 3)(b))
  h.plaid.on('/investments/holdings/get', () => ({
    // Written by hand: a JavaScript number would already have lost the last digits.
    body: `{"accounts":[],"item":{},"request_id":"r","securities":[${JSON.stringify(security)}],"holdings":[{"account_id":"acc-401k","security_id":"s1","quantity":0.123456789012345678901,"institution_price":10.10,"institution_value":1.25,"cost_basis":null,"iso_currency_code":"USD","unofficial_currency_code":null}]}`,
  }))
  const batch = await sync(c)
  expect(batch.activities.map((a) => a.externalId)).toEqual(['a', 'b', 'c'])
  expect(h.plaid.to('/investments/transactions/get').map((b) => (b.options as { offset: number }).offset)).toEqual([0, 2, 0, 2])
  expect(batch.holdings[0]).toMatchObject({ quantity: '0.123456789012345678901', price: '10.1', value: 125, costBasis: undefined })
})

const holdingsOf = (...ids: string[]) => ({ body: { accounts: [], holdings: ids.map((id) => ({ account_id: id, security_id: 's1', quantity: 1, institution_price: 10, institution_value: 10, cost_basis: null, iso_currency_code: 'USD', unofficial_currency_code: null })), securities: [security], item: {}, request_id: 'r' } })

test('investments: full history is asked for during the first week and once after it, then an overlapping window', async () => {
  await h.close()
  const day = (n: number) => Date.parse('2026-12-01T12:00:00Z') + n * 86_400_000
  const clock = { now: day(0) }
  h = await start(clock)
  h.plaid.state.products = ['investments']
  h.plaid.state.accounts = [accounts.k401]
  h.plaid.on('/investments/holdings/get', () => holdingsOf('acc-401k'))
  // Older history arrives between the runs.
  let history = [investment('a', { date: '2026-10-05' })]
  h.plaid.on('/investments/transactions/get', (b) => investments(history)(b as never))
  let c = await h.ready('investments')
  const from: unknown[] = []
  for (const n of [0, 5, 10, 20, 21]) {
    clock.now = day(n)
    if (n === 5) history = [...history, investment('b', { date: '2025-01-09' })]
    if (n === 21) h.plaid.state.accounts = [accounts.k401, { ...accounts.k401, account_id: 'acc-new' }]
    const batch = await sync(c)
    from.push(batch.activityFrom?.map((a) => [a.account, a.date]))
    c = next(c, batch)
  }
  expect(h.plaid.to('/investments/transactions/get').filter((b) => !(b.options as { offset: number }).offset).map((b) => b.start_date)).toEqual(['2024-12-01', '2024-12-06', '2024-12-11', '2026-10-12', '2024-12-22'])
  // Complete back to the oldest entry that has arrived, then for two years. A later run that reads only a part says nothing.
  expect(from).toEqual([[['acc-401k', '2026-10-05']], [['acc-401k', '2025-01-09']], [['acc-401k', '2024-12-11']], undefined, [['acc-401k', '2024-12-22'], ['acc-new', '2024-12-22']]])
})

test('investments: a position from an earlier version reads everything once more, and an incomplete read claims nothing', async () => {
  h.plaid.state.products = ['investments']
  h.plaid.state.accounts = [accounts.k401]
  const c = { ...(await h.ready('investments')), checkpoint: '{"v":1,"investments":{"first":"2026-01-01","through":"2026-12-26"}}' }
  h.plaid.on('/investments/holdings/get', () => plaidError('PRODUCT_NOT_READY'))
  h.plaid.on('/investments/transactions/get', (b) => investments([investment('a')])(b as never))
  const late = await sync(c)
  expect(late.activityFrom).toBeUndefined()
  h.plaid.on('/investments/holdings/get', () => holdingsOf('acc-401k'))
  const batch = await sync(next(c, late))
  expect(batch.activityFrom).toEqual([{ account: 'acc-401k', date: h.plaid.to('/investments/transactions/get')[1].start_date }])
  await expect(sync({ ...c, checkpoint: '{"v":1,"investments":{"first":"2026-01-01","through":"2026-12-26","full":"x"}}' })).rejects.toThrow('sync position')
})

test('one late product does not hold back the other, and its position does not move', async () => {
  h.plaid.state.products = ['transactions', 'investments']
  const c = await h.ready('both')
  h.plaid.on('/transactions/sync', () => page('t1', { added: [transaction('a', 1)] }))
  h.plaid.on('/investments/transactions/get', () => plaidError('PRODUCT_NOT_READY'))
  const batch = await sync(c)
  expect(batch.transactions).toHaveLength(1)
  expect(batch.warnings.join()).toMatch(/Investment data is still being collected/)
  expect(JSON.parse(batch.checkpoint!)).toEqual({ v: 1, cursor: 't1' })

  h.plaid.on('/investments/transactions/get', () => plaidError('ITEM_LOGIN_REQUIRED'))
  await expect(sync(c)).rejects.toMatchObject({ code: 'needs-login' })
})

test('disconnect ends the connection at Plaid, and keeps the token if that fails', async () => {
  const c = await h.ready()
  h.plaid.on('/item/remove', () => 'drop')
  await expect(h.provider.disconnect(c)).rejects.toMatchObject({ code: 'network' })
  expect([...h.vault.data.keys()]).toContain(`connection:${c.id}`)

  h.plaid.on('/item/remove', () => undefined)
  await h.provider.disconnect(c)
  expect(h.plaid.state.removed).toEqual(['access-sandbox-mock-1'])
  expect([...h.vault.data.values()].join()).not.toContain('access-sandbox')
  await expect(sync(c)).rejects.toMatchObject({ code: 'unknown' })
})

test('the sync engine stores through the real service and continues from the saved position', async () => {
  let saved = await h.ready()
  const runs: SyncRun[] = []
  const batches: SourceBatch[] = []
  let failStore = true
  const engine = createSyncEngine({
    getProvider: async () => h.provider, getConnection: async () => saved, listConnections: async () => [saved], random: () => 0, locks: null, maxWaitMs: 5000,
    store: async ({ batch, patch }) => {
      if (failStore) throw new Error('disk full')
      batches.push(batch)
      saved = { ...saved, ...patch }
      return { batchId: 'b1' }
    },
    updateConnection: async (_id, patch) => void (saved = { ...saved, ...patch }),
    saveRun: async (run) => void runs.push(run),
  })
  h.plaid.on('/transactions/sync', (b, call) => (call === 1 ? plaidError('INTERNAL_SERVER_ERROR', 'API_ERROR', 500) : page(b.cursor ? 'two' : 'one', { added: [transaction(`t${call}`, 5)] })))

  expect(await engine.sync(saved.id)).toMatchObject({ outcome: 'failed', run: { attempts: 2 } })
  expect(saved.checkpoint).toBeUndefined()
  failStore = false
  expect(await engine.sync(saved.id)).toMatchObject({ outcome: 'succeeded', run: { trigger: 'initial', batchId: 'b1' } })
  expect(await engine.sync(saved.id)).toMatchObject({ outcome: 'succeeded', run: { trigger: 'manual' } })
  expect(cursors()).toEqual([undefined, undefined, undefined, 'one'])
  expect(batches.flatMap((b) => b.transactions.map((t) => t.externalId))).toEqual(['t3', 't4'])
})
