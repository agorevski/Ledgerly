import { connect } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createLog } from '../src/log.ts'
import { APP, send, start, type Harness } from './harness.ts'
import { plaidError, SECRET, CLIENT_ID, page } from './mock-plaid.ts'

let h: Harness
beforeEach(async () => void (h = await start()))
afterEach(() => h.close())

test('listens on the loopback address only', async () => {
  const { networkInterfaces } = await import('node:os')
  const outside = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address
  if (!outside) return
  await expect(new Promise((resolve, reject) => connect(h.port, outside).on('connect', resolve).on('error', reject))).rejects.toMatchObject({ code: 'ECONNREFUSED' })
})

test('refuses foreign hosts, foreign origins and unpaired callers', async () => {
  await h.pair()
  const status = (headers: Record<string, string>) => h.api('GET', '/v1/status', undefined, headers)
  expect((await status({})).status).toBe(200)
  // DNS rebinding: the page's own name arrives in Host, even with everything else right.
  expect((await status({ host: `evil.example:${h.port}` })).status).toBe(421)
  expect((await send(h.port, 'GET', '/setup', { host: 'evil.example' })).status).toBe(421)
  for (const origin of ['https://evil.example', 'null', 'http://localhost:5173.evil.example', h.base]) {
    const r = await status({ origin })
    expect(r.status).toBe(403)
    expect(r.headers['access-control-allow-origin']).toBeUndefined()
  }
  expect((await send(h.port, 'GET', '/v1/status', { host: `127.0.0.1:${h.port}`, authorization: `Bearer ${h.bearer()}` })).status).toBe(403)
  expect((await status({ authorization: 'Bearer wrong' })).status).toBe(401)
  // A token belongs to the origin that paired it, even if another origin is also allowed.
  expect((await status({ origin: 'http://localhost:4173' })).status).toBe(401)
})

test('preflight answers only allowed origins', async () => {
  const preflight = (origin: string) => send(h.port, 'OPTIONS', '/v1/status', { host: `127.0.0.1:${h.port}`, origin, 'access-control-request-method': 'GET' })
  expect((await preflight(APP)).headers['access-control-allow-origin']).toBe(APP)
  expect((await preflight('https://evil.example')).status).toBe(403)
})

test('pairing codes are single use, limited and revocable', async () => {
  const pair = (code: string) => send(h.port, 'POST', '/v1/pair', { host: `127.0.0.1:${h.port}`, origin: APP, 'content-type': 'application/json' }, JSON.stringify({ code }))
  const good = h.codes[0]
  for (let i = 0; i < 5; i++) expect((await pair('0000-0000')).status).toBe(401)
  expect((await pair(good)).status).toBe(429)

  await h.close()
  h = await start()
  await h.pair()
  expect((await pair(h.codes[0])).status).toBe(401)
  const old = h.bearer()
  await h.provider.unpair()
  expect((await h.api('GET', '/v1/status', undefined, { authorization: `Bearer ${old}` })).status).toBe(401)
})

