import { createHash, randomBytes } from 'node:crypto'
import type { Plaid, PlaidClient } from 'plaid'
import { acceptPairing, createAuthenticator, newCode, pageProof, showCode, type Pairing } from './auth.ts'
import { ServiceError } from './errors.ts'
import type { Log } from './log.ts'
import {
  createClient, createLinkToken, isGone, readEverything, readProducts, toServiceError, type Environment, type LinkRequest, type Product,
} from './plaid.ts'
import type { Vault } from './vault.ts'

export type Country = 'US' | 'CA'
interface Settings { environment: Environment; countries: Country[]; redirectUri?: string; userId: string; productionLinks: number }
interface StoredConnection {
  accessToken: string
  environment: Environment
  institutionId?: string
  institutionName: string
  products: Product[]
}
export interface PublicConnection { id: string; name: string; environment: Environment; products: Product[] }

export interface LinkSession {
  id: string
  origin: string
  state: 'open' | 'done' | 'cancelled' | 'failed'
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

export interface ServiceOptions {
  vault: Vault
  log: Log
  port: () => number
  /** Prints a pairing code for the person at the terminal. */
  announce: (code: string) => void
  /** Tests only. Not reachable from the command line or environment, so keys cannot be redirected to another host. */
  plaidBaseUrl?: string
  now?: () => number
  restartDelayMs?: number
}

const MINUTE = 60_000
const MAX_CONNECTIONS = 50
const MAX_PAIRINGS = 8

const token = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')

export const createService = ({ vault, log, port, announce, plaidBaseUrl, now = Date.now, restartDelayMs }: ServiceOptions) => {
  /** Changes to stored lists run one at a time. */
  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }

  const load = async <T>(key: string): Promise<T | undefined> => {
    const raw = await vault.get(key)
    if (raw === undefined) return undefined
    try {
      return JSON.parse(raw) as T
    } catch {
      throw new ServiceError('not-configured', 'A saved entry in the credential store is damaged. Remove the "Ledgerly" entries and set Plaid up again.')
    }
  }
  const save = (key: string, value: unknown) => vault.set(key, JSON.stringify(value))

  let problem: { text: string | undefined; at: number } | undefined
  /** A failure is checked again after a few seconds, so unlocking the keyring is enough to recover. */
  const vaultProblem = async () => {
    if (!problem || (problem.text && now() - problem.at > 5000)) problem = { text: await vault.problem(), at: now() }
    return problem.text
  }
  const requireVault = async () => {
    const text = await vaultProblem()
    if (text) throw new ServiceError('not-configured', text)
  }

  // Pairing. Each key works from one origin. It is a secret like the Plaid keys, so it is kept in the same place.
  let pairings: Pairing[] | undefined
  const allPairings = async () => {
    if (!pairings) {
      // Not remembered, so that unlocking the credential store brings the pairings back.
      if (await vaultProblem()) return []
      const saved = (await load<Partial<Pairing>[]>('pairings')) ?? []
      // Pairings made before keys were used hold only the hash of a token. They cannot prove anything, so they have ended.
      pairings = saved.filter((p): p is Pairing => !!p.id && !!p.origin && !!p.key)
      for (const p of pairings) log.hide(p.key)
    }
    return pairings
  }
  const storePairings = async (next: Pairing[]) => {
    pairings = next
    if (!(await vaultProblem())) await save('pairings', next)
  }
  let code: { value: string; expires: number; attempts: number } | undefined
  let codeBlockedUntil = 0
  const newPairingCode = () => {
    const value = newCode()
    code = { value, expires: now() + 10 * MINUTE, attempts: 0 }
    log.hide(value)
    log.hide(showCode(value))
    announce(showCode(value))
  }
  const address = () => `127.0.0.1:${port()}`
  const pair = async (appKey: string, proof: string, origin: string) => {
    if (now() < codeBlockedUntil) throw new ServiceError('rate-limited', 'Too many wrong codes. Wait a minute, then use the new code.', { retryAfterMs: codeBlockedUntil - now() })
    if (!code || code.expires < now()) {
      newPairingCode()
      throw new ServiceError('unauthorized', 'That code has expired. A new one is shown in the service window.')
    }
    const accepted = acceptPairing(code.value, address(), origin, appKey, proof)
    if (!accepted) {
      if (++code.attempts >= 5) {
        codeBlockedUntil = now() + MINUTE
        newPairingCode()
      }
      throw new ServiceError('unauthorized', 'That code is not right. Check the service window.')
    }
    code = undefined
    log.hide(accepted.pairing.key)
    await exclusive(async () => storePairings([...(await allPairings()), accepted.pairing].slice(-MAX_PAIRINGS)))
    return accepted.reply
  }
  const findPairing = async (id: string, origin: string) => (await allPairings()).find((p) => p.id === id && p.origin === origin)
  const unpair = (id: string) => exclusive(async () => storePairings((await allPairings()).filter((p) => p.id !== id)))
  const authenticator = createAuthenticator({ address, now })

