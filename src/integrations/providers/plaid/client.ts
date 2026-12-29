import { ProviderError, type ProviderErrorCode } from '@/integrations/core'
import type { ErrorCode } from '../../../../server/src/contract.ts'
import { createKeyStore, type KeyStore, type ServiceKey } from './keys'

/**
 * Talks to the optional local service, always at 127.0.0.1. Any program can hold that port while the service is stopped, so
 * the service must prove who it is before each request, and nothing it says counts until its signature has been checked.
 * The messages are described in server/src/auth.ts.
 */

export const DEFAULT_URL = 'http://127.0.0.1:47321'
const KEY = 'ledgerly.plaid-service'
const KB = 1024
const ID = /^[\w-]{12}$/
const BYTES_32 = /^[\w-]{43}$/

export interface KeyValue { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export interface ClientOptions {
  storage?: KeyValue
  keys?: KeyStore
  fetch?: typeof fetch
  /** Where the app is served from, as the browser states it to the service. */
  origin?: string
}

/** Nothing here is secret. `outdated` marks a pairing from before the service had to prove its identity. */
interface Saved { url: string; paired?: boolean; outdated?: boolean }

/** This browser has no pairing that the service accepts. */
export class NotPairedError extends ProviderError {
  constructor(message = 'The local service does not know this browser. Pair it again.') { super('not-configured', message) }
}
/** Something answered, but not provably the service. */
export class UnverifiedError extends ProviderError {
  constructor() { super('unknown', 'Another program may be using the address of the local service: what answered could not prove its identity. Nothing it sent was used. Stop that program, then start the service again.') }
}

/** Every code the service sends, except the two about access to it, is also one of the app's. The compiler checks both directions. */
const codes: Record<Exclude<ErrorCode, 'unauthorized' | 'bad-request'>, ProviderErrorCode> = {
  'not-configured': 'not-configured', 'needs-login': 'needs-login', 'rate-limited': 'rate-limited', 'not-ready': 'not-ready', unsupported: 'unsupported',
  network: 'network', cancelled: 'cancelled', unknown: 'unknown',
}

/** `localhost` is refused because it can also mean [::1], where the service does not listen and another program may. */
export const loopback = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : undefined
  const port = Number(url?.port)
  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || port < 1024 || url.href !== `${url.origin}/`)
    throw new ProviderError('not-configured', 'The local service address must be http://127.0.0.1: followed by its port, for example http://127.0.0.1:47321.')
  return url.origin
}

const PAGES = { setup: '/setup', link: '/link' } as const
/** Only the ticket comes from the service, so a reply can never choose where a window goes. */
export const pageUrl = (service: string, page: keyof typeof PAGES, ticket: unknown) => {
  if (typeof ticket !== 'string' || !BYTES_32.test(ticket)) throw new UnverifiedError()
  return `${loopback(service)}${PAGES[page]}?ticket=${ticket}`
}

