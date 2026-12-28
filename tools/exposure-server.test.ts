import { execFileSync, type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { stringify } from 'yaml'
import { assertShareable, createExposureHandler, finder, readFunds, type Child, type Options } from './exposure-server.ts'

const SCRATCH = fileURLToPath(new URL('../dev-dist', import.meta.url))
const posix = test.skipIf(process.platform === 'win32')

let base: string
let root: string
let server: Server
let port: number
let spawned: { file: string; args: string[]; options: SpawnOptions }[]
let outcome: (file: string) => number | 'error' | 'running'
let options: Options

const fund = (symbol: string, extra = {}) => ({
  symbol, name: `Fund ${symbol}`, asOf: '2026-01-31', sourceUrl: 'https://example.com/fund.pdf', fetchedOn: '2026-02-01', weights: {}, ...extra,
})
const fundFile = (symbol: string, extra = {}) => stringify(fund(symbol, { updated_date: '2026-02-01T12:00:00Z', data_source: ['https://example.com/fund.pdf'], ...extra }))
const put = (path: string, content: unknown) => writeFileSync(join(root, 'data/exposure', path), typeof content === 'string' ? content : JSON.stringify(content))
const requests = () => readdirSync(join(root, 'data')).filter((n) => n.startsWith('exposure-request')).sort()
const promptFor = (file: string) => `Read .github/skills/fund-data/SKILL.md and follow it for the funds listed in data/${file}.`

beforeEach(async () => {
  mkdirSync(SCRATCH, { recursive: true })
  base = mkdtempSync(join(SCRATCH, 'exposure-test-'))
  root = join(base, `it's a "repo" $(x)`.replaceAll('"', process.platform === 'win32' ? '' : '"'))
  mkdirSync(join(root, 'data/exposure/local'), { recursive: true })
  spawned = []
  outcome = () => 'running'
  options = {
    root, platform: 'linux', env: { DISPLAY: ':0', NODE_ENV: 'production', npm_config_x: '1', KEEP: 'yes' }, settleMs: 20,
    now: () => new Date(2026, 5, 1), find: (name) => (name === 'opencode' ? undefined : `/bin/${name}`),
    spawn: (file, args, o) => {
      spawned.push({ file, args, options: o })
      const child = Object.assign(new EventEmitter(), { unref() {} })
      const result = outcome(file)
      if (result === 'error') setImmediate(() => child.emit('error', new Error('ENOENT')))
      else if (result !== 'running') setImmediate(() => child.emit('exit', result))
      return child as Child
    },
  }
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
  call('POST', '/api/exposure/launch', { origin: `http://localhost:${port}`, 'content-type': 'application/json', ...headers }, typeof body === 'string' ? body : JSON.stringify(body))
const VTI = { cli: 'copilot', symbols: [{ symbol: 'VTI', name: 'Total Market' }] }

test('local files win, a bad one hides its shared namesake, and the others stay', async () => {
  put('VTI.yaml', fundFile('VTI')); put('BND.yaml', fundFile('BND')); put('AGG.yaml', '{ nope'); put('VEA.yaml', fundFile('VWO')); put('odd name.yaml', fundFile('X')); put('OLD.json', fund('OLD'))
  put('local/VTI.yaml', fundFile('VTI', { name: 'Mine' })); put('local/BND.yaml', fundFile('BND', { weights: { sector: { nonsense: 1 } } }))
  const { status, headers, json } = await call('GET', '/api/exposure')
  expect(status).toBe(200)
  expect(headers['cache-control']).toBe('no-store')
  expect(json.files.map((f: { name: string }) => f.name)).toEqual(['Mine'])
  expect(json.problems.map((p: { file: string }) => p.file)).toEqual(['AGG.yaml', 'OLD.json', 'VEA.yaml', 'odd name.yaml', 'local/BND.yaml'])
  put('VT.yaml', fundFile('VT'))
  expect((await call('GET', '/api/exposure')).json.files).toHaveLength(2)
})

test('a fund that is not listed is refused in the shared folder and stops the build', () => {
  const now = new Date(2026, 5, 1)
  put('VTI.yaml', fundFile('VTI')); put('local/PLAN-2040.yaml', fundFile('PLAN-2040')); put('local/BND.yaml', '{')
  expect(() => assertShareable(root, now)).not.toThrow()
  put('PLAN-2050.yaml', fundFile('PLAN-2050'))
  const { files, problems } = readFunds(root, '2026-06-01')
  expect(files.map((f) => f.symbol)).toEqual(['PLAN-2040', 'VTI'])
  expect(problems[0]).toEqual({ file: 'PLAN-2050.yaml', problems: [expect.stringContaining('Move it to data/exposure/local')] })
  expect(() => assertShareable(root, now)).toThrow(/PLAN-2050\.yaml.*data\/exposure\/local/)
  rmSync(join(root, 'data/exposure/PLAN-2050.yaml'))
  put('AGG.yaml', '{')
  expect(() => assertShareable(root, now)).toThrow('AGG.yaml: is not valid YAML')
})

test('a shared JSON file is named, and a local one hides its shared namesake', () => {
  put('VTI.yaml', fundFile('VTI')); put('local/VTI.json', fund('VTI'))
  expect(readFunds(root, '2026-06-01')).toEqual({ files: [], problems: [{ file: 'local/VTI.json', problems: [expect.stringContaining('must be a YAML file')] }] })
})

posix('links never lead outside the data folder', () => {
  const outside = join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'VTI.yaml'), fundFile('VTI'))
  symlinkSync(join(outside, 'VTI.yaml'), join(root, 'data/exposure/VTI.yaml'))
  rmSync(join(root, 'data/exposure/local'), { recursive: true })
  symlinkSync(outside, join(root, 'data/exposure/local'))
  const { files, problems } = readFunds(root, '2026-06-01')
  expect(files).toEqual([])
  expect(problems.map((p) => p.file)).toEqual(['VTI.yaml', 'local/'])
})

test('missing folders mean no files', () => {
  rmSync(join(root, 'data'), { recursive: true })
  expect(readFunds(root, '2026-06-01')).toEqual({ files: [], problems: [] })
})

test('only the page of this server may call, and no answer allows other sites', async () => {
  const other = 'http://localhost:3000'
  for (const headers of [
    { host: `evil.example:${port}` }, { host: `localhost.evil.example:${port}` }, { host: 'localhost' }, { host: 'localhost:1' }, { host: `[::1]:${port}` },
    { origin: other }, { origin: 'null' }, { origin: `https://localhost:${port}` }, { origin: `http://127.0.0.1:${port}` },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' },
  ] as Record<string, string>[]) {
    for (const r of [await call('GET', '/api/exposure', headers), await call('GET', '/api/exposure/launcher', headers), await launch(VTI, headers)]) {
      expect(r.status, JSON.stringify(headers)).toBe(403)
      expect(r.json.error).toBeTypeOf('string')
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
    }
  }
  expect((await call('OPTIONS', '/api/exposure/launch', { origin: other, 'access-control-request-method': 'POST' })).status).toBe(403)
  expect((await call('POST', '/api/exposure/launch', { 'content-type': 'application/json' }, JSON.stringify(VTI))).status).toBe(403)
  expect(spawned).toEqual([])
  expect(requests()).toEqual([])
  const own = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }
  const ok = await call('GET', '/api/exposure', own)
  expect(ok.status).toBe(200)
  expect(ok.headers['access-control-allow-origin']).toBeUndefined()
  expect((await launch(VTI, own)).json.opened).toBe(true)
})

