import { PlaidClient, PlaidEnvironment, PlaidError, type Plaid } from 'plaid'
import type { Environment, Notice, Product } from './contract.ts'
import { ServiceError } from './errors.ts'
import { createExactFetch } from './exact.ts'

export type { Environment, Product }
export interface Credentials { clientId: string; secret: string }

const HISTORY_DAYS = 730
const MAX_RECORDS = 250_000
const MAX_RESTARTS = 4

export const createClient = (credentials: Credentials, environment: Environment, baseUrl?: string) =>
  new PlaidClient({
    clientId: credentials.clientId,
    secret: credentials.secret,
    baseUrl: baseUrl ?? (environment === 'production' ? PlaidEnvironment.Production : PlaidEnvironment.Sandbox),
    fetch: createExactFetch(),
    // The first investment request after linking can take Plaid up to two minutes.
    timeoutInSeconds: 150,
    maxRetries: 0,
    logging: { silent: true },
  })

const loginCodes = new Set([
  'ITEM_LOGIN_REQUIRED', 'INVALID_CREDENTIALS', 'INVALID_MFA', 'ITEM_LOCKED', 'USER_SETUP_REQUIRED', 'INSUFFICIENT_CREDENTIALS',
  'ACCESS_NOT_GRANTED', 'ADDITIONAL_CONSENT_REQUIRED', 'PASSWORD_RESET_REQUIRED', 'USER_INPUT_TIMEOUT',
])
const keyCodes = new Set(['INVALID_API_KEYS', 'UNAUTHORIZED_ENVIRONMENT', 'UNAUTHORIZED_ROUTE_ACCESS', 'INVALID_PRODUCT', 'PRODUCT_NOT_ENABLED'])
const unsupportedCodes = new Set(['PRODUCTS_NOT_SUPPORTED', 'NO_ACCOUNTS', 'NO_INVESTMENT_ACCOUNTS', 'ITEM_NOT_SUPPORTED', 'MFA_NOT_SUPPORTED',
  'INSTITUTION_NO_LONGER_SUPPORTED', 'INSTITUTION_NOT_ENABLED_IN_ENVIRONMENT', 'UNAUTHORIZED_INSTITUTION', 'INSTITUTION_REGISTRATION_REQUIRED'])
const goneCodes = new Set(['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN', 'ITEM_CONCURRENTLY_DELETED', 'USER_PERMISSION_REVOKED'])

const bodyOf = (e: PlaidError) => (typeof e.body === 'object' && e.body ? (e.body as { error_code?: unknown; error_type?: unknown }) : {})
const plaidCode = (e: unknown) => {
  const code = e instanceof PlaidError ? bodyOf(e).error_code : undefined
  return typeof code === 'string' && /^[A-Z_]{1,80}$/.test(code) ? code : undefined
}
/** The connection no longer exists at Plaid. */
export const isGone = (e: unknown) => goneCodes.has(plaidCode(e) ?? '')

const retryAfter = (e: PlaidError) => {
  const header = e.rawResponse?.headers.get('retry-after')
  const seconds = header && /^\d{1,6}$/.test(header) ? Number(header) : 60
  return Math.max(1, seconds) * 1000
}

/** SDK errors carry the request headers and the bank's words, so they are translated and never logged or forwarded. */
export const toServiceError = (e: unknown, signal?: AbortSignal): ServiceError => {
  if (e instanceof ServiceError) return e
  if (signal?.aborted) return new ServiceError('cancelled', 'Cancelled.')
  if (!(e instanceof PlaidError)) return new ServiceError('unknown', 'The local service failed while talking to Plaid.')
  if (e.cause instanceof ServiceError) return e.cause
  const code = plaidCode(e) ?? ''
  const suffix = code ? ` (${code})` : ''
  if (e.statusCode === 429 || bodyOf(e).error_type === 'RATE_LIMIT_EXCEEDED')
    return new ServiceError('rate-limited', 'Plaid is limiting requests. Ledgerly will wait before trying again.', { retryAfterMs: retryAfter(e) })
  if (code === 'PRODUCT_NOT_READY') return new ServiceError('not-ready', 'Plaid is still collecting this data from the institution.', { retryAfterMs: 30_000 })
  if (loginCodes.has(code)) return new ServiceError('needs-login', `The institution needs you to sign in again or approve access.${suffix}`)
  if (keyCodes.has(code)) return new ServiceError('not-configured', `Plaid did not accept these keys for this request. Check them, and the products enabled for your Plaid account.${suffix}`)
  if (unsupportedCodes.has(code)) return new ServiceError('unsupported', `This institution or account does not offer this data through Plaid.${suffix}`)
  if (goneCodes.has(code)) return new ServiceError('unknown', `This connection no longer exists at Plaid. Disconnect it, then connect the institution again.${suffix}`)
  if (e.statusCode === undefined || e.statusCode >= 500 || bodyOf(e).error_type === 'INSTITUTION_ERROR' || code === 'INTERNAL_SERVER_ERROR')
    return new ServiceError('network', `Plaid or the institution could not be reached.${suffix}`)
  return new ServiceError('unknown', `Plaid refused the request.${suffix}`)
}

