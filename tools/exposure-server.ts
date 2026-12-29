import { randomInt } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { fromDate } from '../src/core/dates.ts'
import { SYMBOL } from '../src/data/exposure-format.ts'
import { readTables, TABLES, type Entry, type FundTableName } from '../src/data/fund-table.ts'
import { CLIS, type Cli } from '../src/data/fund-tools.ts'

/**
 * Lets the app read data/exposure/stocks.csv and funds.csv as they are now, and write a request file for a coding CLI that collects missing ones,
 * with the command that starts it. Only the app's own page on this computer may call it. Nothing the page sends ever becomes part of the command:
 * fund symbols and names travel in the request file, whose name the server makes up. The user runs the command.
 */
const promptFor = (requestFile: string) => `Read .github/skills/fund-data/SKILL.md and follow it for the funds listed in data/${requestFile}.`

const API = '/api/exposure'
const MAX_BODY = 256 * 1024
const MAX_FILE = 16 * 1024 * 1024
const MAX_FUNDS = 200
const REQUEST_FILE = /^exposure-request(-[\d-]+)?\.json$/
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_NAME = 160

export interface Options {
  /** The repository. */
  root: string
  platform: NodeJS.Platform
  now: () => Date
}

/** False when a folder is missing. Throws when it, or a folder above it, is a link that leads elsewhere. */
const isOwnDir = (root: string, ...path: string[]) => {
  const dir = join(root, ...path)
  if (!lstatSync(dir, { throwIfNoEntry: false })) return false
  if (realpathSync(dir) !== join(realpathSync(root), ...path) || !statSync(dir).isDirectory()) throw new Error(`${path.join('/')} is not a normal folder`)
  return true
}

const readSmallFile = (path: string) => {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error('not a file')
    if (stat.size > MAX_FILE) return undefined
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

/** Every row of both tables, or what keeps a table from being read. */
const readEntries = (root: string, today: string): Entry[] => {
  const problems: Entry[] = []
  const texts: Partial<Record<FundTableName, string>> = {}
  try { if (!isOwnDir(root, 'data', 'exposure')) return [] } catch { return [{ file: 'data/exposure', problems: ['is not a folder that can be read'] }] }
  for (const table of TABLES) {
    const file = join(root, 'data', 'exposure', table)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) { problems.push({ file: table, problems: [stat ? 'is not a normal file' : 'does not exist'] }); continue }
    try {
      const text = readSmallFile(file)
      if (text === undefined) problems.push({ file: table, problems: ['is too large'] })
      else texts[table] = text
    } catch { problems.push({ file: table, problems: ['cannot be read'] }) }
  }
  return [...problems, ...readTables(texts, today)]
}

/** Both tables as they are now, with the local rows. */
export const readFunds = (root: string, today: string) => {
  const entries = readEntries(root, today)
  return { files: entries.flatMap((e) => (e.fund ? [e.fund] : [])), problems: entries.filter((e) => !e.fund) }
}

/** Changes whenever a table does, so that the app can ask often without reading them. */
const versionOf = (root: string) => TABLES.map((table) => {
  const stat = lstatSync(join(root, 'data', 'exposure', table), { throwIfNoEntry: false })
  return stat ? `${stat.ino}-${stat.size}-${stat.mtimeMs}` : 'none'
}).join(' ')

/** A day of slack, because a row may come from a time zone that is ahead. */
const buildDay = (now: Date) => fromDate(new Date(now.getTime() + DAY_MS))

const FUND_DATA = 'virtual:fund-data'
/** The rows that go into the app. Local ones are left out here, so they never get near the bundle. */
export const builtInFunds = (root: string, now: Date) => readEntries(root, buildDay(now)).flatMap((e) => (e.fund && !e.local ? [e.fund] : []))

/** Stops a build that would leave damaged data out of the app, or put an unlisted fund in. Local rows are never built in, so they do not matter. */
export const assertShareable = (root: string, now: Date) => {
  const wrong = readFunds(root, buildDay(now)).problems.filter((p) => !p.local)
  if (wrong.length) throw new Error(`These parts of data/exposure cannot be built into the app:\n${wrong.map((p) => `  ${p.file}: ${p.problems.join('; ')}`).join('\n')}`)
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/

/** Refuses other computers, other sites (also those that rebind their name to this computer) and other local ports. */
const checkCaller = (req: IncomingMessage) => {
  const { host, origin } = req.headers
  const port = req.socket.localPort
  if (!LOOPBACK.test(req.socket.remoteAddress ?? '')) throw new HttpError(403, 'This is only available on the computer that runs Ledgerly.')
  const allowed = ['localhost', '127.0.0.1'].flatMap((h) => (port === 80 ? [h, `${h}:80`] : [`${h}:${port}`]))
  if (!host || !allowed.includes(host)) throw new HttpError(403, 'This address is not allowed.')
  if (origin === undefined ? req.method === 'POST' : origin !== `http://${host}`) throw new HttpError(403, 'Only Ledgerly itself may use this.')
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'Only Ledgerly itself may use this.')
}

const readBody = (req: IncomingMessage) => new Promise<unknown>((done, fail) => {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'The request must be JSON.')
  const chunks: Buffer[] = []
  let size = 0
  req.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size <= MAX_BODY) { chunks.push(chunk); return }
    req.removeAllListeners('data').pause()
    fail(new HttpError(413, 'The request is too large.'))
  })
  req.once('error', () => fail(new HttpError(400, 'The request was cut off.')))
  req.once('close', () => fail(new HttpError(400, 'The request was cut off.')))
  req.once('end', () => {
    try { done(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))) }
    catch { fail(new HttpError(400, 'The request is not valid JSON.')) }
  })
})

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Invisible and control characters become spaces, so a name stays one plain line for whoever reads the file. */
const cleanName = (name: string) => [...name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, MAX_NAME).join('').trim()