  // Settings and keys.
  const settings = async (): Promise<Settings> =>
    (await load<Settings>('settings')) ?? { environment: 'sandbox', countries: ['US'], userId: randomBytes(9).toString('base64url'), productionLinks: 0 }
  const credentials = async (environment: Environment) => {
    const c = await load<{ clientId: string; secret: string }>(`keys:${environment}`)
    log.hide(c?.secret)
    log.hide(c?.clientId)
    return c
  }
  const clientFor = async (environment: Environment) => {
    const c = await credentials(environment)
    if (!c) throw new ServiceError('not-configured', `No Plaid keys are saved for ${environment}. Open the Plaid setup page to add them.`)
    return createClient(c, environment, plaidBaseUrl)
  }
  const checkKeys = async (client: PlaidClient) => {
    try {
      await client.institutions.get({ count: 1, offset: 0, country_codes: ['US'] })
    } catch (e) {
      throw toServiceError(e)
    }
  }

  const checkRedirect = (value: string, environment: Environment) => {
    let url: URL | undefined
    try {
      url = new URL(value)
    } catch {
      // Reported below.
    }
    if (!url || url.hash || url.search || url.username || url.password || value.includes('*')) throw new ServiceError('bad-request', 'The redirect address is not valid.')
    if (url.protocol === 'https:') return value
    const local = `http://localhost:${port()}/oauth/return`
    if (environment === 'sandbox' && value === local) return value
    throw new ServiceError('bad-request', environment === 'sandbox'
      ? `Use an HTTPS address, or ${local}, which Plaid allows in Sandbox only.`
      : 'Plaid requires an HTTPS redirect address in Production. Leave it empty to use a pop-up window instead.')
  }

  const setup = async (input: { clientId: string; secret: string; environment: Environment; countries: Country[]; redirectUri?: string }) => {
    await requireVault()
    const { clientId, secret, environment, countries } = input
    log.hide(secret)
    log.hide(clientId)
    const redirectUri = input.redirectUri && checkRedirect(input.redirectUri, environment)
    // Checked first, so a typing mistake never replaces keys that work.
    await checkKeys(createClient({ clientId, secret }, environment, plaidBaseUrl))
    await exclusive(async () => {
      await save(`keys:${environment}`, { clientId, secret })
      await save('settings', { ...(await settings()), environment, countries, redirectUri })
    })
  }

  const forgetKeys = async (environment: Environment) => {
    await requireVault()
    await exclusive(async () => {
      if ((await connections()).some((c) => c.environment === environment))
        throw new ServiceError('bad-request', 'Disconnect the institutions that use these keys first. Without the keys they cannot be removed at Plaid, which may keep charging for them.')
      await vault.delete(`keys:${environment}`)
    })
  }