test('wrong methods, paths and types are refused, and other paths are left alone', async () => {
  expect((await call('GET', '/api/exposure/launch')).status).toBe(405)
  expect((await call('GET', '/api/exposure/../../package.json')).status).toBe(404)
  expect((await call('GET', '/api/exposures')).status).toBe(299)
  expect((await launch(VTI, { 'content-type': 'text/plain' })).status).toBe(415)
})

test('a request that is not exactly right starts nothing', async () => {
  const symbols = VTI.symbols
  for (const body of [
    '{', '[]', 'null', { symbols }, { cli: 'bash', symbols }, { cli: 'copilot --yolo', symbols }, { cli: ['copilot'], symbols }, { cli: 'copilot' },
    { cli: 'copilot', symbols: [] }, { cli: 'copilot', symbols: Array.from({ length: 201 }, (_, i) => ({ symbol: `F${i}`, name: 'x' })) },
    ...['', '../X', 'A B', '$(ID)', '-X', 'A\nB', 5].map((symbol) => ({ cli: 'copilot', symbols: [{ symbol, name: 'x' }] })),
    { cli: 'copilot', symbols: [{ symbol: 'VTI' }] },
  ]) expect((await launch(body)).status, JSON.stringify(body)).toBe(400)
  expect((await launch({ ...VTI, padding: 'x'.repeat(300_000) })).status).toBe(413)
  expect(spawned).toEqual([])
  expect(requests()).toEqual([])
})

