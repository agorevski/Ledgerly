import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Connection, SyncRun } from '@/core/types'
import { emptyBatch, ProviderError, type Capability, type FetchOptions, type SourceBatch } from '@/integrations/core'
import { backoff, createSyncEngine, nextRunAt, type Locks, type Progress, type StoreInput, type SyncOptions } from '.'

const HOUR = 3_600_000
beforeEach(() => void vi.useFakeTimers({ now: Date.parse('2026-12-27T12:00:00Z') }))
afterEach(() => vi.useRealTimers())

/** Browser-like locks shared by several engines, each standing for a tab. */
const sharedLocks = (): Locks => {
  const held = new Set<string>()
  return {
    request: async (name, _o, work) => {
      if (held.has(name)) return work(null)
      held.add(name)
      try {
        return await work({})
      } finally {
        held.delete(name)
      }
    },
  }
}

const world = (synchronize: (o: FetchOptions, call: number) => Promise<SourceBatch> | SourceBatch) => {
  const w = {
    connections: new Map<string, Connection>(), runs: new Map<string, SyncRun>(), stored: [] as StoreInput[], refreshed: 0, calls: 0, progress: [] as Progress[], locks: sharedLocks(),
    capabilities: new Set<Capability>(['refresh', 'incremental']), storeError: undefined as Error | undefined, refreshError: undefined as ProviderError | undefined,
    add: (more: Partial<Connection> = {}) => {
      const c: Connection = { id: `c${w.connections.size + 1}`, providerId: 'fake', name: 'Fake', status: 'connected', createdAt: Date.now(), schedule: 'daily', ...more }
      w.connections.set(c.id, c)
      return c.id
    },
    tab: (more: Partial<SyncOptions> = {}) => createSyncEngine({
      getProvider: async () => ({
        id: 'fake', name: 'Fake', capabilities: w.capabilities, status: async () => ({ state: 'ready' }),
        requestRefresh: async () => {
          w.refreshed++
          if (w.refreshError) throw w.refreshError
        },
        synchronize: async (o) => synchronize(o, ++w.calls),
      }),
      getConnection: async (id) => w.connections.get(id), listConnections: async () => [...w.connections.values()],
      store: async (input) => {
        if (w.storeError) throw w.storeError
        w.stored.push(input)
        w.connections.set(input.connection.id, { ...w.connections.get(input.connection.id)!, ...input.patch })
        return { batchId: `b${w.stored.length}` }
      },
      updateConnection: async (id, patch) => void w.connections.set(id, { ...w.connections.get(id)!, ...patch }),
      saveRun: async (run) => void w.runs.set(run.id, run),
      unfinishedRuns: async (id) => [...w.runs.values()].filter((r) => r.connectionId === id && r.status === 'running'),
      onProgress: (p) => w.progress.push(p), locks: w.locks, random: () => 0.5, ...more,
    }),
  }
  return w
}
const batch = (checkpoint: string): SourceBatch => ({ ...emptyBatch(), checkpoint })
const settle = async <T>(p: Promise<T>) => {
  await vi.runAllTimersAsync()
  return p
}

test('backoff grows, stays within its jitter and respects the source', () => {
  expect([1, 2, 3].map((n) => backoff(n, () => 0))).toEqual([1000, 2000, 4000])
  expect(backoff(1, () => 1)).toBe(2000)
  expect(backoff(50, () => 1)).toBe(300_000)
  expect(backoff(1, () => 0, 60_000)).toBe(61_000)
})

test('a lost reply after accepting a refresh does not trigger another paid request', async () => {
  const w = world(() => batch('new'))
  w.refreshError = new ProviderError('network', 'The service timed out.')
  const id = w.add({ checkpoint: 'old' })
  const result = await settle(w.tab().sync(id, { refresh: true }))
  expect(result).toMatchObject({ outcome: 'failed', run: { attempts: 1 } })
  expect(w.refreshed).toBe(1)
  expect(w.calls).toBe(0)
  expect(w.connections.get(id)).toMatchObject({
    checkpoint: 'old', lastError: { code: 'unknown', message: expect.stringMatching(/may have accepted the refresh.*did not retry/) },
  })
})

