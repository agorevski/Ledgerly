import { ProviderError, type ProviderErrorCode } from '@/integrations/core'

/** Talks to the optional local service. The only addresses it will ever use are on this computer. */

export const DEFAULT_URL = 'http://127.0.0.1:47321'
const KEY = 'ledgerly.plaid-service'

export interface KeyValue { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export interface ClientOptions { storage?: KeyValue; fetch?: typeof fetch }

interface Saved { url: string; token?: string }

const codes: ProviderErrorCode[] = [
  'not-configured', 'service-unavailable', 'needs-login', 'rate-limited', 'not-ready', 'unsupported', 'network', 'cancelled', 'unknown',
]

export const loopback = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (url?.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password)
    throw new ProviderError('not-configured', 'The local service address must start with http://127.0.0.1 or http://localhost.')
  return url.origin
}

export const createClient = ({ storage = globalThis.localStorage, fetch: send = (...a) => fetch(...a) }: ClientOptions = {}) => {
  const read = (): Saved => {
    try {
      const saved = JSON.parse(storage.getItem(KEY) ?? '') as Saved
      return { url: loopback(saved.url), token: typeof saved.token === 'string' ? saved.token : undefined }
    } catch {
      return { url: DEFAULT_URL }
    }
  }
  const write = (saved: Saved) => storage.setItem(KEY, JSON.stringify(saved))

  const request = async <T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> => {
    const { url, token } = read()
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    const failed = () => options.signal?.aborted
      ? new ProviderError('cancelled', 'Cancelled.')
      : timeout.aborted
        ? new ProviderError('network', 'The local service took too long to answer.')
        : new ProviderError('service-unavailable', 'The local service is not running on this computer.')
    let response: Response
    let data: unknown
    try {
      response = await send(url + path, {
        method, signal, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...(method === 'POST' && { 'content-type': 'application/json' }) },
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      })
      data = await response.json()
    } catch {
      throw failed()
    }
    if (response.ok) return data as T
    const error = (data as { error?: { code?: string; message?: unknown; retryAfterMs?: unknown } } | null)?.error
    const message = typeof error?.message === 'string' ? error.message.slice(0, 500) : 'The local service refused the request.'
    const code = error?.code === 'unauthorized' ? 'not-configured' : codes.find((c) => c === error?.code) ?? 'unknown'
    throw new ProviderError(code, message, typeof error?.retryAfterMs === 'number' && error.retryAfterMs >= 0 ? error.retryAfterMs : undefined)
  }

  return {
    request,
    paired: () => !!read().token,
    url: () => read().url,
    /** Changing the address forgets the pairing, so a token is only ever sent to the service that issued it. */
    setUrl: (value: string) => {
      const url = loopback(value)
      if (url !== read().url) write({ url })
    },
    pair: async (code: string) => {
      const { token } = await request<{ token: string }>('POST', '/v1/pair', { code })
      write({ url: read().url, token })
    },
    unpair: async () => {
      try {
        if (read().token) await request('DELETE', '/v1/pair')
      } finally {
        write({ url: read().url })
      }
    },
  }
}
export type ServiceClient = ReturnType<typeof createClient>