test('funds go into the request file as data and never into the command', async () => {
  const name = `Evil\u0000\n\u001b[2J\u202e"; rm -rf ~ #${'x'.repeat(300)}`
  const { json } = await launch({ cli: 'copilot', symbols: [{ symbol: 'vti', name }, { symbol: 'VTI', name: 'again' }, { symbol: 'zz-9', name: '\n' }] })
  expect(json.opened).toBe(true)
  const written = JSON.parse(readFileSync(join(root, 'data', requests()[0]), 'utf8'))
  expect(written.requestedOn).toBe('2026-06-01')
  expect(written.funds.map((f: { symbol: string }) => f.symbol)).toEqual(['VTI', 'ZZ-9'])
  expect(written.funds[0].name).toMatch(/^Evil \[2J "; rm -rf ~ #x+$/)
  expect(written.funds[0].name).toHaveLength(160)
  expect(written.funds[1].name).toBe('ZZ-9')
  expect(JSON.stringify([json.command, spawned[0].args])).not.toMatch(/Evil|VTI|ZZ-9/)
})

test('each launch has its own request file, and only old ones are removed', async () => {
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
    expect(spawned.at(-1)!.args.at(-1)).toBe(promptFor(file))
    files.push(file)
  }
  expect(files.map((f) => JSON.parse(readFileSync(join(root, 'data', f), 'utf8')).funds[0].symbol)).toEqual(['VTI', 'BND'])
  expect(requests()).toEqual(['exposure-request-2026-05-31-1.json', 'exposure-request-notes.json', ...files].sort())
})

test('200 funds with long names in any script fit', async () => {
  const symbols = Array.from({ length: 200 }, (_, i) => ({ symbol: `F${i}`, name: '基'.repeat(160) }))
  expect((await launch({ cli: 'copilot', symbols })).json.opened).toBe(true)
  expect(JSON.parse(readFileSync(join(root, 'data', requests()[0]), 'utf8')).funds).toHaveLength(200)
})

posix('the terminal and the copied command run the tool in the folder with the fixed prompt', async () => {
  const bin = join(base, 'my bin')
  mkdirSync(bin)
  for (const name of ['copilot', 'claude', 'opencode']) {
    writeFileSync(join(bin, name), '#!/bin/sh\npwd\nfor a in "$@"; do echo "<$a>"; done\n')
    chmodSync(join(bin, name), 0o755)
  }
  options.find = (name) => finder('linux', { PATH: bin })(name) ?? (name === 'xterm' ? '/bin/xterm' : undefined)
  const env = { PATH: `${bin}:/usr/bin:/bin`, SHELL: '/bin/true' }
  for (const [cli, flags] of [['copilot', ['-i']], ['claude', []], ['opencode', ['--prompt']]] as const) {
    const { json } = await launch({ ...VTI, cli })
    const { file: terminal, args, options: o } = spawned.at(-1)!
    const file = /exposure-request-[\d-]+\.json/.exec(json.command)![0]
    expect([terminal, args[0], o.detached, o.shell, o.cwd]).toEqual(['/bin/xterm', '-e', true, false, root])
    expect(o.env).toEqual({ DISPLAY: ':0', KEEP: 'yes' })
    const expected = `${[root, ...[...flags, promptFor(file)].map((a) => `<${a}>`)].join('\n')}\n`
    expect(execFileSync(args[1], args.slice(2), { env, cwd: '/', encoding: 'utf8' })).toBe(expected)
    expect(execFileSync('/bin/sh', ['-c', json.command], { env, cwd: '/', encoding: 'utf8' })).toBe(expected)
  }
})

test('a terminal that fails is followed by the next one, then by a reason', async () => {
  outcome = (file) => (file === '/bin/x-terminal-emulator' ? 'error' : file === '/bin/gnome-terminal' ? 1 : 0)
  expect((await launch(VTI)).json.opened).toBe(true)
  expect(spawned.map((s) => s.file)).toEqual(['/bin/x-terminal-emulator', '/bin/gnome-terminal', '/bin/ptyxis'])
  outcome = () => 'error'
  expect((await launch(VTI)).json).toMatchObject({ opened: false, command: expect.stringContaining('copilot -i'), reason: expect.any(String) })
})

test('without a desktop or the tool nothing starts, but the command is given', async () => {
  expect((await launch({ ...VTI, cli: 'opencode' })).json).toMatchObject({ opened: false, reason: expect.stringContaining('not installed') })
  options.env = {}
  const { json } = await call('GET', '/api/exposure/launcher')
  expect(json).toMatchObject({ canOpen: false, reason: expect.any(String) })
  expect(json.clis.map((c: { installed: boolean }) => c.installed)).toEqual([true, true, false])
  expect((await launch(VTI)).json).toMatchObject({ opened: false, command: expect.stringContaining('copilot -i'), reason: json.reason })
  expect(requests()).toHaveLength(2)
  expect(spawned).toEqual([])
})

test('on macOS the script is constant and the quoted folder is an argument', async () => {
  options.platform = 'darwin'
  outcome = () => 0
  expect((await launch(VTI)).json.opened).toBe(true)
  const { args } = spawned[0]
  expect(args.slice(0, -1).join(' ')).not.toContain('repo')
  expect(args.at(-1)).toContain(`it'\\''s a`)
  outcome = () => 1
  expect((await launch(VTI)).json).toMatchObject({ opened: false, reason: expect.any(String) })
})

test('on Windows the folder is only the working directory', async () => {
  options.platform = 'win32'
  outcome = (file) => (file === '/bin/wt.exe' ? 'error' : 0)
  expect((await launch({ ...VTI, cli: 'claude' })).json.opened).toBe(true)
  expect(spawned.map((s) => s.file)).toEqual(['/bin/wt.exe', '/bin/cmd.exe'])
  for (const s of spawned) {
    expect(s.args.join(' ')).not.toContain('repo')
    expect(s.options).toMatchObject({ cwd: root, detached: false })
  }
})
