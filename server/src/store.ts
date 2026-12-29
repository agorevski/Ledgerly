import { randomBytes } from 'node:crypto'
import type { PlaidClient } from 'plaid'
import type { Environment, Product, PublicConnection } from './contract.ts'
import { ServiceError } from './errors.ts'
import type { Log } from './log.ts'
import { createClient, toServiceError } from './plaid.ts'
import type { Vault } from './vault.ts'

export type Country = 'US' | 'CA'
interface Settings { environment: Environment; countries: Country[]; redirectUri?: string; userId: string; productionLinks: number }
export interface StoredConnection {
  accessToken: string
  environment: Environment
  institutionId?: string
  institutionName: string
  products: Product[]
}

export interface StoreOptions {
  vault: Vault
  log: Log
  port: () => number
  now: () => number
  /** Tests only. Not reachable from the command line or environment, so keys cannot be redirected to another host. */
  plaidBaseUrl?: string
}

export const publicView = (id: string, c: StoredConnection): PublicConnection => ({ id, name: c.institutionName, environment: c.environment, products: c.products })

/** What is kept in the credential store: settings, Plaid keys and connections. */
export const createStore = ({ vault, log, port, now, plaidBaseUrl }: StoreOptions) => {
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
  const connections = async (): Promise<(PublicConnection & { institutionId?: string })[]> => {
    if (await vaultProblem()) return []
    const all = await Promise.all((await ids()).map(async (id) => ({ id, c: await load<StoredConnection>(`connection:${id}`) })))
    return all.flatMap(({ id, c }) => (c ? [{ ...publicView(id, c), institutionId: c.institutionId }] : []))
  }
  /** Stored before anything else can fail: a lost access token cannot be recovered, and may be billed for ever. */
  const addConnection = (id: string, c: StoredConnection) => exclusive(async () => {
    await save('connections', [...(await ids()), id])
    await save(`connection:${id}`, c)
    const s = await settings()
    if (c.environment === 'production') await save('settings', { ...s, productionLinks: s.productionLinks + 1 })
  })
  const updateConnection = (id: string, c: StoredConnection) => exclusive(() => save(`connection:${id}`, c))
  const removeConnection = (id: string) => exclusive(async () => {
    await vault.delete(`connection:${id}`)
    await save('connections', (await ids()).filter((x) => x !== id))
  })

  const status = async () => {
    const vaultText = await vaultProblem()
    if (vaultText) return { configured: false, message: vaultText }
    const s = await settings()
    const configured = !!(await credentials(s.environment))
    return { configured, environment: s.environment, message: configured ? undefined : 'Add your Plaid keys on the setup page.' }
  }

  const publicSettings = async () => {
    const s = await settings()
    return {
      environment: s.environment, countries: s.countries, redirectUri: s.redirectUri,
      saved: { sandbox: !!(await credentials('sandbox')), production: !!(await credentials('production')) },
    }
  }

  const validate = async () => {
    await requireVault()
    await checkKeys(await clientFor((await settings()).environment))
  }

  return {
    exclusive, load, save, vaultProblem, requireVault, settings, clientFor, setup, forgetKeys, ids, stored, connections,
    addConnection, updateConnection, removeConnection, status, publicSettings, validate,
  }
}
export type Store = ReturnType<typeof createStore>