/** Everything one synchronisation found, still in Plaid's shape. The app's adapter turns it into canonical records. */
export interface SyncPayload {
  accounts: Plaid.AccountBase[]
  updatedAt?: { transactions?: string; investments?: string }
  transactions: Plaid.Transaction[]
  removed: string[]
  /** Absent when holdings were not available this time, which is different from none. */
  holdings?: Plaid.Holding[]
  securities: Plaid.Security[]
  investmentTransactions: Plaid.InvestmentTransaction[]
  /** Set when holdings and every investment transaction since this day were read, with nothing left out. */
  investmentsFrom?: string
  notices: Notice[]
  checkpoint: string
}

export interface Checkpoint {
  v: 1
  cursor?: string
  /** `full` lists the accounts whose whole history was read after Plaid had time to collect it. */
  investments?: { first: string; through: string; full?: string[] }
}

const isoDay = /^\d{4}-\d\d-\d\d$/
const readCheckpoint = (value: string | undefined): Checkpoint => {
  if (value === undefined) return { v: 1 }
  try {
    const c = JSON.parse(value) as Checkpoint
    const i = c.investments
    const ok = c.v === 1 && (c.cursor === undefined || (typeof c.cursor === 'string' && c.cursor.length <= 512)) &&
      (i === undefined || (isoDay.test(i.first) && isoDay.test(i.through) &&
        (i.full === undefined || (Array.isArray(i.full) && i.full.length <= 1000 && i.full.every((id) => typeof id === 'string' && id.length <= 200)))))
    if (ok) return { v: 1, cursor: c.cursor, investments: i && { first: i.first, through: i.through, ...(i.full && { full: i.full }) } }
  } catch {
    // Falls through.
  }
  throw new ServiceError('bad-request', 'The saved sync position could not be read.')
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const DAY = 86_400_000

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new ServiceError('cancelled', 'Cancelled.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })

interface Context { client: PlaidClient; accessToken: string; signal?: AbortSignal; restartDelayMs: number }

const tooMuch = () => new ServiceError('unknown', 'This connection returned more records than one synchronisation accepts. Nothing was changed.')

/** Reads every page of one update. If the data moves while it is being read, starts again from the original cursor. */
const readTransactions = async ({ client, accessToken, signal, restartDelayMs }: Context, start: string | undefined) => {
  for (let restart = 0; ; restart++) {
    // Folded in arrival order, so a record added on one page and removed on a later one ends up removed.
    const current = new Map<string, Plaid.Transaction>()
    const removed = new Set<string>()
    let cursor = start
    try {
      for (;;) {
        const page = await client.transactions.sync(
          { access_token: accessToken, cursor, count: 500, options: { include_original_description: true } }, { abortSignal: signal })
        for (const t of [...page.added, ...page.modified]) {
          current.set(t.transaction_id, t)
          removed.delete(t.transaction_id)
        }
        for (const r of page.removed) {
          current.delete(r.transaction_id)
          removed.add(r.transaction_id)
        }
        if (current.size + removed.size > MAX_RECORDS) throw tooMuch()
        const next = page.next_cursor
        const status = page.transactions_update_status
        if (!page.has_more) return { transactions: [...current.values()], removed: [...removed], cursor: next || start, ready: next !== '' && status !== 'NOT_READY', complete: status !== 'INITIAL_UPDATE_COMPLETE' }
        if (!next || next === cursor) throw new ServiceError('network', 'Plaid did not finish sending the updates.')
        cursor = next
      }
    } catch (e) {
      if (plaidCode(e) !== 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') throw e
      if (restart >= MAX_RESTARTS) throw new ServiceError('not-ready', 'The data kept changing while it was being read.', { retryAfterMs: 60_000 })
      await wait(restartDelayMs * 2 ** restart, signal)
    }
  }
}

/** Offsets shift when records change between pages, so a changed total starts the read again. */
const readInvestmentTransactions = async ({ client, accessToken, signal, restartDelayMs }: Context, from: string, to: string) => {
  for (let restart = 0; restart <= MAX_RESTARTS; restart++) {
    if (restart) await wait(restartDelayMs * 2 ** restart, signal)
    const found = new Map<string, Plaid.InvestmentTransaction>()
    const securities = new Map<string, Plaid.Security>()
    let total: number | undefined
    let offset = 0
    for (;;) {
      const { response: page } = await client.investments.getTransactions(
        { access_token: accessToken, start_date: from, end_date: to, options: { count: 500, offset } }, { abortSignal: signal })
      total ??= page.total_investment_transactions
      if (total > MAX_RECORDS) throw tooMuch()
      if (page.total_investment_transactions !== total) break
      for (const s of page.securities) securities.set(s.security_id, s)
      for (const t of page.investment_transactions) found.set(t.investment_transaction_id, t)
      offset += page.investment_transactions.length
      if (offset >= total) {
        if (found.size !== total) break
        return { transactions: [...found.values()], securities: [...securities.values()] }
      }
      if (!page.investment_transactions.length) break
    }
  }
  throw new ServiceError('not-ready', 'The investment history kept changing while it was being read.', { retryAfterMs: 60_000 })
}

export interface SyncRequest {
  client: PlaidClient
  accessToken: string
  products: Product[]
  checkpoint?: string
  signal?: AbortSignal
  now?: number
  restartDelayMs?: number
}

export const readProducts = (item: Plaid.Item, fallback: Product[]): Product[] => {
  const all: string[] = [...(item.products ?? []), ...(item.billed_products ?? [])]
  const found = (['transactions', 'investments'] as const).filter((p) => all.includes(p))
  return found.length ? found : fallback
}

/** Consent for one product only. An expired login affects the whole connection and is never hidden. */
const consentCodes = new Set(['ACCESS_NOT_GRANTED', 'ADDITIONAL_CONSENT_REQUIRED'])

const isInvestmentAccount = (a: Plaid.AccountBase) => a.type === 'investment' || a.type === 'brokerage'

type SeenInvestments = Checkpoint['investments']
export interface InvestmentWindow {
  from: string
  to: string
  /** The whole history is asked for. */
  full: boolean
  /** The first week since the first read is over, so Plaid has had time to collect the history. */
  settled: boolean
  /** The investment accounts now. */
  held: string[]
}

/**
 * Which investment transactions to ask for. For newer Plaid teams the full history arrives minutes or days after linking with no signal except a
 * webhook, which a local app cannot receive. So the first week asks for everything each time, and so does the first run after it. Later runs
 * overlap to catch late postings. An account that was added since needs its own history once.
 */
export const investmentWindow = (seen: SeenInvestments, held: string[], now: number): InvestmentWindow => {
  const oldest = day(now - HISTORY_DAYS * DAY)
  const settled = !!seen && now - Date.parse(seen.first) > 7 * DAY
  const full = !settled || !seen.full || held.some((id) => !seen.full!.includes(id))
  const from = full || !seen ? oldest : [oldest, day(Date.parse(seen.through) - 60 * DAY)].sort()[1]
  return { from, to: day(now + DAY), full, settled, held }
}

/** What the next run needs to know. Accounts count as read in full only once the history has settled and the holdings were read too. */
export const investmentCheckpoint = (seen: SeenInvestments, w: InvestmentWindow, now: number, holdingsRead: boolean): NonNullable<SeenInvestments> => {
  const full = !w.settled ? undefined : !w.full ? seen?.full : holdingsRead ? w.held : undefined
  return { first: seen?.first ?? day(now), through: day(now), ...(full && { full }) }
}

/** The day from which every investment transaction is known. During the first week only what has arrived so far is certain, newest first. */
export const investmentsFrom = (w: InvestmentWindow, holdingsRead: boolean, dates: string[]) =>
  !w.full || !holdingsRead ? undefined : w.settled ? w.from : [...dates].sort()[0]

export const readEverything = async (request: SyncRequest): Promise<SyncPayload & { products: Product[] }> => {
  const { client, accessToken, signal, now = Date.now(), restartDelayMs = 1000 } = request
  const context: Context = { client, accessToken, signal, restartDelayMs }
  const before = readCheckpoint(request.checkpoint)
  const { item, status } = await client.item.get({ access_token: accessToken }, { abortSignal: signal })
  if (item.error?.error_code && loginCodes.has(item.error.error_code))
    throw new ServiceError('needs-login', `The institution needs you to sign in again or approve access. (${item.error.error_code})`)
  const products = readProducts(item, request.products)
  const { accounts } = await client.accounts.get({ access_token: accessToken }, { abortSignal: signal })

  const after: Checkpoint = { ...before }
  const notices: Notice[] = []
  const results: ('ok' | ServiceError)[] = []
  const out: SyncPayload = {
    accounts, transactions: [], removed: [], securities: [], investmentTransactions: [], notices, checkpoint: '',
    updatedAt: {
      transactions: status?.transactions?.last_successful_update ?? undefined,
      investments: status?.investments?.last_successful_update ?? undefined,
    },
  }

  /** One product being late or unavailable must not hide the other. Anything else stops the whole run. */
  const part = async (product: Product, work: () => Promise<void>) => {
    try {
      await work()
      results.push('ok')
    } catch (e) {
      const error = toServiceError(e, signal)
      if (error.code !== 'not-ready' && error.code !== 'unsupported' && !consentCodes.has(plaidCode(e) ?? '')) throw error
      results.push(error)
      const notice: Notice = `${product}-${error.code === 'not-ready' ? 'not-ready' : 'unavailable'}`
      if (!notices.includes(notice)) notices.push(notice)
    }
  }

  if (products.includes('transactions')) {
    await part('transactions', async () => {
      const read = await readTransactions(context, before.cursor)
      if (!read.ready) throw new ServiceError('not-ready', 'Plaid is still collecting transactions from the institution.', { retryAfterMs: 30_000 })
      out.transactions = read.transactions
      out.removed = read.removed
      after.cursor = read.cursor
      if (!read.complete) notices.push('transactions-history-pending')
    })
  }
  if (products.includes('investments')) {
    const securities = new Map<string, Plaid.Security>()
    await part('investments', async () => {
      const held = await client.investments.getHoldings({ access_token: accessToken }, { abortSignal: signal })
      out.holdings = held.holdings
      for (const s of held.securities) securities.set(s.security_id, s)
    })
    await part('investments', async () => {
      const seen = before.investments
      const window = investmentWindow(seen, accounts.filter(isInvestmentAccount).map((a) => a.account_id), now)
      const read = await readInvestmentTransactions(context, window.from, window.to)
      out.investmentTransactions = read.transactions
      for (const s of read.securities) securities.set(s.security_id, s)
      after.investments = investmentCheckpoint(seen, window, now, !!out.holdings)
      const from = investmentsFrom(window, !!out.holdings, read.transactions.map((t) => t.date))
      if (from) out.investmentsFrom = from
      if (!window.settled) notices.push('investments-history-pending')
    })
    out.securities = [...securities.values()]
  }
  if (!results.length) throw new ServiceError('unsupported', 'This connection offers neither transactions nor investments.')
  if (results.every((r) => r !== 'ok')) throw results[0]
  out.checkpoint = JSON.stringify(after)
  return { ...out, products }
}

export interface LinkRequest {
  client: PlaidClient
  userId: string
  countries: Plaid.CountryCode[]
  kind: 'banking' | 'investments' | 'both'
  accessToken?: string
  redirectUri?: string
}

export const createLinkToken = async ({ client, userId, countries, kind, accessToken, redirectUri }: LinkRequest) => {
  const common = { client_name: 'Ledgerly', language: 'en', country_codes: countries, user: { client_user_id: userId }, redirect_uri: redirectUri }
  const response = await client.link.createToken(accessToken
    ? { ...common, access_token: accessToken, update: { account_selection_enabled: true } }
    : {
        ...common,
        products: [kind === 'investments' ? 'investments' : 'transactions'],
        // Optional, so a bank without investments can still be connected.
        optional_products: kind === 'both' ? ['investments'] : undefined,
        transactions: kind === 'investments' ? undefined : { days_requested: HISTORY_DAYS },
      })
  return response.link_token
}