test('retries temporary sync failures without refreshing again, then stores once with the checkpoint', async () => {
  const w = world((_o, call) => {
    if (call === 1) throw new ProviderError('network', 'offline')
    if (call === 2) throw new ProviderError('rate-limited', 'slow down', 30_000)
    return batch('one')
  })
  const id = w.add()
  const began = Date.now()
  const result = await settle(w.tab().sync(id, { refresh: true }))
  expect(result).toMatchObject({ outcome: 'succeeded', run: { trigger: 'initial', attempts: 3, batchId: 'b1' } })
  expect(Date.now() - began).toBeGreaterThanOrEqual(31_000)
  expect(w.refreshed).toBe(1)
  expect(w.calls).toBe(3)
  expect(w.stored).toHaveLength(1)
  expect(w.connections.get(id)).toMatchObject({ checkpoint: 'one', status: 'connected' })
  expect(w.progress.map((p) => p.phase)).toEqual(['fetching', 'waiting', 'fetching', 'waiting', 'fetching', 'saving', 'done'])
})

test('gives up after the limit and does not retry what waiting cannot fix', async () => {
  const always = world(() => { throw new ProviderError('network', 'offline') })
  const a = always.add({ checkpoint: 'old' })
  expect(await settle(always.tab().sync(a))).toMatchObject({ outcome: 'failed', run: { attempts: 5, error: { code: 'network' } } })
  expect(always.connections.get(a)).toMatchObject({ checkpoint: 'old', status: 'error' })

  const login = world(() => { throw new ProviderError('needs-login', 'sign in') })
  const b = login.add()
  expect(await settle(login.tab().sync(b))).toMatchObject({ outcome: 'failed', run: { attempts: 1 } })
  expect(login.connections.get(b)?.status).toBe('needs-login')
  await login.tab().runDue()
  expect(login.calls).toBe(1)
})

test('a failed save moves nothing, and the same data is fetched again', async () => {
  const seen: (string | undefined)[] = []
  const w = world(({ connection }) => (seen.push(connection.checkpoint), batch('new')))
  const id = w.add({ checkpoint: 'old' })
  w.storeError = new Error('quota')
  const engine = w.tab()
  expect(await engine.sync(id)).toMatchObject({ outcome: 'failed', run: { error: { message: expect.stringMatching(/could not be saved/) } } })
  expect(w.connections.get(id)?.checkpoint).toBe('old')
  w.storeError = undefined
  await engine.sync(id)
  expect(seen).toEqual(['old', 'old'])
  expect(w.connections.get(id)?.checkpoint).toBe('new')
})

test('data fetched from a checkpoint that has moved since is fetched again', async () => {
  const seen: (string | undefined)[] = []
  const w = world(({ connection }, call) => {
    seen.push(connection.checkpoint)
    // An earlier update is undone while the first answer is on its way.
    if (call === 1) w.connections.set(connection.id, { ...connection, checkpoint: 'c0' })
    return batch(`c${call + 1}`)
  })
  const stale = Object.assign(new Error('moved'), { code: 'stale-checkpoint' })
  const strict = { store: async (i: StoreInput) => {
    if (w.connections.get(i.connection.id)!.checkpoint !== i.connection.checkpoint) throw stale
    w.stored.push(i)
    w.connections.set(i.connection.id, { ...i.connection, ...i.patch })
    return {}
  } }
  const id = w.add({ checkpoint: 'c1' })
  expect(await w.tab(strict).sync(id, { refresh: true })).toMatchObject({ outcome: 'succeeded', run: { attempts: 2 } })
  expect([seen, w.connections.get(id)!.checkpoint, w.refreshed]).toEqual([['c1', 'c0'], 'c3', 1])
  // It gives up when that never ends, and stops when the connection has been ended.
  expect(await w.tab({ store: async () => { throw stale } }).sync(id)).toMatchObject({ outcome: 'failed', run: { error: { message: expect.stringMatching(/could not be saved/) } } })
  expect(w.calls).toBe(6)
  const ended = async () => { w.connections.set(id, { ...w.connections.get(id)!, status: 'disconnected' }); throw stale }
  expect(await w.tab({ store: ended }).sync(id)).toMatchObject({ outcome: 'failed', run: { error: { code: 'cancelled' } } })
  expect(w.connections.get(id)!.status).toBe('disconnected')
})

