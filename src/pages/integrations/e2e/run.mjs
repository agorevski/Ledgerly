/**
 * Browser test of connections: the production build, the real local service, and the mock Plaid server from server/test.
 * It also watches every page for breaches of the content security policy, during imports, OCR and offline use as well.
 * Needs server/node_modules. Run from the project root: node src/pages/integrations/e2e/run.mjs
 * PORT picks the app's port (5306). SHOTS names a folder for screenshots. DEV=1 uses the development server, which has no policy.
 */
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve as path } from 'node:path'
import { chromium } from 'playwright'
import { build, createServer as createDev, preview } from 'vite'
import { createLocalServer } from '../../../../server/src/http.ts'
import { accounts, CLIENT_ID, page as plaidPage, plaidError, SECRET, startMockPlaid, transaction } from '../../../../server/test/mock-plaid.ts'
import { ROUTES } from '../../../app/router.ts'
import * as statements from '../../../integrations/pdf/fixtures.ts'

const PORT = Number(process.env.PORT ?? 5306)
const SERVICE_PORT = PORT + 1000
const APP = `http://localhost:${PORT}`
const shots = process.env.SHOTS

const plaid = await startMockPlaid()
const secrets = new Map()
const vault = { problem: async () => undefined, get: async (k) => secrets.get(k), set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) }
let code = ''
const startService = async () => {
  const server = createLocalServer({ origins: [APP], vault, plaidBaseUrl: plaid.url, restartDelayMs: 1, write: () => undefined, announce: (c) => { code = c } })
  await server.listen(SERVICE_PORT)
  server.service.newPairingCode()
  return server
}
let service = await startService()

const dev = !!process.env.DEV
const outDir = path('node_modules/.ledgerly-integrations-e2e')
const at = { port: PORT, strictPort: true }
if (!dev) await build({ logLevel: 'error', build: { outDir, emptyOutDir: true, rolldownOptions: { input: { index: path('index.html'), second: path('src/pages/integrations/e2e/second.html') } } } })
const app = dev ? await (await createDev({ logLevel: 'error', server: at })).listen() : await preview({ logLevel: 'error', build: { outDir }, preview: at })

const listen = (server, port, host) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server)) })
const stop = (server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
/** Another program at the name `localhost`, where the service does not listen. Nothing may reach it. */
const strays = []
const stray = await listen(createServer((q, r) => { strays.push(q.url); r.end() }), SERVICE_PORT, '::1')
/** A program that takes the port of the stopped service and says whatever might help it. */
const impostor = async (delay = 0) => {
  const seen = []
  const server = await listen(createServer(async (q, r) => {
    let body = ''
    for await (const chunk of q) body += chunk
    if (q.method !== 'OPTIONS') seen.push({ path: q.url, authorization: q.headers.authorization, body })
    await new Promise((done) => setTimeout(done, delay))
    const script = 'javascript:document.write("stolen")'
    r.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': q.headers.origin ?? '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'x-ledgerly-proof': 'x'.repeat(43) })
    r.end(JSON.stringify({ url: script, ticket: script, token: 'x', nonce: 'x'.repeat(43), time: '1', proof: 'x'.repeat(43), configured: true, environment: 'sandbox', connections: [] }))
  }), SERVICE_PORT, '127.0.0.1')
  return { seen, close: () => stop(server) }
}
const browser = await chromium.launch()
const problems = []
/** Stands in for Plaid's script. With `oauth` the bank first sends the browser away, and back to the redirect address. */
let oauth = false
const link = () => `window.Plaid={create:(o)=>({open(){
  if(${oauth}&&!o.receivedRedirectUri)location.href='http://localhost:${SERVICE_PORT}/oauth/return?oauth_state_id=state-1';
  else setTimeout(()=>o.onSuccess('public-sandbox-mock-token',{institution:{institution_id:'${oauth ? 'ins_2' : 'ins_1'}'}}),50)}})}`

