import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { builtInFunds, createExposureHandler, readFunds, type Options } from './exposure-server.ts'
import { cells, writeTables, type Cells } from './fund-csv.ts'

const SCRATCH = fileURLToPath(new URL('../dev-dist', import.meta.url))
const posix = test.skipIf(process.platform === 'win32')

let base: string
let root: string
let server: Server
let port: number
let options: Options

const put = (stocks: Cells[], funds: Cells[]) => writeTables(join(root, 'data/exposure'), stocks, funds)
const requests = () => readdirSync(join(root, 'data')).filter((n) => n.startsWith('exposure-request')).sort()
const promptFor = (file: string) => `Read .github/skills/fund-data/SKILL.md and follow it for the funds listed in data/${file}.`

beforeEach(async () => {
  mkdirSync(SCRATCH, { recursive: true })
  base = mkdtempSync(join(SCRATCH, 'exposure-test-'))
  root = join(base, `it's a "repo" $(x)`.replaceAll('"', process.platform === 'win32' ? '' : '"'))
  mkdirSync(join(root, 'data'), { recursive: true })
  options = { root, platform: 'linux', now: () => new Date(2026, 5, 1) }
  server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    void createExposureHandler(options)(req, res, () => { res.statusCode = 299; res.end('{}') })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  rmSync(base, { recursive: true, force: true })
  try { rmdirSync(SCRATCH) } catch { /* used by something else */ }
})

const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<{ status: number; headers: Record<string, unknown>; json: any }>((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''
      res.on('data', (c) => { text += c }).on('end', () => done({ status: res.statusCode!, headers: res.headers, json: JSON.parse(text) }))
    })
    req.on('error', fail)
    req.end(body)
  })
const launch = (body: unknown, headers: Record<string, string> = {}) =>
  call('POST', '/api/exposure/request', { origin: `http://localhost:${port}`, 'content-type': 'application/json', ...headers }, typeof body === 'string' ? body : JSON.stringify(body))
const VTI = { cli: 'copilot', symbols: [{ symbol: 'VTI', name: 'Total Market' }] }

test('every row is read as it is now, local or not, and a bad one is named', async () => {
  put([cells('MSFT')], [cells('VTI'), cells('PLAN-1', { local: 'yes' }), cells('BND', { companies: 'A=2' })])
  const { status, headers, json } = await call('GET', '/api/exposure')
  expect(status).toBe(200)
  expect(headers['cache-control']).toBe('no-store')
  expect(json.files.map((f: { symbol: string }) => f.symbol)).toEqual(['MSFT', 'VTI', 'PLAN-1'])
  expect(json.problems).toEqual([{ file: 'funds.csv: BND', symbol: 'BND', problems: [expect.any(String)] }])
  const version = async () => (await call('GET', '/api/exposure/version')).json.version
  const before = await version()
  expect(await version()).toBe(before)
  put([cells('MSFT')], [cells('VTI'), cells('PLAN-1', { local: 'yes', name: 'New name' })])
  expect(await version()).not.toBe(before)
  expect((await call('GET', '/api/exposure')).json.files[2].name).toBe('New name')
})

test('local rows are never built in, and other bad rows stop the build', () => {
  const now = new Date(2026, 5, 1)
  put([], [cells('VTI'), cells('PLAN-1', { local: 'yes' }), cells('PLAN-2', { local: 'yes', name: '' })])
  expect(builtInFunds(root, now, true).map((f) => f.symbol)).toEqual(['VTI'])
  put([], [cells('PLAN-1')])
  expect(() => builtInFunds(root, now, true)).toThrow(/PLAN-1.*column local/)
  expect(builtInFunds(root, now, false)).toEqual([])
  rmSync(join(root, 'data/exposure/funds.csv'))
  expect(() => builtInFunds(root, now, true)).toThrow('funds.csv: does not exist')
})

