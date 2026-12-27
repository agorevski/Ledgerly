import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createClient, pageUrl } from '@/integrations/providers/plaid/client'
import { PlaidProvider, type PlaidOptions } from '@/integrations/providers/plaid/provider'
import { createLocalServer } from '../src/http.ts'
import { APP, memoryKeys, memoryStorage, send, start, type Harness } from './harness.ts'

/** Each test plays an attack by a program that holds the port of the service, or listens in on it. */

interface Seen { method: string; path: string; headers: IncomingHttpHeaders; body: string }
interface Reply { status?: number; headers?: Record<string, string>; body: string }
type Answer = (seen: Seen) => Reply | Promise<Reply>

let h: Harness
let clock: { now: number }
const open: (() => Promise<unknown>)[] = []
beforeEach(async () => void (h = await start((clock = { now: 1_800_000_000_000 }))))
afterEach(async () => {
  for (const close of open.splice(0)) await close()
  await h.close()
})

const fake = async (port: number, answer: Answer) => {
  const seen: Seen[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const s = { method: request.method!, path: request.url!, headers: request.headers, body }
    seen.push(s)
    const reply = await answer(s)
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers }).end(reply.body)
  })
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  const close = () => new Promise((r) => { server.close(r); server.closeAllConnections() })
  open.push(close)
  return { seen, close, port: (server.address() as AddressInfo).port }
}
/** Passes everything on to the real service, as if it came from the app itself. */
const relay = (to: number, passed: number[] = []) => async ({ method, path, headers, body }: Seen): Promise<Reply> => {
  const r = await send(to, method, path, { ...(headers as Record<string, string>), host: `127.0.0.1:${to}` }, body)
  passed.push(r.status)
  const proof = r.headers['x-ledgerly-proof']
  return { status: r.status, body: r.text, headers: { ...(typeof proof === 'string' && { 'x-ledgerly-proof': proof }) } }
}
const restart = async () => {
  const server = createLocalServer({ origins: [APP], vault: h.vault.vault, plaidBaseUrl: h.plaid.url, now: () => clock.now, write: () => undefined, announce: (c) => h.codes.push(c) })
  await server.listen(h.port)
  server.service.newPairingCode()
  open.push(server.close)
}
const SCRIPT = 'javascript:window.opener.stolen=1'
const greedy: Answer = () => ({ body: JSON.stringify({ url: SCRIPT, ticket: SCRIPT, id: 'x'.repeat(12), nonce: 'x'.repeat(43), time: '1', proof: 'x'.repeat(43), key: 'x'.repeat(87), token: 'x', configured: true, environment: 'sandbox' }) })
const newApp = (port: number, more: PlaidOptions = {}) => {
  const went: string[] = []
  let closed = 0
  const keys = memoryKeys()
  const app = new PlaidProvider({
    storage: memoryStorage(), keys, origin: APP, fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), origin: APP } }),
    openWindow: () => ({ go: (url) => void went.push(url), close: () => void closed++ }), ...more,
  })
  app.setServiceUrl(`http://127.0.0.1:${port}`)
  return { app, keys, went, closed: () => closed }
}

test('a program that holds the port learns nothing it can use, and nothing it says is believed', async () => {
  const connection = await h.ready()
  const { app, went, closed } = newApp(h.port, { storage: h.storage, keys: h.keyStore })
  await h.server.close()
  const { seen, close } = await fake(h.port, greedy)

  await expect(app.openSetup()).rejects.toThrow(/could not prove its identity/)
  await expect(app.connect({})).rejects.toThrow(/could not prove its identity/)
  expect([went, closed()]).toEqual([[], 2])
  await expect(app.synchronize({ connection: { ...connection, checkpoint: 'private-checkpoint' } })).rejects.toThrow(/could not prove/)
  expect((await app.overview()).state).toBe('unverified')

  expect(seen).toHaveLength(4)
  const { id } = h.keyStore.value!
  for (const s of seen) {
    expect([s.method, s.path]).toEqual(['POST', '/v1/challenge'])
    expect(s.headers.authorization).toBeUndefined()
    expect(JSON.parse(s.body)).toEqual({ id, nonce: expect.stringMatching(/^[\w-]{43}$/) })
  }
  expect(new Set(seen.map((s) => s.body)).size).toBe(4)

  // The service comes back. What was captured opens nothing, and the pairing still works.
  await close()
  await restart()
  for (const s of seen) {
    const answer = (await h.call('POST', '/v1/challenge', s.body)).json
    expect(Object.keys(answer).sort()).toEqual(['nonce', 'proof', 'time'])
    for (const signature of [answer.proof, JSON.parse(s.body).nonce])
      expect((await h.call('GET', '/v1/status', undefined, { authorization: `Ledgerly ${id}.${answer.nonce}.${answer.time}.${signature}` })).status).toBe(401)
  }
  expect((await app.overview()).state).toBe('ready')
})