const parseRequest = (body: unknown) => {
  const cli = isObject(body) ? CLIS.find((c) => c.id === body.cli) : undefined
  if (!isObject(body) || !cli) throw new HttpError(400, 'Choose one of the listed tools.')
  if (!Array.isArray(body.symbols) || body.symbols.length < 1 || body.symbols.length > MAX_FUNDS) throw new HttpError(400, `Choose 1 to ${MAX_FUNDS} funds.`)
  const funds = new Map<string, { symbol: string; name: string }>()
  for (const row of body.symbols as unknown[]) {
    if (!isObject(row) || typeof row.symbol !== 'string' || typeof row.name !== 'string') throw new HttpError(400, 'Every fund needs a symbol and a name.')
    const symbol = row.symbol.toUpperCase()
    if (!SYMBOL.test(symbol)) throw new HttpError(400, 'A fund has a symbol that cannot be used.')
    if (!funds.has(symbol)) funds.set(symbol, { symbol, name: cleanName(row.name) || symbol })
  }
  return { cli, funds: [...funds.values()] }
}

/** One file for each request, so that a second one does not replace what the first tool has yet to read. */
const writeRequest = (root: string, now: Date, funds: { symbol: string; name: string }[]) => {
  const dir = join(root, 'data')
  if (!isOwnDir(root, 'data')) mkdirSync(dir)
  for (const old of readdirSync(dir).filter((n) => REQUEST_FILE.test(n))) {
    const file = join(dir, old)
    try { if (now.getTime() - lstatSync(file).mtimeMs > DAY_MS) rmSync(file) } catch { /* tidying up can wait */ }
  }
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('')
  const name = `exposure-request-${fromDate(now)}-${time}-${String(randomInt(1e6)).padStart(6, '0')}.json`
  // wx never writes to something that exists, such as a link.
  writeFileSync(join(dir, name), `${JSON.stringify({ requestedOn: fromDate(now), funds }, null, 2)}\n`, { flag: 'wx' })
  return name
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

/** For the user to copy. On Windows it is two lines, because PowerShell and cmd join commands differently. */
export const copyableCommand = (platform: NodeJS.Platform, root: string, cli: Cli, prompt: string) =>
  platform === 'win32' ? `pushd "${root}"\n${[cli.id, ...cli.args, `"${prompt}"`].join(' ')}`
    : `cd ${quote(root)} && ${[cli.id, ...cli.args, quote(prompt)].join(' ')}`

export const createExposureHandler = ({ root, platform, now }: Options) => {
  const request = (body: unknown) => {
    const { cli, funds } = parseRequest(body)
    return { command: copyableCommand(platform, root, cli, promptFor(writeRequest(root, now(), funds))) }
  }

  const routes: Record<string, { method: 'GET' | 'POST'; run: (req: IncomingMessage) => unknown }> = {
    [API]: { method: 'GET', run: () => readFunds(root, fromDate(now())) },
    [`${API}/version`]: { method: 'GET', run: () => ({ version: versionOf(root) }) },
    [`${API}/request`]: { method: 'POST', run: async (req) => request(await readBody(req)) },
  }

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? '').split('?')[0]
    if (path !== API && !path.startsWith(`${API}/`)) { next(); return }
    let status = 200
    let body: unknown
    try {
      checkCaller(req)
      const route = Object.hasOwn(routes, path) ? routes[path] : undefined
      if (!route) throw new HttpError(404, 'There is nothing at this address.')
      if (req.method !== route.method) { res.setHeader('Allow', route.method); throw new HttpError(405, 'This method is not supported.') }
      body = await route.run(req)
    } catch (e) {
      status = e instanceof HttpError ? e.status : 500
      body = { error: e instanceof HttpError ? e.message : 'Ledgerly could not read or write its fund data.' }
    }
    if (res.destroyed) return
    res.statusCode = status
    for (const name of res.getHeaderNames()) if (name.startsWith('access-control-')) res.removeHeader(name)
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (status === 413) { res.setHeader('Connection', 'close'); res.once('finish', () => req.destroy()) }
    res.end(JSON.stringify(body))
  }
}

export const exposureServer = (): Plugin => {
  const root = fileURLToPath(new URL('..', import.meta.url)).replace(/(?<=[^\\/:])[\\/]$/, '')
  let building = false
  const handler = createExposureHandler({ root, platform: process.platform, now: () => new Date() })
  return {
    name: 'ledgerly-exposure-server',
    // By default Vite lets pages on every other local port read what it serves, which in development includes data/.
    // The app asks for changes to the tables itself. If Vite watched them, it would reload the app under open dialogs.
    config: () => ({ server: { cors: false, watch: { ignored: ['**/data/exposure/**', '**/data/exposure-request*.json'] } }, preview: { cors: false } }),
    configResolved(config) { building = config.command === 'build' },
    resolveId: (id) => (id === FUND_DATA ? `\0${FUND_DATA}` : undefined),
    load: (id) => (id === `\0${FUND_DATA}` ? `export default ${JSON.stringify(builtInFunds(root, new Date()))}` : undefined),
    // Vite also calls this for the development server and for tests.
    buildStart() { if (building) assertShareable(root, new Date()) },
    configureServer(server) { server.middlewares.use(handler) },
    configurePreviewServer(server) {
      // Vite checks this itself only when no plugin extends the preview.
      const { root: base, build } = server.config
      if (!existsSync(resolve(base, build.outDir))) throw new Error(`The directory "${build.outDir}" does not exist. Did you build your project?`)
      server.middlewares.use(handler)
    },
  }
}
