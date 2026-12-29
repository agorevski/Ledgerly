import { createHash, randomBytes } from 'node:crypto'
import type { Plaid, PlaidClient } from 'plaid'
import { pageProof } from './auth.ts'
import type { Environment, LinkState, Product, PublicConnection } from './contract.ts'
import { ServiceError } from './errors.ts'
import type { Log } from './log.ts'
import { createLinkToken, readProducts, toServiceError, type LinkRequest } from './plaid.ts'
import { publicView, type Store, type StoredConnection } from './store.ts'

export interface LinkSession {
  id: string
  origin: string
  state: LinkState
  expires: number
  reconnect?: string
  kind?: LinkRequest['kind']
  environment?: Environment
  linkToken?: string
  redirectUri?: string
  oauthState?: string
  completing?: boolean
  connection?: PublicConnection & { accounts: Plaid.AccountBase[] }
  error?: string
}
export type PageSession = { purpose: 'setup'; expires: number } | { purpose: 'link'; expires: number; link: LinkSession }

const MINUTE = 60_000
const MAX_CONNECTIONS = 50

const token = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
const productsOf = (kind: LinkRequest['kind'] | undefined): Product[] =>
  kind === 'banking' ? ['transactions'] : kind === 'investments' ? ['investments'] : ['transactions', 'investments']

/**
 * Pages opened from the app, and the connection attempts made in them. A one-time ticket becomes a page token held only in that page's memory,
 * so there is no cookie for another site to abuse.
 */