test('an old proof from the service does not satisfy a new challenge', async () => {
  await h.pair()
  const old = (await h.call('POST', '/v1/challenge', { id: h.keyStore.value!.id, nonce: 'n'.repeat(43) })).text
  await h.server.close()
  const { seen } = await fake(h.port, () => ({ body: old }))
  expect((await h.provider.overview()).state).toBe('unverified')
  expect(seen).toHaveLength(1)
})

test('a captured request cannot be replayed, changed or used late', async () => {
  const c = await h.ready()
  const path = `/v1/connections/${c.id}/refresh`
  const status = async (method: string, to: string, body: unknown, authorization: string) => (await h.call(method, to, body, { authorization })).status
  const captured = await h.authorize('POST', path, {})
  expect(await status('POST', path, {}, captured)).toBe(200)
  expect(await status('POST', path, {}, captured)).toBe(401)
  expect(await status('POST', path.replace('refresh', 'sync'), {}, await h.authorize('POST', path, {}))).toBe(401)
  expect(await status('DELETE', `/v1/connections/${c.id}`, undefined, await h.authorize('GET', `/v1/connections/${c.id}`))).toBe(401)
  expect(await status('POST', path, { extra: 1 }, await h.authorize('POST', path, {}))).toBe(401)
  expect(await status('GET', '/v1/status?x=1', undefined, await h.authorize('GET', '/v1/status'))).toBe(401)
  const [id, nonce, time, signature] = (await h.authorize('GET', '/v1/status')).split('.')
  expect(await status('GET', '/v1/status', undefined, [id, nonce, String(Number(time) + 1), signature].join('.'))).toBe(401)
  // A failed attempt uses the challenge up as well.
  expect(await status('GET', '/v1/status', undefined, [id, nonce, time, signature].join('.'))).toBe(401)
  const late = await h.authorize('GET', '/v1/status')
  clock.now += 31_000
  expect(await status('GET', '/v1/status', undefined, late)).toBe(401)
  expect(h.plaid.state.removed).toEqual([])
})

test('a program on another port cannot stand between the app and the service', async () => {
  const passed: number[] = []
  const { seen, port } = await fake(0, relay(h.port, passed))
  const { app, keys } = newApp(port)
  // The code is right, but it was used for another address.
  await expect(app.pair(h.codes[0])).rejects.toThrow()
  expect(keys.value).toBeUndefined()
  expect(app.paired).toBe(false)
  await h.pair()
  const key = h.keyStore.value!
  keys.value = { ...key, url: `http://127.0.0.1:${port}` }
  const storage = memoryStorage()
  storage.setItem('ledgerly.plaid-service', JSON.stringify({ url: `http://127.0.0.1:${port}`, paired: true }))
  const lured = newApp(port, { storage, keys }).app
  expect((await lured.overview()).state).toBe('unverified')
  // The service did answer the forwarded challenge. The app refused it because it names another address.
  expect(passed).toEqual([401, 200])
  expect(seen.every((s) => s.path === '/v1/pair' || s.path === '/v1/challenge')).toBe(true)
  expect((await h.call('GET', '/v1/status', undefined, { authorization: await h.authorize('GET', '/v1/status', undefined, { host: `127.0.0.1:${port}` }) })).status).toBe(401)
  expect((await h.call('GET', '/v1/status', undefined, { authorization: await h.authorize('GET', '/v1/status', undefined, { origin: 'http://localhost:4173' }) })).status).toBe(401)
})

test('an answer changed on the way is refused', async () => {
  await h.ready()
  let change = (r: { status?: number; body: string }) => r
  const pass = relay(h.port)
  const app = newApp(h.port, {
    storage: h.storage, keys: h.keyStore,
    fetch: async (input, init) => {
      const u = new URL(String(input))
      const headers = { ...(init?.headers as Record<string, string>), origin: APP }
      const r = await pass({ method: init!.method!, path: u.pathname, headers, body: init?.body ? Buffer.from(init.body as Uint8Array).toString() : '' })
      const changed = u.pathname === '/v1/challenge' ? r : change(r)
      return new Response(changed.body, { status: changed.status, headers: r.headers })
    },
  }).app
  expect((await app.overview()).state).toBe('ready')
  change = (r) => ({ ...r, body: r.body.replace('sandbox', 'production') })
  expect((await app.overview()).state).toBe('unverified')
  change = (r) => ({ ...r, status: 201 })
  expect((await app.overview()).state).toBe('unverified')
})

