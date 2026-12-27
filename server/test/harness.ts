import { request as httpRequest } from 'node:http'
import type { Connection } from '@/core/types'
import { PlaidProvider } from '@/integrations/providers/plaid/provider'
import type { KeyValue } from '@/integrations/providers/plaid/client'
import { ServiceError } from '../src/errors.ts'
import { createLocalServer } from '../src/http.ts'
import type { Vault } from '../src/vault.ts'
import { CLIENT_ID, SECRET, startMockPlaid } from './mock-plaid.ts'

export const APP = 'http://localhost:5173'

export const memoryVault = () => {
  const data = new Map<string, string>()
  const control = { problem: undefined as string | undefined, failSet: undefined as string | undefined }
  const vault: Vault = {
    problem: async () => control.problem,
    get: async (k) => data.get(k),
    set: async (k, v) => {
      if (control.failSet && k.startsWith(control.failSet)) throw new ServiceError('not-configured', 'The operating system credential store could not be used.')
      data.set(k, v)
    },
    delete: async (k) => void data.delete(k),
  }
  return { data, control, vault }
}

export const memoryStorage = (): KeyValue => {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }
}

export interface Raw { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: any }

/** Full control over headers, including Host and Origin, which fetch does not allow. */
export const send = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<Raw>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => {
        let json: unknown
        try {
          json = JSON.parse(text)
        } catch {
          // A page.
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json })
      })
    })
    r.on('error', reject)
    r.end(body)
  })

export const start = async (clock?: { now: number }) => {
  const plaid = await startMockPlaid()
  const store = memoryVault()
  const logs: string[] = []
  const codes: string[] = []
  const server = createLocalServer({
    origins: [APP, 'http://localhost:4173'], vault: store.vault, plaidBaseUrl: plaid.url, restartDelayMs: 1, now: clock && (() => clock.now),
    write: (line) => logs.push(line), announce: (code) => codes.push(code),
  })
  const port = await server.listen(0)
  const base = `http://127.0.0.1:${port}`
  server.service.newPairingCode()

  /** Everything the service has said, for checking that nothing secret leaks. */
  const said: string[] = []
  const appFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), origin: APP } })
    said.push(await response.clone().text())
    return response
  }

  const openPage = async (url: string) => {
    const u = new URL(url)
    const page = await send(port, 'GET', u.pathname + u.search, { host: u.host })
    said.push(page.text)
    const token = /"token":"([\w-]{43})"/.exec(page.text)?.[1] ?? ''
    const call = async (path: string, body: unknown = {}) => {
      const r = await send(port, 'POST', `/page/${path}`, { host: u.host, origin: u.origin, 'content-type': 'application/json', 'x-ledgerly-page': token }, JSON.stringify(body))
      said.push(r.text)
      return r
    }
    return { page, call, token }
  }
  type Page = Awaited<ReturnType<typeof openPage>>

  const storage = memoryStorage()
  /** What the person does in the window the provider opens. */
  let act: (page: Page) => Promise<unknown> = async () => undefined
  let visit: Promise<unknown> = Promise.resolve()
  const provider = new PlaidProvider({
    storage, fetch: appFetch, pollMs: 5, now: () => new Date('2026-12-27T17:00:00Z'),
    openWindow: () => ({ go: (url) => void (visit = openPage(url).then((p) => act(p))), close: () => undefined }),
  })
  provider.setServiceUrl(base)

  const inWindow = async <T>(action: (page: Page) => Promise<unknown>, work: () => Promise<T>) => {
    act = action
    const result = await work()
    await visit
    return result
  }
  const keys = (more: object = {}) => ({ clientId: CLIENT_ID, secret: SECRET, environment: 'sandbox', countries: ['US'], ...more })
  const setup = async (more: object = {}) => {
    let reply: Raw | undefined
    await inWindow(async (p) => (reply = await p.call('setup/save', keys(more))), () => provider.openSetup())
    return reply!
  }
  const link = async (kind = 'banking', reconnect?: Connection) => {
    const made = await inWindow(async (p) => {
      await p.call('link/start', { kind, acknowledged: false })
      await p.call('link/complete', { publicToken: reconnect ? undefined : 'public-sandbox-mock-token', institutionId: plaid.state.institutionId, allowSame: true })
    }, () => provider.connect({ reconnect }))
    const connection: Connection = { id: made.id, name: made.name, providerId: 'plaid', status: 'connected', createdAt: 0, schedule: 'daily' }
    return { ...made, connection }
  }
  const pair = () => provider.pair(codes.at(-1)!)
  const ready = async (kind?: string) => {
    await pair()
    await setup()
    return (await link(kind)).connection
  }
  const bearer = () => JSON.parse(storage.getItem('ledgerly.plaid-service') ?? '{}').token as string
  const api = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    send(port, method, path, { host: `127.0.0.1:${port}`, origin: APP, authorization: `Bearer ${bearer()}`, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body))

  return {
    plaid, server, port, base, provider, storage, logs, codes, said, vault: store, openPage, inWindow, setup, link, pair, ready, api, bearer,
    close: async () => {
      await server.close()
      await plaid.close()
    },
  }
}
export type Harness = Awaited<ReturnType<typeof start>>