export const createSessions = ({ store, log, now }: { store: Store; log: Log; now: () => number }) => {
  const tickets = new Map<string, PageSession>()
  const pages = new Map<string, PageSession & { token: string }>()
  const links = new Map<string, LinkSession>()
  const prune = () => {
    for (const map of [tickets, pages, links] as Map<string, { expires: number }>[])
      for (const [key, v] of map) if (v.expires < now()) map.delete(key)
  }
  const issueTicket = (session: PageSession) => {
    prune()
    if (tickets.size > 50) throw new ServiceError('rate-limited', 'Too many pages were opened. Try again in a minute.', { retryAfterMs: MINUTE })
    const value = token()
    tickets.set(digest(value), { ...session, expires: now() + MINUTE })
    return value
  }
  const openPage = (ticket: string, purpose: PageSession['purpose']) => {
    prune()
    const key = digest(ticket)
    const session = tickets.get(key)
    tickets.delete(key)
    if (!session || session.purpose !== purpose) return undefined
    const value = token()
    pages.set(digest(value), { ...session, expires: now() + 30 * MINUTE, token: value })
    return { token: value, session }
  }
  const pageSession = <P extends PageSession['purpose']>(value: string, purpose: P) => {
    prune()
    const session: PageSession | undefined = pages.get(digest(value))
    if (session?.purpose !== purpose) throw new ServiceError('unauthorized', 'This page has expired. Close it and open it again from Ledgerly.')
    return session as Extract<PageSession, { purpose: P }>
  }

  /** `id` is the hash of the page's token, so that the token is not sent to a program that has taken over the port. */
  const provePage = (id: string, nonce: string) => {
    prune()
    const page = pages.get(id)
    if (!page) throw new ServiceError('unauthorized', 'This page has expired. Close it and open it again from Ledgerly.')
    return pageProof(page.token, nonce)
  }

  const startLink = async (origin: string, reconnect?: string) => {
    await store.requireVault()
    const s = await store.settings()
    const environment = reconnect ? (await store.stored(reconnect)).environment : s.environment
    await store.clientFor(environment)
    if (!reconnect && (await store.ids()).length >= MAX_CONNECTIONS) throw new ServiceError('unsupported', `This service supports up to ${MAX_CONNECTIONS} connections.`)
    prune()
    const redirectUri = s.environment === environment ? s.redirectUri : undefined
    const session: LinkSession = { id: token(), origin, state: 'open', expires: now() + 30 * MINUTE, reconnect, environment, redirectUri }
    links.set(session.id, session)
    return { id: session.id, ticket: issueTicket({ purpose: 'link', expires: 0, link: session }) }
  }
  const linkSession = (id: string, origin: string) => {
    prune()
    const session = links.get(id)
    if (session?.origin !== origin) throw new ServiceError('unknown', 'That connection window has expired.', { status: 404 })
    return session
  }
  const requireOpen = (session: LinkSession) => {
    if (session.state !== 'open') throw new ServiceError('bad-request', 'This connection attempt has already ended. Start again from Ledgerly.')
  }
  const cancelLink = (session: LinkSession) => {
    if (session.state === 'open' && !session.completing) session.state = 'cancelled'
  }

  const linkContext = async (session: LinkSession) => ({
    environment: session.environment, reconnect: !!session.reconnect, productionLinks: (await store.settings()).productionLinks,
    reconnectName: session.reconnect && (await store.stored(session.reconnect)).institutionName,
  })

  const linkToken = async (session: LinkSession, kind: LinkRequest['kind'], acknowledged: boolean) => {
    requireOpen(session)
    const environment = session.environment!
    if (environment === 'production' && !session.reconnect && !acknowledged)
      throw new ServiceError('bad-request', 'Confirm that you understand the Production connection limit first.')
    const s = await store.settings()
    const client = await store.clientFor(environment)
    session.kind = kind
    try {
      session.linkToken = await createLinkToken({
        client, kind, userId: s.userId, countries: s.countries, redirectUri: session.redirectUri,
        accessToken: session.reconnect && (await store.stored(session.reconnect)).accessToken,
      })
    } catch (e) {
      throw toServiceError(e)
    }
    // Settings are first written with the keys, so the id sent here is already the permanent one.
    log.hide(session.linkToken)
    return session.linkToken
  }

  /**
   * Return from a bank that redirects instead of using a pop-up. The page token in that tab's session storage is the state:
   * random, single purpose, and tied to one link attempt. Plaid's own state id is accepted once per attempt.
   */
  const resumeLink = (session: LinkSession, oauthState: string) => {
    requireOpen(session)
    if (!session.redirectUri || !session.linkToken) throw new ServiceError('bad-request', 'No bank sign-in was in progress in this window.')
    if (session.oauthState) throw new ServiceError('bad-request', 'This bank sign-in was already used. Start again from Ledgerly.')
    session.oauthState = oauthState
    return { linkToken: session.linkToken, receivedRedirectUri: `${session.redirectUri}?oauth_state_id=${encodeURIComponent(oauthState)}` }
  }

  /** Turns Plaid's one-time token into a stored connection. If storing fails, the connection is removed at Plaid again. */
  const exchangeAndStore = async (client: PlaidClient, publicToken: string, environment: Environment, kind: LinkRequest['kind'] | undefined) => {
    const { access_token: accessToken } = await client.item.exchangePublicToken({ public_token: publicToken })
    log.hide(accessToken)
    const id = randomBytes(9).toString('base64url')
    const c: StoredConnection = { accessToken, environment, institutionName: 'Institution', products: productsOf(kind) }
    try {
      await store.addConnection(id, c)
    } catch (e) {
      await client.item.remove({ access_token: accessToken }).catch(() => log.line('link: could not remove an unsaved connection at Plaid'))
      throw e
    }
    return { id, c }
  }

  /** The connection exists by now, so a failure to describe it must not report it as failed. */
  const describe = async (client: PlaidClient, id: string, c: StoredConnection): Promise<Plaid.AccountBase[]> => {
    try {
      const { item } = await client.item.get({ access_token: c.accessToken })
      c.institutionName = item.institution_name?.slice(0, 100) || c.institutionName
      c.institutionId = item.institution_id ?? undefined
      c.products = readProducts(item, c.products)
      await store.updateConnection(id, c)
      return (await client.accounts.get({ access_token: c.accessToken })).accounts
    } catch (e) {
      log.line(`link: connected, details to follow (${toServiceError(e).code})`)
      return []
    }
  }

  const completeLink = async (session: LinkSession, input: { publicToken?: string; institutionId?: string; allowSame?: boolean }) => {
    requireOpen(session)
    if (!session.linkToken || session.completing) throw new ServiceError('bad-request', 'This connection attempt is not ready to finish.')
    session.completing = true
    const finish = (id: string, c: StoredConnection, accounts: Plaid.AccountBase[]) => {
      session.connection = { ...publicView(id, c), accounts }
      session.state = 'done'
      return { duplicate: false, name: c.institutionName }
    }
    try {
      const environment = session.environment!
      const client = await store.clientFor(environment)
      if (session.reconnect) {
        const c = await store.stored(session.reconnect)
        return finish(session.reconnect, c, (await client.accounts.get({ access_token: c.accessToken })).accounts)
      }
      if (!input.publicToken) throw new ServiceError('bad-request', 'Plaid did not return a connection.')
      log.hide(input.publicToken)
      if (!input.allowSame && input.institutionId && (await store.connections()).some((c) => c.institutionId === input.institutionId && c.environment === environment))
        return { duplicate: true, name: '' }
      await store.requireVault()
      const { id, c } = await exchangeAndStore(client, input.publicToken, environment, session.kind)
      return finish(id, c, await describe(client, id, c))
    } catch (e) {
      const error = toServiceError(e)
      session.error = error.message
      session.state = 'failed'
      throw error
    } finally {
      session.completing = false
    }
  }

  const failLink = (session: LinkSession, reason: string | undefined) => {
    if (session.state !== 'open' || session.completing) return
    session.state = reason ? 'failed' : 'cancelled'
    session.error = reason && `Plaid could not complete the connection. (${reason})`
  }

  return { issueTicket, openPage, pageSession, provePage, startLink, linkSession, cancelLink, linkContext, linkToken, resumeLink, completeLink, failLink }
}