const bytes = (s: string) => new TextEncoder().encode(s)
const toBase64 = (data: ArrayBuffer | Uint8Array<ArrayBuffer>) =>
  btoa(Array.from(new Uint8Array(data), (b) => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const fromBase64 = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const HMAC = { name: 'HMAC', hash: 'SHA-256' }
const P256 = { name: 'ECDH', namedCurve: 'P-256' }
/** A JSON list of strings, so that no two different lists give the same bytes. */
const signRaw = (key: CryptoKey, parts: string[]) => crypto.subtle.sign('HMAC', key, bytes(JSON.stringify(parts)))
const sign = async (key: CryptoKey, ...parts: string[]) => toBase64(await signRaw(key, parts))
const check = async (key: CryptoKey, signature: unknown, ...parts: string[]) =>
  typeof signature === 'string' && BYTES_32.test(signature) && crypto.subtle.verify('HMAC', key, fromBase64(signature), bytes(JSON.stringify(parts)))
const hash = async (data: Uint8Array<ArrayBuffer>) => toBase64(await crypto.subtle.digest('SHA-256', data))

/** The code as the service made it, whatever the typing. The letters left out are read as the digits they look like. */
const readCode = (input: string) => input.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1')

const readAll = async (response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> => {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  for (;;) {
    const part = await reader?.read()
    if (!part || part.done) break
    size += part.value.length
    if (size > max) {
      void reader?.cancel().catch(() => undefined)
      throw new UnverifiedError()
    }
    chunks.push(part.value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  return all
}
const parse = (data: Uint8Array): Record<string, unknown> => {
  try {
    return (JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown> | null) ?? {}
  } catch {
    return {}
  }
}
const errorOf = (data: Record<string, unknown>) => (data.error ?? {}) as { code?: unknown; message?: unknown; retryAfterMs?: unknown }

type Method = 'GET' | 'POST' | 'DELETE'
export interface RequestOptions { signal?: AbortSignal; timeoutMs?: number }

export const createClient = ({
  storage = globalThis.localStorage, keys = createKeyStore(), fetch: send = (...a) => fetch(...a), origin = globalThis.location?.origin ?? '',
}: ClientOptions = {}) => {
  /** A service cannot share the app's own address, where a window would run with the app's rights. */
  const serviceAddress = (value: string) => {
    const url = loopback(value)
    if (url === origin) throw new ProviderError('not-configured', 'That is the address of Ledgerly itself. Enter the address shown in the service’s window.')
    return url
  }
  const write = (saved: Saved) => storage.setItem(KEY, JSON.stringify(saved))
  const read = (): Saved => {
    let saved: Partial<Saved> & { token?: unknown }
    try {
      saved = (JSON.parse(storage.getItem(KEY) ?? '{}') as typeof saved | null) ?? {}
    } catch {
      return { url: DEFAULT_URL }
    }
    if (saved.token !== undefined) {
      // The old token was sent to whatever answered. It is deleted, and only the port is kept.
      const old = URL.canParse(String(saved.url)) ? new URL(String(saved.url)) : undefined
      saved = { url: old?.hostname === 'localhost' ? `http://127.0.0.1:${old.port}` : saved.url, outdated: true }
      try { saved.url = serviceAddress(String(saved.url)) } catch { saved.url = DEFAULT_URL }
      write(saved as Saved)
    }
    try {
      return { url: serviceAddress(String(saved.url)), ...(saved.paired === true && { paired: true }), ...(saved.outdated === true && { outdated: true }) }
    } catch {
      return { url: DEFAULT_URL }
    }
  }
  read()

  /** One exchange over HTTP. The answer is not trusted yet. */
  const exchange = async (url: string, method: Method, path: string, body: Uint8Array<ArrayBuffer> | undefined, authorization: string | undefined, max: number, { signal, timeoutMs = 30_000 }: RequestOptions) => {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      const response = await send(url + path, {
        method, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { ...(authorization && { authorization }), ...(body && { 'content-type': 'application/json' }) },
      })
      return { status: response.status, proof: response.headers.get('x-ledgerly-proof'), data: await readAll(response, max) }
    } catch (e) {
      if (e instanceof UnverifiedError) throw e
      throw signal?.aborted
        ? new ProviderError('cancelled', 'Cancelled.')
        : timeout.aborted
          ? new ProviderError('network', 'The local service took too long to answer.')
          : new ProviderError('service-unavailable', 'The local service is not running on this computer. Start it, then try again.')
    }
  }

  const currentKey = async (): Promise<ServiceKey> => {
    const saved = read()
    const key = saved.paired ? await keys.get().catch(() => undefined) : undefined
    if (!key || key.url !== saved.url) throw new NotPairedError(saved.paired ? 'The key for the local service is missing in this browser. Pair it again.' : undefined)
    return key
  }

  const request = async <T>(method: Method, path: string, content?: unknown, options: RequestOptions = {}): Promise<T> => {
    const { id, url, key } = await currentKey()
    const place = [new URL(url).host, origin, id]
    const mine = toBase64(crypto.getRandomValues(new Uint8Array(32)))
    const hello = await exchange(url, 'POST', '/v1/challenge', bytes(JSON.stringify({ id, nonce: mine })), undefined, 4 * KB, { signal: options.signal, timeoutMs: 8000 })
    const { nonce, time, proof, ...rest } = parse(hello.data)
    if (hello.status === 401 && errorOf(rest).code === 'unauthorized') throw new NotPairedError()
    if (hello.status !== 200 || typeof nonce !== 'string' || typeof time !== 'string' || !(await check(key, proof, 'ledgerly-service', ...place, mine, nonce, time))) throw new UnverifiedError()

    const body = method === 'POST' ? bytes(JSON.stringify(content ?? {})) : undefined
    const signature = await sign(key, 'ledgerly-request', ...place, nonce, time, method, path, await hash(body ?? new Uint8Array()))
    const reply = await exchange(url, method, path, body, `Ledgerly ${id}.${nonce}.${time}.${signature}`, 128 * KB * KB, options)
    if (!(await check(key, reply.proof, 'ledgerly-response', nonce, signature, String(reply.status), await hash(reply.data)))) throw new UnverifiedError()

    const data = parse(reply.data)
    if (reply.status >= 200 && reply.status < 300) return data as T
    const { code, message, retryAfterMs } = errorOf(data)
    throw new ProviderError(
      typeof code === 'string' && Object.hasOwn(codes, code) ? codes[code as keyof typeof codes] : 'unknown', typeof message === 'string' ? message.slice(0, 500) : 'The local service refused the request.',
      typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? retryAfterMs : undefined)
  }

  const pair = async (input: string) => {
    // Browsers offer no cryptography to pages opened over plain HTTP from another computer.
    if (!globalThis.crypto?.subtle) throw new ProviderError('unsupported', 'Pairing needs Ledgerly to be opened over HTTPS, or from this computer.')
    const { url } = read()
    const text = readCode(input)
    if (!/^[0-9A-Z]{24}$/.test(text)) throw new ProviderError('not-configured', 'The code has 24 letters and digits. Copy all of it from the service’s window.')
    const code = await crypto.subtle.importKey('raw', bytes(text), HMAC, false, ['sign', 'verify'])
    const own = await crypto.subtle.generateKey(P256, false, ['deriveBits'])
    const appKey = toBase64(await crypto.subtle.exportKey('raw', own.publicKey))
    const place = [new URL(url).host, origin, appKey]
    const reply = await exchange(url, 'POST', '/v1/pair', bytes(JSON.stringify({ key: appKey, proof: await sign(code, 'ledgerly-pair-app', ...place) })), undefined, 4 * KB, { timeoutMs: 15_000 })
    const { id, key: serviceKey, proof, ...rest } = parse(reply.data)
    if (reply.status !== 200) {
      // Not proven to come from the service, so its own words are never shown.
      const reason = errorOf(rest).code
      if (reason === 'unauthorized') throw new ProviderError('not-configured', 'That code is not right, or it has expired. Check the service’s window for the current one.')
      if (reason === 'rate-limited') throw new ProviderError('rate-limited', 'Too many wrong codes. Wait a minute, then use the new code in the service’s window.')
      if (reason === 'bad-request') throw new ProviderError('unsupported', 'The local service is from another version of Ledgerly. Stop it, update it, and start it again.')
      throw new UnverifiedError()
    }
    if (typeof id !== 'string' || !ID.test(id) || typeof serviceKey !== 'string' || !/^[\w-]{87}$/.test(serviceKey)
      || !(await check(code, proof, 'ledgerly-pair-service', ...place, serviceKey, id))) throw new UnverifiedError()

    const theirs = await crypto.subtle.importKey('raw', fromBase64(serviceKey), P256, false, [])
    const shared = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, own.privateKey, 256), 'HKDF', false, ['deriveKey'])
    const salt = await signRaw(code, ['ledgerly-pair-salt', ...place, serviceKey, id])
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: bytes('ledgerly-request-key') }, shared, { ...HMAC, length: 256 }, false, ['sign', 'verify'])
    await keys.set({ id, url, key }).catch(() => { throw new ProviderError('unsupported', 'The browser refused to store the pairing. Private windows and strict settings can cause this.') })
    write({ url, paired: true })
  }

  return {
    request, pair,
    paired: () => !!read().paired,
    outdated: () => !!read().outdated,
    url: () => read().url,
    pageUrl: (page: keyof typeof PAGES, ticket: unknown) => pageUrl(read().url, page, ticket),
    /** Changing the address forgets the pairing, which was made for one address only. */
    setUrl: (value: string) => {
      const url = serviceAddress(value)
      if (url !== read().url) write({ url })
    },
    unpair: async () => {
      try {
        if (read().paired) await request('DELETE', '/v1/pair')
      } finally {
        write({ url: read().url })
        await keys.clear().catch(() => undefined)
      }
    },
  }
}
export type ServiceClient = ReturnType<typeof createClient>