const open = async (options = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, ...options })
  const requests = []
  context.on('request', (r) => { if (!r.url().startsWith(APP) && !/^(data|blob|about):/.test(r.url())) requests.push(r.url()) })
  await context.route('https://cdn.plaid.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: link() }))
  await context.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP ${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)))
  const watch = (p) => {
    p.on('pageerror', (e) => problems.push(e.message))
    // Failed requests are part of these scenarios. Anything else in the console is not.
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(m.text())) problems.push(m.text()) })
  }
  context.on('page', watch)
  return { context, requests, page: await context.newPage() }
}
/** Runs something that the policy must stop, and takes the reports of it out of the problems. */
const breaching = async (work) => {
  const before = problems.length
  const result = await work()
  await new Promise((r) => setTimeout(r, 200))
  const reports = problems.splice(before)
  assert.ok(reports.length && reports.every((r) => /CSP|Content Security Policy/i.test(r)), `expected only policy reports: ${reports}`)
  return result
}
const sample = async (p) => { await p.goto(APP); await p.locator('.onboarding-option').first().click(); await p.getByText(/Good (morning|afternoon|evening)/).waitFor() }
const go = async (p, hash) => { await p.goto(`${APP}/#/${hash}`) }
const shot = async (p, name) => { if (shots) { await p.waitForTimeout(350); await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) } }
const rows = (p, table) => p.evaluate((t) => new Promise((resolve, reject) => {
  const q = indexedDB.open('ledgerly')
  q.onerror = () => reject(q.error)
  q.onsuccess = () => { const r = q.result.transaction(t).objectStore(t).getAll(); r.onsuccess = () => { q.result.close(); resolve(r.result) } }
}), table)
const step = async (name, work) => { process.stdout.write(`${name} ... `); await work(); console.log('ok') }
const bankRows = async (p) => (await rows(p, 'transactions')).filter((t) => t.batchId)
const sync = (p) => p.getByRole('button', { name: 'Synchronise now' }).click()
/** Waits for one more finished run than last time. Messages on screen can still be from the run before. */
let finished = 0
const upToDate = async (p, status = 'succeeded') => {
  for (let i = 0; i < 250; i++) {
    const runs = (await rows(p, 'syncRuns')).filter((r) => r.status !== 'running').sort((a, b) => a.startedAt - b.startedAt)
    if (runs.length > finished) {
      finished = runs.length
      assert.equal(runs.at(-1).status, status)
      return
    }
    await p.waitForTimeout(100)
  }
  throw new Error('The run did not finish')
}

