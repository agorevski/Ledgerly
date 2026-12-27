/** Codes shared with the app. They match ProviderErrorCode there, plus the two about access to this service. */
export type ErrorCode =
  | 'not-configured' | 'needs-login' | 'rate-limited' | 'not-ready' | 'unsupported' | 'network' | 'cancelled' | 'unknown'
  | 'unauthorized' | 'bad-request'

const statusOf: Record<ErrorCode, number> = {
  'bad-request': 400, unauthorized: 401, 'not-configured': 409, 'needs-login': 409, unsupported: 422, 'rate-limited': 429,
  cancelled: 499, unknown: 500, network: 502, 'not-ready': 503,
}

/** The only errors whose message may leave the process. Messages are written here, never copied from Plaid. */
export class ServiceError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly retryAfterMs?: number
  constructor(code: ErrorCode, message: string, options: { status?: number; retryAfterMs?: number } = {}) {
    super(message)
    this.code = code
    this.status = options.status ?? statusOf[code]
    this.retryAfterMs = options.retryAfterMs
  }
}
