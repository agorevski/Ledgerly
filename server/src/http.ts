import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ServiceError } from './errors.ts'
import { createLog, type Write } from './log.ts'
import { linkPage, messagePage, returnPage, setupPage } from './pages.ts'
import { createService, type ServiceOptions } from './service.ts'
import { flag, list, oneOf, optional, parse, text } from './validate.ts'

const MAX_BODY = 16 * 1024
const ID = /^[\w-]+$/

export interface ServerOptions extends Omit<ServiceOptions, 'log' | 'port'> {
  /** Exact origins the app may be served from. */
  origins: string[]
  write: Write
}

const readBytes = async (request: IncomingMessage): Promise<Buffer> => {
  const tooLarge = () => new ServiceError('bad-request', 'The request is too large.', { status: 413 })
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) throw tooLarge()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
const parseJson = (request: IncomingMessage, data: Buffer): unknown => {
  if ((request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new ServiceError('bad-request', 'Send JSON.', { status: 415 })
  try {
    return JSON.parse(data.toString('utf8'))
  } catch {
    throw new ServiceError('bad-request', 'The request is not valid JSON.')
  }
}
const readBody = async (request: IncomingMessage) => parseJson(request, await readBytes(request))

const parameter = (url: URL, name: string, max: number) => {
  const value = url.searchParams.get(name) ?? ''
  return value.length <= max && ID.test(value) ? value : undefined
}

const key = text(128, /^[\w-]{8,}$/)
/** 32 bytes in base64url. */
const bytes32 = text(43, /^[\w-]{43}$/)
const AUTHORIZATION = /^Ledgerly ([\w-]{12})\.([\w-]{43})\.(\d{1,15})\.([\w-]{43})$/

export const createLocalServer = ({ origins, write, ...options }: ServerOptions) => {
  const log = createLog(write)
  let port = 0
  const service = createService({ ...options, log, port: () => port })
  const allowed = new Set(origins)
  /** Set once a request is known to come from a paired app, which then expects a signed answer, errors included. */
  const signers = new WeakMap<ServerResponse, (status: number, data: Buffer) => string>()

  const headers = (response: ServerResponse) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  }
  const json = (response: ServerResponse, status: number, body: unknown) => {
    const data = Buffer.from(JSON.stringify(body))
    const sign = signers.get(response)
    if (sign) response.setHeader('X-Ledgerly-Proof', sign(status, data))
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length }).end(data)
  }
  const html = (response: ServerResponse, nonce: string, body: string, plaid?: string, status = 200) => {
    const base = `base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'`
    // Link may only be loaded from Plaid's own address. These are the directives Plaid documents.
    response.setHeader('Content-Security-Policy', plaid
      ? `default-src https://cdn.plaid.com/; script-src 'nonce-${nonce}' https://cdn.plaid.com/link/v2/stable/link-initialize.js; style-src 'nonce-${nonce}'; style-src-elem 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; frame-src https://cdn.plaid.com/; ${base} https://${plaid}.plaid.com/`
      : `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ${base}`)
    response.setHeader('Cross-Origin-Opener-Policy', plaid ? 'same-origin-allow-popups' : 'same-origin')
    response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(body)
  }

  /** Requests from the app: allow-listed origin, then a signature over a fresh challenge. No cookies are used anywhere. */
  const api = async (request: IncomingMessage, response: ServerResponse, url: URL, origin: string, signal: AbortSignal) => {
    const route = `${request.method} ${url.pathname}`
    if (route === 'POST /v1/pair') {
      const { key: appKey, proof } = parse(await readBody(request), { key: text(87, /^[\w-]{87}$/), proof: bytes32 })
      return json(response, 200, await service.pair(appKey, proof, origin))
    }
    const unpaired = () => new ServiceError('unauthorized', 'Pair Ledgerly with the local service first.')
    if (route === 'POST /v1/challenge') {
      const { id, nonce } = parse(await readBody(request), { id: text(12, ID), nonce: bytes32 })
      const pairing = await service.findPairing(id, origin)
      if (!pairing) throw unpaired()
      return json(response, 200, service.authenticator.challenge(pairing, nonce))
    }
    const [, id = '', nonce = '', time = '', signature = ''] = AUTHORIZATION.exec(request.headers.authorization ?? '') ?? []
    const pairing = id ? await service.findPairing(id, origin) : undefined
    if (!pairing) throw unpaired()
    const data = await readBytes(request)
    const sign = service.authenticator.verify(pairing, { id, nonce, time, signature }, request.method ?? '', request.url ?? '', data)
    if (!sign) throw unpaired()
    signers.set(response, sign)
    const body = () => parseJson(request, data)

    switch (route) {
      case 'DELETE /v1/pair':
        await service.unpair(pairing.id)
        return json(response, 200, {})
      case 'GET /v1/status':
        return json(response, 200, await service.status())
      case 'POST /v1/validate':
        parse(body(), {})
        await service.validate()
        return json(response, 200, {})
      case 'POST /v1/setup-session':
        parse(body(), {})
        return json(response, 200, { ticket: service.issueTicket({ purpose: 'setup', expires: 0 }) })
      case 'POST /v1/link-sessions': {
        const { reconnect } = parse(body(), { reconnect: optional(text(40, ID)) })
        return json(response, 200, await service.startLink(origin, reconnect))
      }
      case 'GET /v1/connections':
        return json(response, 200, { connections: await service.connections() })
    }
    const link = /^\/v1\/link-sessions\/([\w-]{43})$/.exec(url.pathname)
    if (link && request.method === 'GET') {
      const { state, connection, error } = service.linkSession(link[1], origin)
      return json(response, 200, { state, connection, error })
    }
    if (link && request.method === 'DELETE') {
      service.cancelLink(service.linkSession(link[1], origin))
      return json(response, 200, {})
    }
    const target = /^\/v1\/connections\/([\w-]{1,40})(?:\/(sync|refresh|accounts))?$/.exec(url.pathname)
    if (target) {
      const [, id, action] = target
      if (request.method === 'DELETE' && !action) {
        await service.disconnect(id)
        return json(response, 200, {})
      }
      if (request.method === 'GET' && action === 'accounts') return json(response, 200, await service.accounts(id, signal))
      if (request.method === 'POST' && action === 'sync') {
        const { checkpoint } = parse(body(), { checkpoint: optional(text(2048)) })
        return json(response, 200, await service.sync(id, checkpoint, signal))
      }
      if (request.method === 'POST' && action === 'refresh') {
        parse(body(), {})
        await service.refresh(id, signal)
        return json(response, 200, {})
      }
    }
    throw new ServiceError('bad-request', 'There is nothing at this address.', { status: 404 })
  }

  /** Requests from this service's own pages: same origin, plus the secret given to that one page. */
  const pageApi = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (request.method === 'POST' && url.pathname === '/page/prove') {
      const { id, nonce } = parse(await readBody(request), { id: bytes32, nonce: bytes32 })
      return json(response, 200, { proof: service.provePage(id, nonce) })
    }
    const token = request.headers['x-ledgerly-page']
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new ServiceError('unauthorized', 'This page has expired. Open it again from Ledgerly.')
    if (request.method !== 'POST') throw new ServiceError('bad-request', 'There is nothing at this address.', { status: 404 })
    const environment = oneOf('sandbox', 'production')
    const linkOf = () => service.pageSession(token, 'link').link
    switch (url.pathname) {
      case '/page/setup/save': {
        service.pageSession(token, 'setup')
        await service.setup(parse(await readBody(request), {
          clientId: key, secret: key, environment, countries: list(oneOf('US', 'CA'), 2), redirectUri: optional(text(300)),
        }))
        return json(response, 200, {})
      }
      case '/page/setup/forget':
        service.pageSession(token, 'setup')
        await service.forgetKeys(parse(await readBody(request), { environment }).environment)
        return json(response, 200, {})
      case '/page/link/start': {
        const { kind, acknowledged } = parse(await readBody(request), { kind: oneOf('banking', 'investments', 'both'), acknowledged: flag })
        return json(response, 200, { linkToken: await service.linkToken(linkOf(), kind, acknowledged) })
      }
      case '/page/link/resume':
        return json(response, 200, service.resumeLink(linkOf(), parse(await readBody(request), { oauthState: text(200, ID) }).oauthState))
      case '/page/link/complete':
        return json(response, 200, await service.completeLink(linkOf(), parse(await readBody(request), {
          publicToken: optional(text(300, ID)), institutionId: optional(text(60, ID)), allowSame: optional(flag),
        })))
      case '/page/link/exit':
        service.failLink(linkOf(), parse(await readBody(request), { reason: optional(text(80, /^[A-Z_]+$/)) }).reason)
        return json(response, 200, {})
    }
    throw new ServiceError('bad-request', 'There is nothing at this address.', { status: 404 })
  }

  const showPage = async (response: ServerResponse, url: URL) => {
    const nonce = randomBytes(18).toString('base64')
    const expired = () => html(response, nonce, messagePage(nonce, 'This page has expired', 'Close it and open it again from Ledgerly.'), undefined, 410)
    if (url.pathname === '/') return html(response, nonce, messagePage(nonce, 'Ledgerly local service', 'The service is running. Open Plaid settings in Ledgerly to continue.'))
    if (url.pathname === '/setup') {
      const opened = service.openPage(parameter(url, 'ticket', 64) ?? '', 'setup')
      if (!opened) return expired()
      const problem = await service.vaultProblem()
      return html(response, nonce, setupPage(nonce, {
        token: opened.token, problem, redirectExample: `http://localhost:${port}/oauth/return`, settings: problem ? undefined : await service.publicSettings(),
      }))
    }
    if (url.pathname === '/link') {
      const opened = service.openPage(parameter(url, 'ticket', 64) ?? '', 'link')
      if (opened?.session.purpose !== 'link') return expired()
      const { link } = opened.session
      const context = await service.linkContext(link)
      return html(response, nonce, linkPage(nonce, { ...context, token: opened.token, usesRedirect: !!link.redirectUri }), context.environment)
    }
    if (url.pathname === '/oauth/return') {
      const state = parameter(url, 'oauth_state_id', 200)
      if (!state) return expired()
      return html(response, nonce, returnPage(nonce, state), (await service.publicSettings()).environment)
    }
    return html(response, nonce, messagePage(nonce, 'Not found', 'There is nothing at this address.'), undefined, 404)
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    headers(response)
    const started = Date.now()
    const { origin, host } = request.headers
    const address = `127.0.0.1:${port}`
    const abort = new AbortController()
    response.on('close', () => {
      if (!response.writableFinished) abort.abort()
    })
    let area = 'page'
    let outcome = ''
    try {
      // A DNS rebinding page reaches this port but still sends its own name in Host.
      const local = host === `localhost:${port}`
      if (host !== address && !local) throw new ServiceError('bad-request', 'Unexpected host.', { status: 421 })
      const url = new URL(request.url ?? '/', `http://${host}`)
      if (local) {
        // Plaid allows only this name for a Sandbox redirect, but another program may answer to it on [::1]. So it carries
        // nothing except Plaid's state id, and everything else happens at the numeric address.
        const state = parameter(url, 'oauth_state_id', 200)
        if (request.method !== 'GET' || url.pathname !== '/oauth/return' || !state) throw new ServiceError('bad-request', 'Unexpected host.', { status: 421 })
        response.writeHead(302, { Location: `http://${address}/oauth/return?oauth_state_id=${state}` }).end()
        return
      }
      if (url.pathname.startsWith('/v1/')) {
        area = 'api'
        response.setHeader('Vary', 'Origin')
        if (!origin || !allowed.has(origin)) throw new ServiceError('unauthorized', 'This address is not allowed to use the local service.', { status: 403 })
        response.setHeader('Access-Control-Allow-Origin', origin)
        response.setHeader('Access-Control-Expose-Headers', 'X-Ledgerly-Proof')
        if (request.method === 'OPTIONS') {
          response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE')
          response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type')
          response.setHeader('Access-Control-Max-Age', '600')
          if (request.headers['access-control-request-private-network']) response.setHeader('Access-Control-Allow-Private-Network', 'true')
          response.writeHead(204).end()
          return
        }
        await api(request, response, url, origin, abort.signal)
      } else if (url.pathname.startsWith('/page/')) {
        area = 'page-api'
        if (origin !== `http://${host}`) throw new ServiceError('unauthorized', 'Only this service’s own pages may do that.', { status: 403 })
        await pageApi(request, response, url)
      } else {
        if (request.method !== 'GET') throw new ServiceError('bad-request', 'There is nothing at this address.', { status: 404 })
        await showPage(response, url)
      }
    } catch (e) {
      const error = e instanceof ServiceError ? e : new ServiceError('unknown', 'The local service had an internal problem.')
      outcome = ` ${error.code}${e instanceof ServiceError ? '' : ` ${e instanceof Error ? e.name : 'error'}`}`
      if (!request.complete) response.setHeader('Connection', 'close')
      if (!response.headersSent) json(response, error.status, { error: { code: error.code, message: error.message, retryAfterMs: error.retryAfterMs } })
      else response.destroy()
    } finally {
      // Addresses hold one-time tickets, so only the area is recorded.
      log.line(`${request.method} ${area} ${response.statusCode}${outcome} ${Date.now() - started}ms`)
    }
  }

  const server = createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => void handle(request, response))
  server.maxConnections = 64

  return {
    service,
    /** Always the loopback address; there is no option to listen elsewhere. */
    listen: (wanted: number) => new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(wanted, '127.0.0.1', () => {
        server.off('error', reject)
        port = (server.address() as AddressInfo).port
        resolve(port)
      })
    }),
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
