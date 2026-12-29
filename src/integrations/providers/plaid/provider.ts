import type { Connection } from '@/core/types'
import {
  ProviderError, type Capability, type FetchOptions, type IntegrationProvider, type ProviderStatus, type SourceAccountInfo, type SourceBatch,
} from '@/integrations/core'
import type { Environment, LinkState as RemoteLinkState, PublicConnection } from '../../../../server/src/contract.ts'
import { createClient, NotPairedError, UnverifiedError, type ClientOptions } from './client'
import { createPlaidSetup, wording } from './setup'
import { isRetirement, mapAccounts, mapPayload, type Payload } from './map'

export interface PlaidOptions extends ClientOptions {
  /** Opens an empty window. Called before any waiting, because browsers block pop-ups opened later. */
  openWindow?: () => { go(url: string): void; close(): void } | null
  pollMs?: number
  now?: () => Date
}

export type PlaidEnvironment = Environment
export type RemoteConnection = PublicConnection
export type PlaidOverview =
  | { state: 'ready'; environment: PlaidEnvironment; connections: RemoteConnection[] }
  | { state: 'needs-keys'; message: string }
  /** No pairing that the service accepts. */
  | { state: 'not-paired'; message: string }
  /** Something answers at the service's address but is not provably the service. */
  | { state: 'unverified'; message: string }
  | { state: 'unavailable'; message: string }
interface ServiceStatus { configured: boolean; message?: string; environment?: PlaidEnvironment }
interface LinkState { state: RemoteLinkState; connection?: RemoteConnection & { accounts: unknown[] }; error?: string }

const popup = () => {
  const w = window.open('', '_blank', 'popup,width=520,height=760')
  // An empty window has the app's origin until it goes elsewhere. Nothing is ever written into it, it is only sent to an
  // address made by `pageUrl`, and it loses its way back to the app first.
  if (w) w.opener = null
  return w && { go: (url: string) => { w.location.href = url }, close: () => w.close() }
}

