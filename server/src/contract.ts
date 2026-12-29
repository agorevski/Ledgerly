/**
 * What the service and the app's Plaid adapter (src/integrations/providers/plaid) send each other. Types and constants only, with no imports,
 * so that the app can import it too. The app still checks everything it receives, because the other end may not be this service.
 */

/** The app's ProviderErrorCode, without 'service-unavailable', plus the two about access to this service. */
export const ERROR_CODES = [
  'not-configured', 'needs-login', 'rate-limited', 'not-ready', 'unsupported', 'network', 'cancelled', 'unknown', 'unauthorized', 'bad-request',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export type Environment = 'sandbox' | 'production'
export type Product = 'transactions' | 'investments'

/** Why a synchronisation brought less than everything. */
export const NOTICES = [
  'transactions-not-ready', 'transactions-history-pending', 'transactions-unavailable',
  'investments-not-ready', 'investments-history-pending', 'investments-unavailable',
] as const
export type Notice = (typeof NOTICES)[number]

export interface PublicConnection { id: string; name: string; environment: Environment; products: Product[] }

export type LinkState = 'open' | 'done' | 'cancelled' | 'failed'