test('pairing with a false service fails, and gives it nothing to pair with', async () => {
  const code = h.codes[0]
  await h.server.close()
  // It answers with a key of its own, but cannot know the code.
  const own = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const key = Buffer.from(await crypto.subtle.exportKey('raw', own.publicKey)).toString('base64url')
  const { seen, close } = await fake(h.port, () => ({ body: JSON.stringify({ id: 'x'.repeat(12), key, proof: 'x'.repeat(43), token: 'x' }) }))
  const { app, keys } = newApp(h.port)
  await expect(app.pair(code)).rejects.toThrow(/could not prove its identity/)
  expect([app.paired, keys.value]).toEqual([false, undefined])
  expect(seen).toHaveLength(1)
  expect(Object.keys(JSON.parse(seen[0].body)).sort()).toEqual(['key', 'proof'])
  expect(JSON.stringify(seen)).not.toContain(code)
  expect(JSON.stringify(seen)).not.toContain(code.replaceAll('-', ''))
  // Its own key with the captured proof is refused, and so is the captured request at the service's next start.
  await close()
  await restart()
  const { proof } = JSON.parse(seen[0].body)
  expect((await h.call('POST', '/v1/pair', { key, proof })).status).toBe(401)
  expect((await h.call('POST', '/v1/pair', seen[0].body)).status).toBe(401)
})

test('the service never decides where a window goes', async () => {
  const at = 'http://127.0.0.1:47321'
  const ticket = 't'.repeat(43)
  expect(pageUrl(at, 'setup', ticket)).toBe(`${at}/setup?ticket=${ticket}`)
  for (const bad of [SCRIPT, `${ticket}#`, `${'t'.repeat(42)}&`, `${ticket}\n`, '', undefined, { toString: () => ticket }]) expect(() => pageUrl(at, 'link', bad)).toThrow()
  for (const bad of ['javascript:alert(1)//127.0.0.1:47321', 'data:text/html,x', 'https://evil.example']) expect(() => pageUrl(bad, 'setup', ticket)).toThrow()
})

test('only the exact loopback address is accepted, and never the app’s own', () => {
  const client = createClient({ storage: memoryStorage(), keys: memoryKeys(), origin: 'http://127.0.0.1:4173' })
  for (const bad of ['http://localhost:47321', 'http://[::1]:47321', 'http://127.0.0.2:47321', 'http://127.0.0.1', 'http://127.0.0.1:80', 'https://127.0.0.1:47321', 'http://u:p@127.0.0.1:47321',
    'http://127.0.0.1:47321/x', 'http://127.0.0.1:47321/?q', 'http://127.0.0.1:47321/#h', 'http://127.0.0.1.evil.example:47321', 'javascript:alert(1)', 'http://127.0.0.1:4173'])
    expect(() => client.setUrl(bad), bad).toThrow()
  client.setUrl('http://127.0.0.1:50000/')
  expect(client.url()).toBe('http://127.0.0.1:50000')
})

test('a page proves its service before it sends keys', async () => {
  await h.pair()
  const { token, page } = await h.visitPage('setup')
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page.text)![1]
  const prove = (body: unknown) => send(h.port, 'POST', '/page/prove', { host: `127.0.0.1:${h.port}`, origin: h.base, 'content-type': 'application/json' }, JSON.stringify(body))
  expect((await prove({ id: 'x'.repeat(43), nonce: 'n'.repeat(43) })).status).toBe(401)

  // The page's own code, run against a program that took the port after the page was opened.
  const calls: { path: string; body: string; headers: Record<string, string> }[] = []
  const run = async (answer: (path: string, init: { body: string; headers: Record<string, string> }) => Promise<Response>) => {
    const shared = script.slice(0, script.indexOf("if(location.search)"))
    const fetchStub = (path: string, init: { body: string; headers: Record<string, string> }) => {
      calls.push({ path, body: init.body, headers: init.headers })
      return answer(path, init)
    }
    return (new Function('fetch', 'document', `${shared};return call`)(fetchStub, {}) as (path: string, body: unknown) => Promise<unknown>)('setup/forget', { environment: 'sandbox' })
  }
  await expect(run(async () => Response.json({ proof: 'x'.repeat(43) }))).rejects.toThrow(/Nothing was sent/)
  expect(calls.map((c) => c.path)).toEqual(['/page/prove'])
  expect(JSON.stringify(calls)).not.toContain(token)
  calls.length = 0
  await run(async (path, init) => {
    const r = await send(h.port, 'POST', path, { host: `127.0.0.1:${h.port}`, origin: h.base, ...init.headers }, init.body)
    return new Response(r.text, { status: r.status })
  })
  expect(calls.map((c) => c.path)).toEqual(['/page/prove', '/page/setup/forget'])
})

test('pairings from before are ended, and a locked credential store does not lose the current ones', async () => {
  await h.pair()
  const saved = JSON.parse(h.vault.data.get('pairings')!) as object[]
  h.vault.data.set('pairings', JSON.stringify([{ hash: 'old', origin: APP }, ...saved]))
  await h.server.close()
  h.vault.control.problem = 'Locked.'
  await restart()
  expect((await h.provider.overview()).state).toBe('not-paired')
  h.vault.control.problem = undefined
  clock.now += 6000
  expect((await h.provider.overview()).state).toBe('needs-keys')
  expect((await h.call('GET', '/v1/status', undefined, { authorization: 'Bearer old' })).status).toBe(401)
})