posix('links never lead outside the data folder', () => {
  const outside = join(base, 'outside')
  writeTables(outside, [cells('MSFT')], [cells('VTI')])
  put([], [])
  rmSync(join(root, 'data/exposure/funds.csv'))
  symlinkSync(join(outside, 'funds.csv'), join(root, 'data/exposure/funds.csv'))
  expect(readFunds(root, '2026-06-01')).toEqual({ files: [], problems: [{ file: 'funds.csv', problems: ['is not a normal file'] }] })
  rmSync(join(root, 'data/exposure'), { recursive: true })
  symlinkSync(outside, join(root, 'data/exposure'))
  expect(readFunds(root, '2026-06-01')).toEqual({ files: [], problems: [{ file: 'data/exposure', problems: [expect.any(String)] }] })
})

test('missing folders mean no live funds but stop a production build', () => {
  rmSync(join(root, 'data'), { recursive: true })
  expect(readFunds(root, '2026-06-01')).toEqual({ files: [], problems: [] })
  expect(builtInFunds(root, options.now(), false)).toEqual([])
  expect(() => builtInFunds(root, options.now(), true)).toThrow('data/exposure does not exist')
})

test('only the page of this server may call, and no answer allows other sites', async () => {
  const other = 'http://localhost:3000'
  for (const headers of [
    { host: `evil.example:${port}` }, { host: `localhost.evil.example:${port}` }, { host: 'localhost' }, { host: 'localhost:1' }, { host: `[::1]:${port}` },
    { origin: other }, { origin: 'null' }, { origin: `https://localhost:${port}` }, { origin: `http://127.0.0.1:${port}` },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' },
  ] as Record<string, string>[]) {
    for (const r of [await call('GET', '/api/exposure', headers), await launch(VTI, headers)]) {
      expect(r.status, JSON.stringify(headers)).toBe(403)
      expect(r.json.error).toBeTypeOf('string')
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
    }
  }
  expect((await call('OPTIONS', '/api/exposure/request', { origin: other, 'access-control-request-method': 'POST' })).status).toBe(403)
  expect((await call('POST', '/api/exposure/request', { 'content-type': 'application/json' }, JSON.stringify(VTI))).status).toBe(403)
  expect(requests()).toEqual([])
  const own = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }
  const ok = await call('GET', '/api/exposure', own)
  expect(ok.status).toBe(200)
  expect(ok.headers['access-control-allow-origin']).toBeUndefined()
  expect((await launch(VTI, own)).json.command).toContain('copilot -i')
})

test('wrong methods, paths and types are refused, and other paths are left alone', async () => {
  expect((await call('GET', '/api/exposure/request')).status).toBe(405)
  expect((await call('GET', '/api/exposure/launcher')).status).toBe(404)
  expect((await call('GET', '/api/exposure/../../package.json')).status).toBe(404)
  expect((await call('GET', '/api/exposures')).status).toBe(299)
  expect((await launch(VTI, { 'content-type': 'text/plain' })).status).toBe(415)
})

test('a request that is not exactly right writes nothing', async () => {
  const symbols = VTI.symbols
  for (const body of [
    '{', '[]', 'null', { symbols }, { cli: 'bash', symbols }, { cli: 'copilot --yolo', symbols }, { cli: ['copilot'], symbols }, { cli: 'copilot' },
    { cli: 'copilot', symbols: [] }, { cli: 'copilot', symbols: Array.from({ length: 201 }, (_, i) => ({ symbol: `F${i}`, name: 'x' })) },
    ...['', '../X', 'A B', '$(ID)', '-X', 'A\nB', 5].map((symbol) => ({ cli: 'copilot', symbols: [{ symbol, name: 'x' }] })),
    { cli: 'copilot', symbols: [{ symbol: 'VTI' }] },
  ]) expect((await launch(body)).status, JSON.stringify(body)).toBe(400)
  expect((await launch({ ...VTI, padding: 'x'.repeat(300_000) })).status).toBe(413)
  expect(requests()).toEqual([])
})