  // Connections. The list holds only ids, because some stores limit an entry to about 1,200 characters.
  const ids = async () => (await load<string[]>('connections')) ?? []
  const stored = async (id: string) => {
    await requireVault()
    const c = (await ids()).includes(id) ? await load<StoredConnection>(`connection:${id}`) : undefined
    if (!c) throw new ServiceError('unknown', 'This service does not know that connection. Connect the institution again.', { status: 404 })
    log.hide(c.accessToken)
    return c
  }
  const publicView = (id: string, c: StoredConnection): PublicConnection => ({ id, name: c.institutionName, environment: c.environment, products: c.products })
  const connections = async (): Promise<(PublicConnection & { institutionId?: string })[]> => {
    if (await vaultProblem()) return []
    const all = await Promise.all((await ids()).map(async (id) => ({ id, c: await load<StoredConnection>(`connection:${id}`) })))
    return all.flatMap(({ id, c }) => (c ? [{ ...publicView(id, c), institutionId: c.institutionId }] : []))
  }

  const status = async () => {
    const vaultText = await vaultProblem()
    if (vaultText) return { configured: false, message: vaultText }
    const s = await settings()
    const configured = !!(await credentials(s.environment))
    return { configured, environment: s.environment, message: configured ? undefined : 'Add your Plaid keys on the setup page.' }
  }