test('one run per connection, in this tab and across tabs', async () => {
  let release = (_: SourceBatch) => undefined as void
  const w = world((_o, call) => (call === 1 ? new Promise<SourceBatch>((r) => (release = r)) : batch('two')))
  const id = w.add()
  const [first, second] = [w.tab(), w.tab()]
  const running = first.sync(id)
  await vi.advanceTimersByTimeAsync(0)
  expect(await first.sync(id)).toEqual({ outcome: 'busy' })
  expect(await second.sync(id)).toEqual({ outcome: 'busy' })
  release(batch('one'))
  expect(await running).toMatchObject({ outcome: 'succeeded' })
  // The second tab starts from what the first one saved.
  await second.sync(id)
  expect(w.stored[1].connection.checkpoint).toBe('one')
})

test('cancelling during a wait ends the run without blaming the connection', async () => {
  const w = world(() => { throw new ProviderError('network', 'offline') })
  const id = w.add()
  const engine = w.tab()
  const running = engine.sync(id)
  await vi.advanceTimersByTimeAsync(10)
  engine.cancel(id)
  expect(await running).toMatchObject({ outcome: 'failed', run: { error: { code: 'cancelled' }, attempts: 1 } })
  expect(w.connections.get(id)).toMatchObject({ status: 'connected' })
  expect(w.connections.get(id)?.lastError).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

test('runs left by a closed tab are marked as interrupted', async () => {
  const w = world(() => batch('one'))
  const id = w.add()
  w.runs.set('old', { id: 'old', connectionId: id, startedAt: 0, trigger: 'manual', status: 'running', attempts: 1 })
  await w.tab().sync(id)
  expect(w.runs.get('old')).toMatchObject({ status: 'failed', error: { message: expect.stringMatching(/Interrupted/) } })
})

test('schedules follow each connection, and wait after a failure', async () => {
  const t = Date.now()
  const c = (more: Partial<Connection>): Connection => ({ id: 'x', providerId: 'fake', name: '', status: 'connected', createdAt: t, schedule: 'daily', lastSyncAt: t, ...more })
  expect(nextRunAt(c({}))).toBe(t + 24 * HOUR)
  expect(nextRunAt(c({ schedule: 'twice-daily' }))).toBe(t + 12 * HOUR)
  expect(nextRunAt(c({ schedule: 'manual' }))).toBeUndefined()
  expect(nextRunAt(c({ status: 'needs-login' }))).toBeUndefined()
  expect(nextRunAt(c({ lastSyncAt: 0, status: 'error', lastError: { code: 'network', message: '', at: t } }))).toBe(t + HOUR)

  const w = world(() => batch('one'))
  w.add()
  w.add({ schedule: 'manual' })
  const stop = [w.tab().startSchedule(), w.tab().startSchedule()]
  await vi.advanceTimersByTimeAsync(23 * HOUR)
  expect(w.calls).toBe(1)
  await vi.advanceTimersByTimeAsync(2 * HOUR)
  expect(w.calls).toBe(2)
  for (const s of stop) s()
  await vi.advanceTimersByTimeAsync(48 * HOUR)
  expect(w.calls).toBe(2)
})

test('a refresh the provider cannot do is reported, and the sync still runs', async () => {
  const w = world(() => batch('one'))
  w.capabilities = new Set(['incremental'])
  expect(await w.tab().sync(w.add(), { refresh: true })).toMatchObject({ outcome: 'succeeded', warnings: [expect.stringMatching(/cannot ask/)] })
  expect(w.refreshed).toBe(0)
})

test('a provider can report an unsupported refresh when asked and still synchronize', async () => {
  const w = world(() => batch('one'))
  w.refreshError = new ProviderError('unsupported', 'Unavailable for this connection.')
  expect(await w.tab().sync(w.add(), { refresh: true })).toMatchObject({ outcome: 'succeeded', warnings: [expect.stringMatching(/cannot ask/)] })
  expect(w.calls).toBe(1)
})
