import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Connection } from '@/core/types'
import { PlaidProvider } from '@/integrations/providers/plaid/provider'
import { createLocalServer } from '../src/http.ts'
import { createClient } from '../src/plaid.ts'
import { APP, memoryKeys, memoryStorage, memoryVault, send } from './harness.ts'

/** Talks to the real Plaid Sandbox. Runs only when both variables are set. Production is never used. */
const clientId = process.env.PLAID_SANDBOX_CLIENT_ID
const secret = process.env.PLAID_SANDBOX_SECRET
if (!clientId || !secret) process.stderr.write('\nLive Plaid Sandbox tests were NOT run: PLAID_SANDBOX_CLIENT_ID and PLAID_SANDBOX_SECRET are not set.\n')

describe.skipIf(!clientId || !secret)('live Plaid Sandbox', () => {
  const plaid = createClient({ clientId: clientId ?? '', secret: secret ?? '' }, 'sandbox')
  const codes: string[] = []
  const vault = memoryVault()
  const server = createLocalServer({ origins: [APP], vault: vault.vault, write: () => undefined, announce: (c) => codes.push(c) })
  let port = 0
  let act: (call: (path: string, body: unknown) => Promise<unknown>) => Promise<unknown>
  const provider = new PlaidProvider({
    storage: memoryStorage(), keys: memoryKeys(), origin: APP, pollMs: 200,
    fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), origin: APP } }),
    openWindow: () => ({
      close: () => undefined,
      go: (url) => void (async () => {
        const u = new URL(url)
        const { text } = await send(port, 'GET', u.pathname + u.search, { host: u.host })
        const token = /"token":"([\w-]{43})"/.exec(text)?.[1] ?? ''
        await act(async (path, body) => {
          const r = await send(port, 'POST', `/page/${path}`, { host: u.host, origin: u.origin, 'content-type': 'application/json', 'x-ledgerly-page': token }, JSON.stringify(body))
          expect(r.status, r.text).toBe(200)
        })
      })(),
    }),
  })
  const open: Connection[] = []

  const link = async (kind: 'banking' | 'investments', user: string) => {
    act = async (call) => {
      await call('link/start', { kind, acknowledged: false })
      // Sandbox can create the token that Plaid's window would have returned.
      const { public_token } = await plaid.sandbox.createPublicToken({
        institution_id: 'ins_109508', initial_products: [kind === 'banking' ? 'transactions' : 'investments'], options: { override_username: user, override_password: 'pass_good' },
      })
      await call('link/complete', { publicToken: public_token, allowSame: true })
    }
    const made = await provider.connect({})
    const c: Connection = { id: made.id, name: made.name, providerId: 'plaid', status: 'connected', createdAt: 0, schedule: 'manual' }
    open.push(c)
    return { c, accounts: made.accounts }
  }
  const eventually = async <T>(work: () => Promise<T>, good: (v: T) => boolean) => {
    for (let i = 0; ; i++) {
      const v = await work().catch((e: { code?: string }) => {
        if (e.code !== 'not-ready' || i > 20) throw e
        return undefined
      })
      if (v !== undefined && good(v)) return v
      if (i > 20) throw new Error('Plaid Sandbox did not have the data in time.')
      await new Promise((r) => setTimeout(r, 5000))
    }
  }

  beforeAll(async () => {
    port = await server.listen(0)
    server.service.newPairingCode()
    provider.setServiceUrl(`http://127.0.0.1:${port}`)
    await provider.pair(codes[0])
    await server.service.setup({ clientId: clientId!, secret: secret!, environment: 'sandbox', countries: ['US'] })
  })
  afterAll(async () => {
    for (const c of open) await provider.disconnect(c)
    await server.close()
  })

  test('connects, synchronises, then continues from the cursor', { timeout: 240_000 }, async () => {
    const { c, accounts } = await link('banking', 'user_transactions_dynamic')
    expect(accounts.length).toBeGreaterThan(0)
    const first = await eventually(() => provider.synchronize({ connection: c }), (b) => b.transactions.length > 0)
    expect(first.errors).toEqual([])
    const saved = { ...c, checkpoint: first.checkpoint }
    await provider.requestRefresh({ connection: saved })
    const second = await eventually(() => provider.synchronize({ connection: saved }), (b) => b.transactions.length > 0)
    const known = new Set(first.transactions.map((t) => t.externalId))
    expect(second.transactions.some((t) => !known.has(t.externalId))).toBe(true)
  })

  test('reads holdings and investment history', { timeout: 240_000 }, async () => {
    const { c } = await link('investments', 'user_good')
    const batch = await eventually(() => provider.synchronize({ connection: c }), (b) => b.activities.length > 0)
    expect(batch.holdings.length).toBeGreaterThan(0)
    expect(batch.errors).toEqual([])
  })

  test('reports an expired login', { timeout: 120_000 }, async () => {
    const { c } = await link('banking', 'user_good')
    const { accessToken } = JSON.parse(vault.data.get(`connection:${c.id}`)!) as { accessToken: string }
    await plaid.sandbox.resetItemLogin({ access_token: accessToken })
    await expect(provider.synchronize({ connection: c })).rejects.toMatchObject({ code: 'needs-login' })
  })
})