const tx = (id, amount, { name = `Shop ${id}`, ...more } = {}) => transaction(id, amount, { name, original_description: name, ...more })
let failed = false
try {
  const { context, page: p, requests } = await open()

  await step('no connection: every page works and nothing leaves the app', async () => {
    await sample(p)
    for (const r of [...ROUTES, 'accounts/checking', 'accounts/checking/reconcile', 'import/history', 'settings/rules', 'settings/integrations', 'settings/data', 'settings/about']) { await go(p, r); await p.waitForTimeout(400) }
    await p.reload()
    await p.waitForTimeout(2500)
    assert.deepEqual(requests, [])
    await go(p, 'settings/integrations')
    await p.getByText('10 connections in total').waitFor()
    assert.equal(await p.locator('input[type=password]').count(), 0)
    await shot(p, 'off')
  })

  await step('pairing', async () => {
    await p.getByText('Set it up').click()
    await p.getByText(`npm start -- --origin ${APP}`).waitFor()
    await shot(p, 'setup')
    await p.getByRole('button', { name: 'The service uses another port' }).click()
    await p.getByLabel('Service address').fill(`http://127.0.0.1:${SERVICE_PORT}`)
    const pair = p.getByRole('button', { name: 'Pair', exact: true })
    await p.getByLabel('Pairing code').fill('AAAA-AAAA')
    await pair.click()
    await p.getByText('The code has 24 letters and digits').waitFor()
    await p.getByLabel('Pairing code').fill('AAAA-'.repeat(6))
    await pair.click()
    await p.getByText('That code is not right').waitFor()
    await p.getByLabel('Pairing code').fill(code)
    await p.getByRole('button', { name: 'Pair', exact: true }).click()
    await p.getByRole('button', { name: 'Enter Plaid keys' }).waitFor()
    await shot(p, 'paired')
    const kept = await p.evaluate(() => new Promise((resolve, reject) => {
      const q = indexedDB.open('ledgerly-service')
      q.onerror = () => reject(q.error)
      q.onsuccess = () => {
        const r = q.result.transaction('keys').objectStore('keys').get('service')
        r.onsuccess = () => { q.result.close(); void crypto.subtle.exportKey('raw', r.result.key).then(() => resolve('exported'), (e) => resolve(e.name)) }
      }
    }))
    assert.equal(kept, 'InvalidAccessError', 'the key cannot be read back')
  })

  const keys = async (environment, redirect = '') => {
    const [w] = await Promise.all([context.waitForEvent('page'), p.getByRole('button', { name: /Plaid keys/ }).click()])
    await w.waitForURL(/\/setup/)
    await w.locator('#environment').selectOption(environment)
    await w.locator('#clientId').fill(CLIENT_ID)
    await w.locator('#secret').fill(SECRET)
    await w.locator('#redirectUri').fill(redirect)
    await w.locator('#save').click()
    await w.getByText('Saved. You can close').waitFor()
    await w.close()
    // Coming back focuses the app, which looks again.
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  }
  const finishLink = async (button) => {
    const [w] = await Promise.all([context.waitForEvent('page'), button.click()])
    await w.waitForURL(/\/link/)
    if (await w.locator('#ack').isVisible()) await w.locator('#ack').check()
    await w.locator('#go').click()
  }

  await step('keys are entered on the page of the service only', async () => {
    await keys('production')
    await p.getByRole('button', { name: 'Connect an institution' }).click()
    await p.getByText('This creates a real connection at Plaid').waitFor()
    await shot(p, 'production-warning')
    await p.getByRole('button', { name: 'Continue' }).click()
    await p.getByText('Tick the box to continue.').waitFor()
    assert.equal(plaid.to('/link/token/create').length, 0)
    await p.getByRole('button', { name: 'Cancel' }).click()
    await keys('sandbox')
    await p.getByText('Sandbox, test data').waitFor()
    const stored = await p.evaluate(() => JSON.stringify({ ...localStorage }))
    assert.ok(!stored.includes(SECRET) && !stored.includes(CLIENT_ID))
  })

  await step('a program that takes the port learns nothing and opens nothing', async () => {
    await service.close()
    const { seen, close } = await impostor(400)
    const [w] = await Promise.all([context.waitForEvent('page'), p.getByRole('button', { name: 'Change Plaid keys' }).click()])
    // The empty window has the app's origin while it waits, so it must have no way back and run nothing.
    assert.equal(await w.evaluate(() => window.opener), null)
    const run = () => w.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.ran = true'; document.head.append(s); return window.ran === true })
    if (!dev) assert.equal(await breaching(run), false)
    if (!w.isClosed()) await w.waitForEvent('close')
    await p.getByText('could not prove its identity').first().waitFor()
    await p.getByText('Not trusted', { exact: true }).waitFor()
    await shot(p, 'not-trusted')
    assert.ok(seen.length > 0)
    for (const s of seen) {
      assert.deepEqual([s.path, s.authorization], ['/v1/challenge', undefined])
      assert.deepEqual(Object.keys(JSON.parse(s.body)), ['id', 'nonce'])
    }
    await close()
    service = await startService()
    await p.getByRole('button', { name: 'Check again' }).click()
    await p.getByText('Sandbox, test data').waitFor()
  })

  plaid.state.accounts = [accounts.checking, accounts.card]
  let changes = []
  plaid.on('/transactions/sync', (b) => (b.cursor ? changes.shift()?.() ?? plaidPage(b.cursor)
    : plaidPage('c1', { added: [tx('a', 12.34), tx('b', -1500, { name: 'ACME PAYROLL' }), tx('wait', 20, { pending: true, name: 'Corner Cafe' }), tx('card', 33, { account_id: 'acc-card' })], transactions_update_status: 'INITIAL_UPDATE_COMPLETE' })))

  await step('connecting saves the connection before its accounts are chosen', async () => {
    await p.getByRole('button', { name: 'Connect an institution' }).click()
    await p.getByText('Sandbox is on').waitFor()
    await finishLink(p.getByRole('button', { name: 'Continue' }))
    await p.getByText('Accounts at First Test Bank').waitFor()
    await shot(p, 'link-accounts')
    await p.reload()
    await p.getByText('Nothing is fetched until you choose').waitFor()
    assert.equal(plaid.to('/transactions/sync').length, 0)
    await p.getByRole('button', { name: 'Choose accounts' }).click()
    await p.getByRole('button', { name: 'Save and synchronise' }).click()
    await upToDate(p)
  })

  await step('first synchronisation: entries, balances and pending', async () => {
    const list = await bankRows(p)
    assert.deepEqual(list.map((t) => [t.payee, t.amount, t.status]).sort(), [['ACME PAYROLL', 150000, 'cleared'], ['Corner Cafe', 2000, 'pending'], ['Shop a', 1234, 'cleared'], ['Shop card', 3300, 'cleared']])
    const [c] = await rows(p, 'connections')
    assert.equal(c.schedule, 'daily')
    assert.ok(c.checkpoint.includes('c1'))
    assert.ok(await p.evaluate(() => localStorage.getItem('ledgerly.sync-again')), 'older history is expected, so another run is planned')
    await p.getByText('Accounts, data and history').click()
    await p.getByText('Pending transactions', { exact: true }).waitFor()
    await shot(p, 'connected')
    await p.getByRole('link', { name: 'Test checking' }).click()
    await p.getByText('Where this data comes from').waitFor()
    await p.locator('.acc-badges').getByText('Synced').waitFor()
    // The starting balance is worked out so that the ledger agrees with the institution.
    await p.getByText('Matches').first().waitFor()
    await shot(p, 'account-synced')
  })

  await step('later synchronisation: pending becomes posted once, and edits are kept', async () => {
    const pending = (await bankRows(p)).find((t) => t.status === 'pending')
    changes = [() => plaidPage('c2', { added: [tx('posted', 23.5, { pending_transaction_id: 'wait', name: 'Corner Cafe' })], removed: [{ transaction_id: 'wait', account_id: 'acc-checking' }] })]
    await go(p, 'settings/integrations')
    await sync(p)
    await upToDate(p)
    const cafe = (await bankRows(p)).filter((t) => t.payee === 'Corner Cafe')
    assert.deepEqual(cafe.map((t) => [t.id, t.amount, t.status]), [[pending.id, 2350, 'cleared']])
    await sync(p)
    await upToDate(p)
    assert.equal((await bankRows(p)).length, 4)
  })

  await step('expired sign-in, then signing in again', async () => {
    plaid.state.itemError = { error_code: 'ITEM_LOGIN_REQUIRED', error_type: 'ITEM_ERROR' }
    await sync(p)
    await upToDate(p, 'failed')
    await p.locator('.ig-error').getByText('wants you to sign in again').waitFor()
    await shot(p, 'needs-login')
    await go(p, 'accounts')
    await p.getByText('Synced, sign in again').first().waitFor()
    await shot(p, 'accounts-list')
    await go(p, 'settings/integrations')
    plaid.state.itemError = null
    await p.locator('.ig-error').getByRole('button', { name: 'Sign in again' }).click()
    await finishLink(p.getByRole('button', { name: 'Continue' }))
    await p.locator('.ig-head').getByText('Connected').waitFor()
    assert.equal(plaid.state.issued, 1)
    assert.equal((await rows(p, 'connections')).length, 1)
    await upToDate(p)
  })

  await step('rate limit: waits as long as asked, then continues', async () => {
    changes = [() => plaidError('RATE_LIMIT', 'RATE_LIMIT_EXCEEDED', 429, { 'retry-after': '3' }), () => plaidPage('c3', { added: [tx('late', 5)] })]
    await sync(p)
    await p.getByText(/Trying again in/).waitFor()
    await shot(p, 'rate-limit')
    await upToDate(p)
    assert.equal((await bankRows(p)).filter((t) => t.payee === 'Shop late').length, 1)
  })

  await step('two tabs: one runs, the other sees it, and nothing is stored twice', async () => {
    const q = await context.newPage()
    await go(q, 'settings/integrations')
    await q.getByRole('button', { name: 'Synchronise now' }).waitFor()
    let release
    const gate = new Promise((r) => { release = r })
    const before = plaid.to('/transactions/sync').length
    // The mock answers at once, so the service's reply is held back in the browser instead.
    await p.route('**/v1/connections/*/sync', async (r) => { await gate; await r.continue() })
    changes = [() => plaidPage('c4', { added: [tx('shared', 7)] })]
    await sync(p)
    await q.getByText('Being updated in another tab').waitFor()
    assert.ok(await q.getByRole('button', { name: 'Synchronise now' }).isDisabled())
    release()
    await upToDate(p)
    await p.unroute('**/v1/connections/*/sync')
    await sync(q)
    await upToDate(q)
    assert.equal(plaid.to('/transactions/sync').length, before + 2)
    assert.equal(plaid.to('/transactions/sync').at(-1).cursor, 'c4')
    assert.equal((await bankRows(p)).filter((t) => t.payee === 'Shop shared').length, 1)
    await q.close()
  })

  await step('service stopped: plain words, and the rest keeps working', async () => {
    await service.close()
    await sync(p)
    await upToDate(p, 'failed')
    await p.locator('.ig-error').getByText('The local service is not running').waitFor()
    await p.reload()
    await p.getByText('Not running', { exact: true }).waitFor()
    await shot(p, 'stopped')
    await go(p, 'accounts')
    await p.getByText('Net worth').first().waitFor()
    await go(p, 'settings/integrations')
    await p.getByRole('button', { name: 'More for First Test Bank' }).click()
    await p.getByRole('menuitem', { name: 'Disconnect' }).click()
    await p.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await p.getByRole('button', { name: 'Stop using it here only' }).waitFor()
    assert.equal((await rows(p, 'connections'))[0].status, 'error')
    await shot(p, 'disconnect-stopped')
    await p.getByRole('button', { name: 'Cancel' }).click()
    service = await startService()
    await sync(p)
    await upToDate(p)
  })

  await step('narrow and dark', async () => {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const [hash, name] of [['settings/integrations', 'narrow-integrations'], ['accounts', 'narrow-accounts'], ['settings/rules', 'narrow-rules']]) {
      await go(p, hash)
      await p.waitForTimeout(500)
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${hash} is wider than the screen`)
      await shot(p, name)
    }
    await p.setViewportSize({ width: 1440, height: 950 })
    await p.emulateMedia({ colorScheme: 'dark' })
    await go(p, 'settings/integrations')
    await shot(p, 'dark-integrations')
    await p.emulateMedia({ colorScheme: 'light' })
  })

  await step('disconnecting ends it at Plaid and takes out only untouched entries', async () => {
    const edited = (await bankRows(p)).find((t) => t.payee === 'Shop a')
    await go(p, `accounts/${edited.accountId}`)
    await p.getByRole('button', { name: 'Shop a' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByRole('button', { name: /Add notes/ }).click()
    await dialog.getByLabel(/Notes/).fill('Mine')
    await dialog.getByRole('button', { name: /^Save/ }).click()
    await dialog.waitFor({ state: 'detached' })
    await go(p, 'settings/integrations')
    await p.getByRole('button', { name: 'More for First Test Bank' }).click()
    await p.getByRole('menuitem', { name: 'Disconnect' }).click()
    await p.getByText('Take its entries out').click()
    await shot(p, 'disconnect')
    await p.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await p.getByText(/First Test Bank is disconnected/).waitFor()
    assert.equal(plaid.state.removed.length, 1)
    assert.deepEqual((await bankRows(p)).map((t) => [t.payee, t.notes]), [['Shop a', 'Mine']])
    const [c] = await rows(p, 'connections')
    assert.equal(c.status, 'disconnected')
    assert.equal(c.checkpoint, undefined)
    await p.getByText('Disconnected', { exact: true }).waitFor()
    await shot(p, 'after-disconnect')
  })

  await step('a connection made by a closed tab is found again', async () => {
    await p.getByRole('button', { name: 'Connect an institution' }).click()
    await finishLink(p.getByRole('button', { name: 'Continue' }))
    await p.getByText('Accounts at First Test Bank').waitFor()
    await p.getByRole('button', { name: 'Decide later' }).click()
    await p.evaluate(() => new Promise((resolve) => { const q = indexedDB.open('ledgerly'); q.onsuccess = () => { const t = q.result.transaction(['connections', 'sourceAccounts', 'syncRuns'], 'readwrite'); for (const n of t.objectStoreNames) t.objectStore(n).clear(); t.oncomplete = () => { q.result.close(); resolve() } } }))
    await p.reload()
    await p.getByText('Connections this browser does not use').waitFor()
    await shot(p, 'orphan')
    await p.getByRole('button', { name: 'Use here' }).click()
    await p.getByText('Accounts at First Test Bank').waitFor()
    await p.getByRole('button', { name: 'Decide later' }).click()
    assert.equal((await rows(p, 'connections')).length, 1)
  })

  await step('a bank that returns through the redirect address', async () => {
    assert.deepEqual(strays, [], 'nothing was sent to localhost')
    await stop(stray)
    await keys('sandbox', `http://localhost:${SERVICE_PORT}/oauth/return`)
    await p.getByText('Sandbox, test data').waitFor()
    oauth = true
    await p.getByRole('button', { name: 'Connect an institution' }).click()
    const before = requests.length
    await finishLink(p.getByRole('button', { name: 'Continue' }))
    await p.getByText('Accounts at First Test Bank').waitFor()
    await p.getByRole('button', { name: 'Decide later' }).click()
    assert.equal((await rows(p, 'connections')).length, 2)
    assert.deepEqual(requests.slice(before).filter((u) => u.startsWith('http://localhost:')), [`http://localhost:${SERVICE_PORT}/oauth/return?oauth_state_id=state-1`])
  })

  await step('a pairing from an earlier version ends with an explanation', async () => {
    const old = await open()
    await old.page.goto(APP)
    await old.page.evaluate((url) => localStorage.setItem('ledgerly.plaid-service', JSON.stringify({ url, token: 'old-token' })), `http://localhost:${SERVICE_PORT}`)
    await sample(old.page)
    await go(old.page, 'settings/integrations')
    await old.page.getByText('Earlier pairings have ended').waitFor()
    assert.deepEqual(old.requests, [])
    service.service.newPairingCode()
    await old.page.getByLabel('Pairing code').fill(code)
    await old.page.getByRole('button', { name: 'Pair', exact: true }).click()
    await old.page.getByText('Sandbox, test data').first().waitFor()
    assert.ok(!(await old.page.evaluate(() => JSON.stringify({ ...localStorage }))).includes('old-token'))
    await old.context.close()
  })

  await step('a second provider uses the same screens', async () => {
    const two = await open()
    const s = two.page
    const HUB = `${APP}/src/pages/integrations/e2e/second.html`
    await s.goto(HUB)
    await s.locator('.onboarding-option').first().click()
    await s.getByText(/Good (morning|afternoon|evening)/).waitFor()
    await s.goto(`${HUB}#/settings/integrations`)
    const card = s.locator('.ig-service', { hasText: 'Automatic updates through Example Hub' })
    await s.getByText('Automatic updates through Plaid').waitFor()
    await card.getByLabel('Hub name').fill('you')
    await card.getByRole('button', { name: 'Join' }).click()
    await card.getByText('does not know that name').waitFor()
    await card.getByLabel('Hub name').fill('me')
    await card.getByRole('button', { name: 'Join' }).click()
    await card.getByText('Hub ready').waitFor()
    await card.getByRole('button', { name: 'Connect an institution' }).click()
    await s.getByText('This costs three coins').waitFor()
    await s.getByRole('button', { name: 'Continue' }).click()
    await s.getByText('Tick the box to continue.').waitFor()
    await s.getByLabel('Pay three coins').check()
    await s.getByRole('button', { name: 'Continue' }).click()
    await s.getByText('Accounts at Hub Bank').waitFor()
    await s.getByRole('button', { name: 'Save and synchronise' }).click()
    await s.getByText('Through Example Hub', { exact: true }).waitFor()
    finished = 0
    await upToDate(s)
    await shot(s, 'second-provider')
    await s.evaluate(() => { window.second.state.login = true })
    await sync(s)
    await s.locator('.ig-error').getByRole('button', { name: 'Sign in again' }).click()
    await s.getByText('Example Hub asks for your consent.').waitFor()
    await s.getByRole('button', { name: 'Continue' }).click()
    await s.locator('.ig-head').getByText('Connected').waitFor()
    await s.getByRole('button', { name: 'More for Hub Bank' }).click()
    assert.equal(await s.getByRole('menuitem', { name: /newer data/ }).count(), 0, 'not offered, because it is not declared')
    await s.getByRole('menuitem', { name: 'Disconnect' }).click()
    await s.getByText('Example Hub forgets your consent.').waitFor()
    await s.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await s.getByText('Hub Bank is disconnected').waitFor()
    const calls = await s.evaluate(() => window.second.calls)
    assert.deepEqual(calls.filter((c) => !c.startsWith('sync')), ['connect', 'reconnect hub-connection', 'disconnect hub-connection'])
    const [c] = await rows(s, 'connections')
    assert.deepEqual([c.providerId, c.status], ['hub', 'disconnected'])
    assert.deepEqual(two.requests, [], 'Plaid was never contacted')
    await two.context.close()
  })

  if (!dev) await step('the policy: imports, OCR and offline use work, and foreign code and addresses do not', async () => {
    const other = await open()
    const f = other.page
    await sample(f)
    await f.evaluate(() => navigator.serviceWorker.ready)
    const add = (name, mimeType, buffer) => f.locator('input[type=file][aria-label="Files to import"]').setInputFiles({ name, mimeType, buffer: Buffer.from(buffer) })
    await go(f, 'import')
    await add('bank.csv', 'text/csv', 'Date,Description,Amount\n12/14/2026,Corner Shop,-12.34\n12/15/2026,Salary,1500.00\n')
    await f.getByRole('button', { name: 'Looks right' }).click()
    await f.getByText('Which account is this?').waitFor()

    const studio = await other.context.newPage()
    await studio.setViewportSize({ width: 612, height: 792 })
    await studio.setContent(`<body style="margin:0;background:#fff;font-family:Arial,Helvetica,sans-serif">${statements.card[0].map((t) =>
      `<span style="position:absolute;white-space:pre;top:${t.y - (t.size ?? 9)}px;${t.right ? `right:${612 - t.x}px` : `left:${t.x}px`};font-size:${t.size ?? 9}px">${t.text}</span>`).join('')}`)
    const big = await browser.newContext({ viewport: { width: 612, height: 792 }, deviceScaleFactor: 3 })
    const camera = await big.newPage()
    await camera.setContent(await studio.content())
    const jpeg = await camera.screenshot({ type: 'jpeg', quality: 85 })
    await big.close()
    await studio.close()
    const scan = statements.makeScan([{ jpeg, width: 612 * 3, height: 792 * 3 }])
    const read = async (name, bytes) => {
      await f.reload()
      await go(f, 'import')
      await add(name, 'application/pdf', bytes)
      await f.getByText('Compare with the statement').waitFor({ timeout: 60_000 })
      await f.waitForTimeout(800)
    }
    await read('card.pdf', statements.makePdf(statements.card))
    await shot(f, 'pdf')
    await read('scan.pdf', scan)
    await f.getByText('One page is a scan').waitFor()
    await shot(f, 'scan')

    const blocked = await breaching(() => f.evaluate(async () => {
      const s = document.createElement('script')
      s.textContent = 'window.ran = true'
      document.head.append(s)
      const refused = (work) => Promise.resolve().then(work).then(() => false, () => true)
      // Code run by the test tool itself may use eval, so this is tried from a timer of the page.
      const later = (work) => new Promise((resolve, reject) => setTimeout(() => { try { resolve(work()) } catch (e) { reject(e) } }))
      // eslint-disable-next-line no-eval -- checks that the page's security policy refuses eval.
      return [window.ran === undefined, await refused(() => fetch('https://example.com/')), await refused(() => fetch('http://localhost:1/')), await refused(() => later(() => (0, eval)('1')))]
    }))
    assert.deepEqual(blocked, [true, true, true, true])

    await app.close()
    await assert.rejects(fetch(APP))
    await f.goto(APP)
    for (const r of ROUTES) { await go(f, r); await f.waitForTimeout(250) }
    await read('scan.pdf', scan)
    await f.getByText('One page is a scan').waitFor()
    assert.deepEqual(other.requests.filter((u) => !u.startsWith('https://example.com') && !u.startsWith('http://localhost:1/')), [])
    await other.context.close()
  })
  assert.ok(requests.every((u) => u.startsWith(`http://127.0.0.1:${SERVICE_PORT}/`) || u.startsWith(`http://localhost:${SERVICE_PORT}/oauth/return?`) || u.startsWith('https://cdn.plaid.com/')), 'only the local service, and Plaid from its own page')
  assert.deepEqual(problems, [])
  console.log('All passed')
} catch (e) {
  failed = true
  console.error(`failed\n${e.stack}`)
  for (const c of browser.contexts()) for (const [i, w] of c.pages().entries()) if (shots) await w.screenshot({ path: `${shots}/failure-${i}.png` }).catch(() => undefined)
  if (problems.length) console.error('Console:', problems.slice(0, 5))
}
await browser.close()
await app.close().catch(() => undefined)
await stop(stray)
if (!dev) await rm(outDir, { recursive: true, force: true })
await service.close().catch(() => undefined)
await plaid.close()
process.exit(failed ? 1 : 0)