test('page requests need the page’s own origin and secret', async () => {
  await h.pair()
  const { url } = (await h.api('POST', '/v1/setup-session', {})).json
  const { call, token, page: shown } = await h.openPage(url)
  expect(shown.headers['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(shown.headers['set-cookie']).toBeUndefined()
  const forge = (headers: Record<string, string>) => send(h.port, 'POST', '/page/setup/save', { host: `127.0.0.1:${h.port}`, 'content-type': 'application/json', ...headers }, '{}')
  expect((await forge({ origin: 'https://evil.example', 'x-ledgerly-page': token })).status).toBe(403)
  expect((await forge({ origin: APP, 'x-ledgerly-page': token })).status).toBe(403)
  expect((await forge({ origin: h.base })).status).toBe(401)
  expect((await forge({ origin: h.base, 'x-ledgerly-page': token, 'content-type': 'text/plain' })).status).toBe(415)
  // A set-up page cannot be used to link, and its ticket works once.
  expect((await call('link/start', { kind: 'both', acknowledged: true })).status).toBe(401)
  expect((await h.openPage(url)).page.status).toBe(410)
})

test('refuses oversized, malformed and unexpected input', async () => {
  const c = await h.ready()
  const path = `/v1/connections/${c.id}/sync`
  expect((await h.api('POST', path, 'x'.repeat(20_000))).status).toBe(413)
  const chunked = await h.api('POST', path, JSON.stringify({ checkpoint: 'x'.repeat(20_000) }), { 'transfer-encoding': 'chunked' })
  expect(chunked.status).toBe(413)
  expect((await h.api('POST', path, '{')).status).toBe(400)
  expect((await h.api('POST', path, { extra: 1 })).status).toBe(400)
  expect((await h.api('POST', path, '{"__proto__":{"checkpoint":"x"}}')).status).toBe(400)
  expect((await h.api('POST', path, { checkpoint: 'not a checkpoint' })).status).toBe(400)
  expect((await h.api('POST', path, { checkpoint: 'x' }, { 'content-type': 'text/plain' })).status).toBe(415)
  expect((await h.api('GET', '/v1/connections/..%2f..%2fkeys/accounts')).status).toBe(404)
  expect(h.plaid.to('/transactions/sync')).toHaveLength(0)
})

test('without a credential store nothing is saved, and the reason is shown', async () => {
  h.vault.control.problem = 'No credential store.'
  await h.pair()
  expect(await h.provider.status()).toEqual({ state: 'not-configured', message: 'No credential store.' })
  expect((await h.setup()).json.error).toMatchObject({ code: 'not-configured', message: 'No credential store.' })
  expect(h.vault.data.size).toBe(0)
  expect(h.plaid.calls).toHaveLength(0)
})

test('a connection whose token cannot be stored is removed at Plaid', async () => {
  await h.pair()
  await h.setup()
  h.vault.control.failSet = 'connection:'
  await expect(h.link()).rejects.toMatchObject({ code: 'unknown' })
  expect(h.plaid.state.removed).toEqual(['access-sandbox-mock-1'])
})

test('OAuth return works once, only for the window that started it', async () => {
  await h.pair()
  expect((await h.setup({ redirectUri: 'http://evil.example/oauth' })).status).toBe(400)
  expect((await h.setup({ redirectUri: 'http://localhost:1/oauth/return' })).status).toBe(400)
  const redirectUri = `http://localhost:${h.port}/oauth/return`
  expect((await h.setup({ redirectUri })).status).toBe(200)

  const { url } = (await h.api('POST', '/v1/link-sessions', {})).json
  expect(new URL(url).hostname).toBe('localhost')
  const { call } = await h.openPage(url)
  expect((await call('link/resume', { oauthState: 'early' })).status).toBe(400)
  await call('link/start', { kind: 'banking', acknowledged: false })
  expect(h.plaid.to('/link/token/create')[0].redirect_uri).toBe(redirectUri)

  const back = await send(h.port, 'GET', '/oauth/return?oauth_state_id=state-1', { host: `localhost:${h.port}` })
  expect(back.text).not.toContain('link-sandbox')
  expect((await send(h.port, 'GET', `/oauth/return?oauth_state_id=${encodeURIComponent('"><script>')}`, { host: `localhost:${h.port}` })).status).toBe(410)
  const other = await h.openPage((await h.api('POST', '/v1/link-sessions', {})).json.url)
  expect((await other.call('link/resume', { oauthState: 'state-1' })).status).toBe(400)

  expect((await call('link/resume', { oauthState: 'state-1' })).json).toEqual({ linkToken: 'link-sandbox-mock-token', receivedRedirectUri: `${redirectUri}?oauth_state_id=state-1` })
  expect((await call('link/resume', { oauthState: 'state-1' })).status).toBe(400)
})

test('Production: HTTPS redirect only, and the connection limit must be acknowledged', async () => {
  await h.pair()
  expect((await h.setup({ environment: 'production', redirectUri: `http://localhost:${h.port}/oauth/return` })).status).toBe(400)
  // The mock server stands in for Plaid here; nothing is sent to Production.
  expect((await h.setup({ environment: 'production' })).status).toBe(200)
  const { url } = (await h.api('POST', '/v1/link-sessions', {})).json
  const { call, page: shown } = await h.openPage(url)
  expect(shown.text).toMatch(/10 in total\. Removing one does not give it back/)
  expect((await call('link/start', { kind: 'banking', acknowledged: false })).status).toBe(400)
  expect(h.plaid.to('/link/token/create')).toHaveLength(0)
  expect((await call('link/start', { kind: 'banking', acknowledged: true })).status).toBe(200)
})

test('the same institution is not connected twice by accident', async () => {
  await h.ready()
  const { call } = await h.openPage((await h.api('POST', '/v1/link-sessions', {})).json.url)
  await call('link/start', { kind: 'banking', acknowledged: false })
  expect((await call('link/complete', { publicToken: 'public-sandbox-second', institutionId: 'ins_1' })).json.duplicate).toBe(true)
  expect(h.plaid.to('/item/public_token/exchange')).toHaveLength(1)
})

test('keys cannot be deleted while a connection still needs them', async () => {
  await h.ready()
  const { call } = await h.openPage((await h.api('POST', '/v1/setup-session', {})).json.url)
  expect((await call('setup/forget', { environment: 'sandbox' })).status).toBe(400)
  expect(h.vault.data.has('keys:sandbox')).toBe(true)
})

test('secrets never reach the browser or the log', async () => {
  const c = await h.ready('both')
  h.plaid.on('/transactions/sync', () => page('cursor-value'))
  await h.provider.synchronize({ connection: c })
  h.plaid.on('/transactions/sync', () => ({ status: 400, body: { error_type: 'X', error_code: 'ODD', error_message: `${SECRET} access-sandbox-mock-1` } }))
  await h.provider.synchronize({ connection: c }).catch(() => undefined)
  h.plaid.on('/item/remove', () => plaidError('INVALID_API_KEYS', 'INVALID_INPUT'))
  await h.provider.disconnect(c).catch(() => undefined)
  await h.openPage((await h.api('POST', '/v1/setup-session', {})).json.url)
  await h.api('GET', '/v1/connections')

  const said = h.said.join('\n')
  const logged = h.logs.join('\n')
  expect(h.said.length).toBeGreaterThan(10)
  expect(h.logs.length).toBeGreaterThan(10)
  for (const secret of [SECRET, CLIENT_ID, 'access-sandbox-mock-1', 'public-sandbox-mock-token']) {
    expect(said).not.toContain(secret)
    expect(logged).not.toContain(secret)
  }
  for (const value of [h.bearer(), h.codes[0].replace('-', ''), 'link-sandbox-mock-token', 'ticket=', 'First Test Bank', 'cursor-value', c.id]) expect(logged).not.toContain(value)
  // The pairing token itself is stored only as a hash.
  expect([...h.vault.data.values()].join()).not.toContain(h.bearer())
})

test('the log redacts values it was told about and Plaid-shaped tokens', () => {
  const lines: string[] = []
  const log = createLog((l) => lines.push(l))
  log.hide('hunter2-secret')
  log.line('a hunter2-secret b access-production-1234-abcd\nforged line')
  expect(lines[0]).toMatch(/a \[redacted\] b \[redacted\] forged line$/)
})
