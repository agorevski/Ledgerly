import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { emptyData, useLedger } from '@/core/store'
import type { Connection } from '@/core/types'
import { providerIds } from '@/integrations/core'
import { DEFAULT_URL } from '@/integrations/providers/plaid/client'
import { createKeyStore } from '@/integrations/providers/plaid/keys'
import { clearInterrupted, loadSync, patchConnection, startSync } from './sync'

const saved = new Map<string, string>()
const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) }
const calls: string[] = []
/** What the local service answers to a synchronisation. */
let reply: () => Response
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const connection: Connection = { id: 'c1', providerId: 'plaid', name: 'First Test Bank', status: 'connected', createdAt: 1, schedule: 'daily' }
const set = (rows: Connection[]) => useLedger.getState().replaceAll({ ...emptyData(), connections: rows })
const runs = () => [...useLedger.getState().syncRuns].sort((a, b) => a.startedAt - b.startedAt).map((r) => r.status)
let stop: () => void
/**
 * Waits for the end of a run. Its result is in the ledger before the engine has let go of the connection and planned the
 * follow-up, and a clock moved on in between would put that follow-up later than the test expects.
 */
const finished = async (...expected: string[]) => {
  const { engine } = await loadSync()
  await vi.waitFor(() => expect([runs(), engine.isRunning('c1')]).toEqual([expected, false]))
}

const ID = 'x'.repeat(12)
let key: CryptoKey
const pair = async () => {
  key = await crypto.subtle.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  await createKeyStore().set({ id: ID, url: DEFAULT_URL, key })
  saved.set('ledgerly.plaid-service', JSON.stringify({ url: DEFAULT_URL, paired: true }))
}
const base64 = (data: ArrayBuffer) => Buffer.from(data).toString('base64url')
const sign = async (...parts: string[]) => base64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(JSON.stringify(parts))))
/** The service's side of the exchange, as in server/src/auth.ts. */
const service = async (url: string, init: RequestInit) => {
  if (url.endsWith('/v1/challenge')) {
    const { nonce } = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as { nonce: string }
    return json({ nonce: 'n'.repeat(43), time: '1', proof: await sign('ledgerly-service', new URL(url).host, '', ID, nonce, 'n'.repeat(43), '1') })
  }
  calls.push(url)
  const answer = reply()
  const data = await answer.arrayBuffer()
  const signature = (init.headers as Record<string, string>).authorization.split('.')[3]
  const proof = await sign('ledgerly-response', 'n'.repeat(43), signature, String(answer.status), base64(await crypto.subtle.digest('SHA-256', data)))
  return new Response(data, { status: answer.status, headers: { 'x-ledgerly-proof': proof } })
}

// Loading code takes as long as the computer needs, so no test waits for it.
beforeAll(() => Promise.all([import('@/integrations/sync'), import('@/integrations/providers/plaid'), import('@/integrations/pipeline')]), 60_000)
beforeEach(async () => {
  saved.clear()
  calls.length = 0
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', vi.fn(service))
  await set([])
})
afterEach(() => {
  stop?.()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('without a connection nothing is loaded and nothing is requested', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'Date'] })
  stop = startSync()
  await set([{ ...connection, status: 'disconnected' }])
  await vi.advanceTimersByTimeAsync(48 * 3_600_000)
  expect(providerIds()).toEqual([])
  expect(calls).toEqual([])
})

test('a restored connection without a pairing makes no scheduled request', async () => {
  await set([connection])
  stop = startSync()
  await vi.waitFor(() => expect(providerIds()).toEqual(['plaid']))
  const { engine } = await loadSync()
  await engine.runDue()
  expect(calls).toEqual([])
})

test('synchronises once paired, and again soon while more data is on its way', async () => {
  await pair()
  const answer = (notices: string[]) => () => json({ accounts: [], transactions: [], removed: [], notices, checkpoint: `after-${calls.length}` })
  reply = answer(['transactions-history-pending'])
  await set([connection])
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], shouldAdvanceTime: true })
  stop = startSync()
  await finished('succeeded')
  expect(useLedger.getState().connections[0]).toMatchObject({ checkpoint: 'after-1', status: 'connected' })

  await vi.advanceTimersByTimeAsync(50_000)
  expect(calls).toHaveLength(1)
  // The first follow-up fails, which must not end them or repeat at once.
  reply = () => json({ error: { code: 'unknown', message: 'No.' } }, 500)
  await vi.advanceTimersByTimeAsync(15_000)
  await finished('succeeded', 'failed')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(calls).toHaveLength(2)

  reply = answer([])
  await vi.advanceTimersByTimeAsync(70_000)
  await finished('succeeded', 'failed', 'succeeded')
  expect(saved.has('ledgerly.sync-again')).toBe(false)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(calls).toHaveLength(3)
  expect(calls.every((u) => u === 'http://127.0.0.1:47321/v1/connections/c1/sync')).toBe(true)
})

test('a patch leaves the checkpoint alone and removes what is unset', async () => {
  await set([{ ...connection, checkpoint: 'x', lastError: { code: 'network', message: '', at: 1 } }])
  await patchConnection('c1', { lastError: undefined, schedule: 'manual' })
  const [c] = useLedger.getState().connections
  expect(c).toEqual({ ...connection, checkpoint: 'x', schedule: 'manual' })
  expect('lastError' in c).toBe(false)
})

test('connections say so when their pairing is of a kind that has ended', async () => {
  saved.set('ledgerly.plaid-service', '{"url":"http://127.0.0.1:47321","token":"old"}')
  await set([connection])
  stop = startSync()
  await vi.waitFor(() => expect(useLedger.getState().connections[0]).toMatchObject({ status: 'error', lastError: { code: 'set-up-again', message: expect.stringContaining('Pair Ledgerly with the local service again') } }))
  expect(calls).toEqual([])
  await clearInterrupted('plaid')
  expect(useLedger.getState().connections).toEqual([connection])
})