const all: Capability[] = [
  'connect', 'accounts', 'transactions', 'pending', 'balances', 'holdings', 'securities', 'activities', 'history', 'incremental', 'refresh', 'retirement',
]

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(new ProviderError('cancelled', 'Cancelled.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })

export class PlaidProvider implements IntegrationProvider {
  readonly id = 'plaid'
  readonly name = 'Plaid'
  readonly wording = wording
  readonly readsAllActivity = true
  readonly setup = createPlaidSetup(this)
  /** Everything Plaid can offer. A connection usually offers less; see `capabilitiesOf`. */
  readonly capabilities: ReadonlySet<Capability> = new Set(all)
  private readonly client
  private readonly openWindow
  private readonly pollMs
  private readonly now

  constructor(options: PlaidOptions = {}) {
    this.client = createClient(options)
    this.openWindow = options.openWindow ?? popup
    this.pollMs = options.pollMs ?? 1500
    this.now = options.now ?? (() => new Date())
  }

  // Set-up of the local service, for the integrations screen.
  get serviceUrl() { return this.client.url() }
  get paired() { return this.client.paired() }
  /** There was a pairing, made before the service had to prove its identity. It has ended. */
  get pairingOutdated() { return this.client.outdated() }
  setServiceUrl(url: string) { this.client.setUrl(url) }
  /** `code` is the one shown in the service's own window. */
  pair(code: string) { return this.client.pair(code) }
  unpair() { return this.client.unpair() }
  /** Opens the service's own page, the only place Plaid keys are typed. Call it directly from a click. */
  async openSetup() {
    await this.inWindow(async (go) => go(this.client.pageUrl('setup', (await this.client.request<{ ticket: unknown }>('POST', '/v1/setup-session')).ticket)))
  }

  /** Plaid's environment and every connection the service holds, including those this ledger does not use. */
  async overview(): Promise<PlaidOverview> {
    try {
      const s = await this.serviceStatus()
      if (!s.configured || !s.environment) return { state: 'needs-keys', message: s.message ?? 'Add your Plaid keys on the setup page.' }
      return { state: 'ready', environment: s.environment, connections: await this.connections() }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { state: e instanceof NotPairedError ? 'not-paired' : e instanceof UnverifiedError ? 'unverified' : 'unavailable', message }
    }
  }

  async status(): Promise<ProviderStatus> {
    if (!this.client.paired()) return { state: 'not-configured', message: 'Start the local service, then enter its pairing code.' }
    try {
      const s = await this.serviceStatus()
      return s.configured ? { state: 'ready', message: s.environment === 'sandbox' ? 'Sandbox: test data only' : undefined } : { state: 'not-configured', message: s.message }
    } catch (e) {
      const error = e as ProviderError
      return { state: error.code === 'not-configured' ? 'not-configured' : 'unavailable', message: error.message }
    }
  }

  async validateCredentials(): Promise<ProviderStatus> {
    try {
      await this.client.request('POST', '/v1/validate')
      return { state: 'ready' }
    } catch (e) {
      const error = e as ProviderError
      return { state: error.code === 'not-configured' ? 'not-configured' : 'unavailable', message: error.message }
    }
  }

  async capabilitiesOf(connection: Connection): Promise<ReadonlySet<Capability>> {
    const products = (await this.connections()).find((c) => c.id === connection.id)?.products ?? []
    const found: Capability[] = products.length ? ['connect', 'accounts', 'balances', 'history', 'incremental', 'refresh'] : []
    if (products.includes('transactions')) found.push('transactions', 'pending')
    if (products.includes('investments')) {
      found.push('holdings', 'securities', 'activities')
      const { accounts } = await this.client.request<{ accounts: unknown[] }>('GET', `/v1/connections/${encodeURIComponent(connection.id)}/accounts`)
      if (accounts.some(isRetirement)) found.push('retirement')
    }
    return new Set(found)
  }

  /** Call directly from a click. The choices, warnings and Plaid itself are shown in the service's window. */
  connect({ signal, reconnect }: { signal?: AbortSignal; reconnect?: Connection }) {
    return this.inWindow(async (go) => {
      const { id, ticket } = await this.client.request<{ id: string; ticket: unknown }>('POST', '/v1/link-sessions', reconnect ? { reconnect: reconnect.id } : {}, { signal })
      go(this.client.pageUrl('link', ticket))
      try {
        for (;;) {
          await pause(this.pollMs, signal)
          const { state, connection, error } = await this.client.request<LinkState>('GET', `/v1/link-sessions/${id}`, undefined, { signal })
          if (state === 'cancelled') throw new ProviderError('cancelled', 'The connection was cancelled.')
          if (state === 'failed') throw new ProviderError('unknown', error ?? 'The institution could not be connected.')
          if (state !== 'done' || !connection) continue
          const accounts = mapAccounts(connection.accounts, connection.name)
          const kinds = new Set(accounts.map((a) => a.institution?.kind))
          return { id: connection.id, name: connection.name, accounts, institution: { name: connection.name, kind: (kinds.size === 1 && accounts[0].institution?.kind) || 'other' as const } }
        }
      } catch (e) {
        if (signal?.aborted) await this.client.request('DELETE', `/v1/link-sessions/${id}`).catch(() => undefined)
        throw e
      }
    })
  }

  async disconnect(connection: Connection) {
    await this.client.request('DELETE', this.path(connection), undefined, { timeoutMs: 160_000 })
  }

  async discoverAccounts({ connection, signal }: FetchOptions): Promise<SourceAccountInfo[]> {
    const { accounts, connection: remote } = await this.client.request<{ accounts: unknown[]; connection: RemoteConnection }>('GET', `${this.path(connection)}/accounts`, undefined, { signal, timeoutMs: 160_000 })
    return mapAccounts(accounts, remote.name)
  }

  /** Plaid charges per request for this on paid plans, so it is never called automatically. */
  async requestRefresh({ connection, signal }: FetchOptions) {
    await this.client.request('POST', `${this.path(connection)}/refresh`, {}, { signal, timeoutMs: 310_000 })
  }

  async synchronize({ connection, signal }: FetchOptions): Promise<SourceBatch> {
    const data = await this.client.request<Payload & { connection?: RemoteConnection }>(
      'POST', `${this.path(connection)}/sync`, connection.checkpoint ? { checkpoint: connection.checkpoint } : {}, { signal, timeoutMs: 15 * 60_000 })
    return mapPayload(data, data.connection?.name, this.now())
  }

  private serviceStatus() { return this.client.request<ServiceStatus>('GET', '/v1/status', undefined, { timeoutMs: 8000 }) }
  private async connections() { return (await this.client.request<{ connections: RemoteConnection[] }>('GET', '/v1/connections')).connections }
  private path(connection: Connection) { return `/v1/connections/${encodeURIComponent(connection.id)}` }

  private async inWindow<T>(work: (go: (url: string) => void) => Promise<T>): Promise<T> {
    const w = this.openWindow()
    if (!w) throw new ProviderError('unsupported', 'The browser blocked the window. Allow pop-ups for Ledgerly and try again.')
    let gone = false
    try {
      return await work((url) => {
        gone = true
        w.go(url)
      })
    } finally {
      if (!gone) w.close()
    }
  }
}
