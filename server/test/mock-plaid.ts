import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

type Json = Record<string, unknown>
type Reply = { status?: number; body: unknown; headers?: Record<string, string> } | 'drop' | 'hang'
export type Handler = (body: Json, call: number) => Reply | undefined

export const CLIENT_ID = 'mock-client-id-000001'
export const SECRET = 'mock-secret-value-000001'

export const plaidError = (code: string, type = 'ITEM_ERROR', status = 400, headers?: Record<string, string>): Reply => ({
  status, headers, body: { error_type: type, error_code: code, error_message: `internal detail about ${code}`, display_message: null, request_id: 'req' },
})

const account = (id: string, type: string, subtype: string, balances: Json) => ({
  account_id: id, name: `Test ${subtype}`, official_name: null, mask: '0001', type, subtype,
  balances: { available: null, current: null, limit: null, iso_currency_code: 'USD', unofficial_currency_code: null, ...balances },
})
export const accounts = {
  checking: account('acc-checking', 'depository', 'checking', { current: 1203.42, available: 1100 }),
  card: account('acc-card', 'credit', 'credit card', { current: 410.1, limit: 5000 }),
  k401: account('acc-401k', 'investment', '401k', { current: 23631.98 }),
}

export const transaction = (id: string, amount: number, more: Json = {}) => ({
  transaction_id: id, account_id: 'acc-checking', amount, date: '2026-12-20', authorized_date: null, name: `Name ${id}`, original_description: `RAW ${id}`,
  merchant_name: null, iso_currency_code: 'USD', unofficial_currency_code: null, pending: false, pending_transaction_id: null, check_number: null,
  personal_finance_category: null, ...more,
})
export const page = (cursor: string, more: Json = {}) => ({
  body: { added: [], modified: [], removed: [], accounts: [], next_cursor: cursor, has_more: false, transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE', request_id: 'req', ...more },
})

/** A stand-in for Plaid over real HTTP. Every request must carry the right keys, as at Plaid. */
export const startMockPlaid = async () => {
  const handlers = new Map<string, Handler>()
  const calls: { path: string; body: Json }[] = []
  const state = { products: ['transactions'], accounts: [accounts.checking] as unknown[], itemError: null as unknown, institutionId: 'ins_1', issued: 0, removed: [] as unknown[] }

  const defaults: Record<string, Handler> = {
    '/institutions/get': () => ({ body: { institutions: [], total: 1, request_id: 'req' } }),
    '/link/token/create': () => ({ body: { link_token: 'link-sandbox-mock-token', expiration: '2030-01-01T00:00:00Z', request_id: 'req' } }),
    '/item/public_token/exchange': () => ({ body: { access_token: `access-sandbox-mock-${++state.issued}`, item_id: `item-${state.issued}`, request_id: 'req' } }),
    '/item/get': () => ({
      body: {
        item: { item_id: 'item-1', institution_id: state.institutionId, institution_name: 'First Test Bank', products: state.products, billed_products: state.products, available_products: [], error: state.itemError },
        status: { transactions: { last_successful_update: '2026-12-26T18:00:00Z' }, investments: { last_successful_update: '2026-12-26T18:00:00Z' }, last_webhook: null }, request_id: 'req',
      },
    }),
    '/accounts/get': () => ({ body: { accounts: state.accounts, item: {}, request_id: 'req' } }),
    '/transactions/sync': (b) => page(`${b.cursor ?? 'start'}+`),
    '/transactions/refresh': () => ({ body: { request_id: 'req' } }),
    '/investments/refresh': () => ({ body: { request_id: 'req' } }),
    '/investments/holdings/get': () => ({ body: { accounts: [], holdings: [], securities: [], item: {}, request_id: 'req' } }),
    '/investments/transactions/get': () => ({ body: { accounts: [], investment_transactions: [], securities: [], total_investment_transactions: 0, item: {}, request_id: 'req' } }),
    '/item/remove': (b) => {
      state.removed.push(b.access_token)
      return { body: { request_id: 'req' } }
    },
  }

  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const path = request.url ?? ''
    const body = JSON.parse(raw || '{}') as Json
    calls.push({ path, body })
    const count = calls.filter((c) => c.path === path).length
    const goodKeys = request.headers['plaid-client-id'] === CLIENT_ID && request.headers['plaid-secret'] === SECRET
    const reply = goodKeys ? (handlers.get(path)?.(body, count) ?? defaults[path]?.(body, count) ?? plaidError('NOT_FOUND', 'INVALID_REQUEST', 404)) : plaidError('INVALID_API_KEYS', 'INVALID_INPUT')
    if (reply === 'hang') return
    if (reply === 'drop') return void request.socket.destroy()
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers }).end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, calls,
    on: (path: string, handler: Handler) => void handlers.set(path, handler),
    to: (path: string) => calls.filter((c) => c.path === path).map((c) => c.body),
    close: () => new Promise<void>((r) => {
      server.close(() => r())
      server.closeAllConnections()
    }),
  }
}
export type MockPlaid = Awaited<ReturnType<typeof startMockPlaid>>