  // Pages opened from the app. A one-time ticket becomes a page token held only in that page's memory, so there is no
  // cookie for another site to abuse.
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
    await requireVault()
    const s = await settings()
    const environment = reconnect ? (await stored(reconnect)).environment : s.environment
    await clientFor(environment)
    if (!reconnect && (await ids()).length >= MAX_CONNECTIONS) throw new ServiceError('unsupported', `This service supports up to ${MAX_CONNECTIONS} connections.`)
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
    environment: session.environment, reconnect: !!session.reconnect, productionLinks: (await settings()).productionLinks,
    reconnectName: session.reconnect && (await stored(session.reconnect)).institutionName,
  })

  const linkToken = async (session: LinkSession, kind: LinkRequest['kind'], acknowledged: boolean) => {
    requireOpen(session)
    const environment = session.environment!
    if (environment === 'production' && !session.reconnect && !acknowledged)
      throw new ServiceError('bad-request', 'Confirm that you understand the Production connection limit first.')
    const s = await settings()
    const client = await clientFor(environment)
    session.kind = kind
    try {
      session.linkToken = await createLinkToken({
        client, kind, userId: s.userId, countries: s.countries, redirectUri: session.redirectUri,
        accessToken: session.reconnect && (await stored(session.reconnect)).accessToken,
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

  const completeLink = async (session: LinkSession, input: { publicToken?: string; institutionId?: string; allowSame?: boolean }) => {
    requireOpen(session)
    if (!session.linkToken || session.completing) throw new ServiceError('bad-request', 'This connection attempt is not ready to finish.')
    session.completing = true
    try {
      const environment = session.environment!
      const client = await clientFor(environment)
      if (session.reconnect) {
        const c = await stored(session.reconnect)
        const { accounts } = await client.accounts.get({ access_token: c.accessToken })
        session.connection = { ...publicView(session.reconnect, c), accounts }
        session.state = 'done'
        return { duplicate: false, name: c.institutionName }
      }
      if (!input.publicToken) throw new ServiceError('bad-request', 'Plaid did not return a connection.')
      log.hide(input.publicToken)
      if (!input.allowSame && input.institutionId && (await connections()).some((c) => c.institutionId === input.institutionId && c.environment === environment))
        return { duplicate: true, name: '' }
      await requireVault()

      const { access_token: accessToken } = await client.item.exchangePublicToken({ public_token: input.publicToken })
      log.hide(accessToken)
      const id = randomBytes(9).toString('base64url')
      const c: StoredConnection = {
        accessToken, environment, institutionName: 'Institution',
        products: session.kind === 'banking' ? ['transactions'] : session.kind === 'investments' ? ['investments'] : ['transactions', 'investments'],
      }
      // Stored before anything else can fail: a lost access token cannot be recovered, and may be billed for ever.
      try {
        await exclusive(async () => {
          await save('connections', [...(await ids()), id])
          await save(`connection:${id}`, c)
          const s = await settings()
          if (environment === 'production') await save('settings', { ...s, productionLinks: s.productionLinks + 1 })
        })
      } catch (e) {
        await client.item.remove({ access_token: accessToken }).catch(() => log.line('link: could not remove an unsaved connection at Plaid'))
        throw e
      }
      // The connection exists from here on, so a failure to describe it must not report it as failed.
      let accounts: Plaid.AccountBase[] = []
      try {
        const { item } = await client.item.get({ access_token: accessToken })
        c.institutionName = item.institution_name?.slice(0, 100) || c.institutionName
        c.institutionId = item.institution_id ?? undefined
        c.products = readProducts(item, c.products)
        await save(`connection:${id}`, c)
        accounts = (await client.accounts.get({ access_token: accessToken })).accounts
      } catch (e) {
        log.line(`link: connected, details to follow (${toServiceError(e).code})`)
      }
      session.connection = { ...publicView(id, c), accounts }
      session.state = 'done'
      return { duplicate: false, name: c.institutionName }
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

  // Data.
  const running = new Set<string>()
  const withConnection = async <T>(id: string, signal: AbortSignal | undefined, work: (c: StoredConnection, client: PlaidClient) => Promise<T>) => {
    if (running.has(id)) throw new ServiceError('not-ready', 'This connection is already being updated.', { retryAfterMs: 5000 })
    running.add(id)
    try {
      const c = await stored(id)
      return await work(c, await clientFor(c.environment))
    } catch (e) {
      throw toServiceError(e, signal)
    } finally {
      running.delete(id)
    }
  }

  const sync = (id: string, checkpoint: string | undefined, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => {
      const { products, ...data } = await readEverything({ client, accessToken: c.accessToken, products: c.products, checkpoint, signal, now: now(), restartDelayMs })
      if (products.join() !== c.products.join()) await exclusive(() => save(`connection:${id}`, { ...c, products }))
      return { ...data, connection: publicView(id, { ...c, products }) }
    })

  const accounts = (id: string, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => ({
      accounts: (await client.accounts.get({ access_token: c.accessToken }, { abortSignal: signal })).accounts,
      connection: publicView(id, c),
    }))

  const refresh = (id: string, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => {
      const calls = { transactions: () => client.transactions, investments: () => client.investments }
      const failures: unknown[] = []
      for (const product of c.products)
        await calls[product]().refresh({ access_token: c.accessToken }, { abortSignal: signal }).catch((e: unknown) => failures.push(e))
      if (failures.length === c.products.length) throw failures[0]
    })

  const disconnect = (id: string) =>
    withConnection(id, undefined, async (c, client) => {
      try {
        await client.item.remove({ access_token: c.accessToken })
      } catch (e) {
        // The token is kept on any other failure, because it is the only way to end the connection and its billing.
        if (!isGone(e)) throw e
      }
      await exclusive(async () => {
        await vault.delete(`connection:${id}`)
        await save('connections', (await ids()).filter((x) => x !== id))
      })
    })

  return {
    newPairingCode, pair, findPairing, unpair, authenticator, status, setup, forgetKeys, issueTicket, openPage, pageSession, provePage,
    startLink, linkSession, cancelLink, linkContext, linkToken, resumeLink, completeLink, failLink,
    connections: async () => (await connections()).map(({ institutionId: _, ...c }) => c),
    sync, accounts, refresh, disconnect, publicSettings: async () => {
      const s = await settings()
      return {
        environment: s.environment, countries: s.countries, redirectUri: s.redirectUri,
        saved: { sandbox: !!(await credentials('sandbox')), production: !!(await credentials('production')) },
      }
    },
    validate: async () => {
      await requireVault()
      await checkKeys(await clientFor((await settings()).environment))
    },
    vaultProblem,
  }
}
export type Service = ReturnType<typeof createService>