test('funds go into the request file as data and never into the command', async () => {
  const name = `Evil\u0000\n\u001b[2J\u202e"; rm -rf ~ #${'x'.repeat(300)}`
  const { json } = await launch({ cli: 'copilot', symbols: [{ symbol: 'vti', name }, { symbol: 'VTI', name: 'again' }, { symbol: 'zz-9', name: '\n' }] })
  const written = JSON.parse(readFileSync(join(root, 'data', requests()[0]), 'utf8'))
  expect(written.requestedOn).toBe('2026-06-01')
  expect(written.funds.map((f: { symbol: string }) => f.symbol)).toEqual(['VTI', 'ZZ-9'])
  expect(written.funds[0].name).toMatch(/^Evil \[2J "; rm -rf ~ #x+$/)
  expect(written.funds[0].name).toHaveLength(160)
  expect(written.funds[1].name).toBe('ZZ-9')
  expect(json.command).not.toMatch(/Evil|VTI|ZZ-9/)
})

test('each request has its own file, and only old ones are removed', async () => {
  const now = options.now().getTime() / 1000
  const old = ['exposure-request.json', 'exposure-request-2026-05-30-1.json', 'exposure-request-notes.json']
  for (const [name, age] of [...old.map((n) => [n, 90_000] as const), ['exposure-request-2026-05-31-1.json', 80_000] as const]) {
    writeFileSync(join(root, 'data', name), '{}')
    utimesSync(join(root, 'data', name), now - age, now - age)
  }
  const files: string[] = []
  for (const symbol of ['VTI', 'BND']) {
    const { json } = await launch({ cli: 'copilot', symbols: [{ symbol, name: symbol }] })
    const file = /data\/(exposure-request-[\d-]+\.json)\./.exec(json.command)![1]
    expect(json.command).toContain(promptFor(file))
    files.push(file)
  }
  expect(files.map((f) => JSON.parse(readFileSync(join(root, 'data', f), 'utf8')).funds[0].symbol)).toEqual(['VTI', 'BND'])
  expect(requests()).toEqual(['exposure-request-2026-05-31-1.json', 'exposure-request-notes.json', ...files].sort())
})

test('200 funds with long names in any script fit', async () => {
  const symbols = Array.from({ length: 200 }, (_, i) => ({ symbol: `F${i}`, name: '基'.repeat(160) }))
  expect((await launch({ cli: 'copilot', symbols })).status).toBe(200)
  expect(JSON.parse(readFileSync(join(root, 'data', requests()[0]), 'utf8')).funds).toHaveLength(200)
})

posix('the copied command runs the tool in the folder with the fixed prompt', async () => {
  const bin = join(base, 'my bin')
  mkdirSync(bin)
  for (const name of ['copilot', 'claude', 'opencode']) {
    writeFileSync(join(bin, name), '#!/bin/sh\npwd\nfor a in "$@"; do echo "<$a>"; done\n')
    chmodSync(join(bin, name), 0o755)
  }
  const env = { PATH: `${bin}:/usr/bin:/bin` }
  for (const [cli, flags] of [['copilot', ['-i']], ['claude', []], ['opencode', ['--prompt']]] as const) {
    const { json } = await launch({ ...VTI, cli })
    const file = /exposure-request-[\d-]+\.json/.exec(json.command)![0]
    const expected = `${[root, ...[...flags, promptFor(file)].map((a) => `<${a}>`)].join('\n')}\n`
    expect(execFileSync('/bin/sh', ['-c', json.command], { env, cwd: '/', encoding: 'utf8' })).toBe(expected)
  }
})

test('on Windows the command changes to the folder first', async () => {
  options.platform = 'win32'
  const { json } = await launch({ ...VTI, cli: 'claude' })
  expect(json.command).toMatch(/^pushd ".*repo.*"\nclaude "Read .*\.json\."$/)
})
