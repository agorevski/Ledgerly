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

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  if ((request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new ServiceError('bad-request', 'Send JSON.', { status: 415 })
  const tooLarge = () => new ServiceError('bad-request', 'The request is too large.', { status: 413 })
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) throw tooLarge()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw tooLarge()
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ServiceError('bad-request', 'The request is not valid JSON.')
  }
}

const parameter = (url: URL, name: string, max: number) => {
  const value = url.searchParams.get(name) ?? ''
  return value.length <= max && ID.test(value) ? value : undefined
}

const key = text(128, /^[\w-]{8,}$/)

export const createLocalServer = ({ origins, write, ...options }: ServerOptions) => {
  const log = createLog(write)
  let port = 0
  const service = createService({ ...options, log, port: () => port })
  const allowed = new Set(origins)

  const headers = (response: ServerResponse) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  }
  const json = (response: ServerResponse, status: number, body: unknown) => {
    const data = Buffer.from(JSON.stringify(body))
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

  /** Requests from the app: allow-listed origin, then a pairing token. No cookies are used anywhere. */
  const api = async (request: IncomingMessage, response: ServerResponse, url: URL, origin: string, signal: AbortSignal) => {
    const route = `${request.method} ${url.pathname}`
    if (route === 'POST /v1/pair') {
      const { code } = parse(await readBody(request), { code: text(20) })
      return json(response, 200, { token: await service.pair(code, origin) })
    }
    const token = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? '')?.[1]
    if (!token || !(await service.isPaired(token, origin))) throw new ServiceError('unauthorized', 'Pair Ledgerly with the local service first.')

    switch (route) {
      case 'DELETE /v1/pair':
        await service.unpair(token)
        return json(response, 200, {})
      case 'GET /v1/status':
        return json(response, 200, await service.status())
      case 'POST /v1/validate':
        parse(await readBody(request), {})
        await service.validate()
        return json(response, 200, {})
      case 'POST /v1/setup-session':
        parse(await readBody(request), {})
        return json(response, 200, { url: `http://127.0.0.1:${port}/setup?ticket=${service.issueTicket({ purpose: 'setup', expires: 0 })}` })
      case 'POST /v1/link-sessions': {
        const { reconnect } = parse(await readBody(request), { reconnect: optional(text(40, ID)) })
        const { id, ticket, localhost } = await service.startLink(origin, reconnect)
        return json(response, 200, { id, url: `http://${localhost ? 'localhost' : '127.0.0.1'}:${port}/link?ticket=${ticket}` })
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
        const { checkpoint } = parse(await readBody(request), { checkpoint: optional(text(2048)) })
        return json(response, 200, await service.sync(id, checkpoint, signal))
      }
      if (request.method === 'POST' && action === 'refresh') {
        parse(await readBody(request), {})
        await service.refresh(id, signal)
        return json(response, 200, {})
      }
    }
    throw new ServiceError('bad-request', 'There is nothing at this address.', { status: 404 })
  }

  /** Requests from this service's own pages: same origin, plus the secret given to that one page. */
  const pageApi = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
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
    const own = [`127.0.0.1:${port}`, `localhost:${port}`]
    const abort = new AbortController()
    response.on('close', () => {
      if (!response.writableFinished) abort.abort()
    })
    let area = 'page'
    let outcome = ''
    try {
      // A DNS rebinding page reaches this port but still sends its own name in Host.
      if (!host || !own.includes(host)) throw new ServiceError('bad-request', 'Unexpected host.', { status: 421 })
      const url = new URL(request.url ?? '/', `http://${host}`)
      if (url.pathname.startsWith('/v1/')) {
        area = 'api'
        response.setHeader('Vary', 'Origin')
        if (!origin || !allowed.has(origin)) throw new ServiceError('unauthorized', 'This address is not allowed to use the local service.', { status: 403 })
        response.setHeader('Access-Control-Allow-Origin', origin)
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
