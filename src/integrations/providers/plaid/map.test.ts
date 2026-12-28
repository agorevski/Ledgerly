import { expect, test } from 'vitest'
import { createClient } from './client'
import { mapAccounts, mapPayload, type Payload } from './map'

const now = new Date(2026, 11, 27, 12)
const map = (p: Payload) => mapPayload(p, 'Test Bank', now)
const tx = (more: object = {}) => ({ transaction_id: 't', account_id: 'a', amount: 10, date: '2026-12-01', name: 'Name', pending: false, iso_currency_code: 'USD', ...more })
const account = (type: string, subtype: string, balances: object) => ({ account_id: 'a', name: 'A', type, subtype, balances: { iso_currency_code: 'USD', ...balances } })
const securities = [{ security_id: 's', name: 'Fund', type: 'etf', ticker_symbol: 'FND' }, { security_id: 'usd', name: 'US Dollar', type: 'cash' }]
const activity = (type: string | null, subtype: string | null, more: object = {}) => {
  const b = map({ securities, investmentTransactions: [{ investment_transaction_id: 'i', account_id: 'a', security_id: 's', date: '2026-12-03', name: 'N', quantity: 2, amount: 50, price: 25, fees: 0, type, subtype, ...more }] })
  expect(b.errors).toEqual([])
  return b.activities[0]
}

test('money out is positive at Plaid and negative here', () => {
  const amounts = map({ transactions: [tx({ amount: 19.99 }), tx({ amount: -2500 }), tx({ amount: 0 })] }).transactions.map((t) => t.amount)
  expect(amounts).toEqual([-1999, 250000, 0])
  expect(Object.is(amounts[2], 0)).toBe(true)
})

test('debts become negative balances; a card in credit is positive', () => {
  const one = (a: object) => mapAccounts([a])[0]
  expect(one(account('credit', 'credit card', { current: 410.1, limit: 5000, available: 4589.9 }))).toMatchObject({ kind: 'credit', balance: -41010, creditLimit: 500000, available: 458990 })
  expect(one(account('credit', 'credit card', { current: -12.5 })).balance).toBe(1250)
  expect(one(account('loan', 'mortgage', { current: 200000 }))).toMatchObject({ kind: 'loan', balance: -20000000 })
  expect(one(account('depository', 'savings', { current: 5, limit: 100 }))).toMatchObject({ kind: 'savings', balance: 500, creditLimit: undefined })
  expect(one(account('depository', 'checking', { current: null, available: 7 }))).toMatchObject({ balance: undefined, available: 700 })
  expect(one(account('other', 'other', {})).kind).toBeUndefined()
})

test('keeps the bank’s own words, the original record and readable categories', () => {
  const row = tx({ original_description: 'SQ *CAFE 123', merchant_name: 'Cafe', personal_finance_category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' }, pending_transaction_id: 'p' })
  const [t] = map({ transactions: [row] }).transactions
  expect(t).toMatchObject({ description: 'SQ *CAFE 123', merchant: 'Cafe', category: 'Food and drink: Coffee', replaces: 'p' })
  expect(t.original).toBe(row)
})

test('bad rows are reported, never dropped or guessed', () => {
  const bad = [tx({ amount: null }), tx({ date: '2026-02-30' }), tx({ amount: 'abc' }), tx({ amount: 1e30 }), tx({ account_id: undefined }), 'junk', tx({ iso_currency_code: null, unofficial_currency_code: 'BTC', amount: 0.00012 })]
  const b = map({ transactions: [...bad, tx()] })
  expect(b.transactions).toHaveLength(1)
  expect(b.errors.map((e) => e.original)).toEqual(bad)
  expect(map({ transactions: [tx({ amount: 1.005 })] }).transactions[0]).toMatchObject({ amount: -101, warnings: [expect.stringMatching(/rounded/)] })
})

test('buys, sells and income', () => {
  expect(activity('buy', 'buy')).toMatchObject({ kind: 'buy', quantity: '2', price: '25', cash: -5000, fee: 0, security: { kind: 'etf', symbol: 'FND' } })
  expect(activity('sell', 'sell', { quantity: -2, amount: -50 })).toMatchObject({ kind: 'sell', quantity: '2', cash: 5000 })
  expect(activity('cash', 'dividend', { quantity: 0, amount: -8.72 })).toMatchObject({ kind: 'dividend', quantity: undefined, cash: 872 })
  expect(activity('fee', 'dividend', { quantity: 0, amount: -8.72 })).toMatchObject({ kind: 'dividend', cash: 872 })
  expect(activity('buy', 'dividend reinvestment')).toMatchObject({ kind: 'reinvest', cash: -5000 })
  expect(activity('fee', 'management fee', { quantity: 0, amount: 3 })).toMatchObject({ kind: 'fee', cash: -300 })
})

test('contributions, transfers and corporate actions do not invent cash', () => {
  expect(activity('buy', 'contribution')).toMatchObject({ kind: 'contribution', quantity: '2', cash: 0, costBasis: 5000 })
  expect(activity('cash', 'contribution', { quantity: 0, amount: -50, security_id: null })).toMatchObject({ kind: 'contribution', cash: 5000 })
  expect(activity('transfer', 'transfer')).toMatchObject({ kind: 'transfer-in', cash: 0 })
  expect(activity('transfer', 'transfer', { quantity: -2 })).toMatchObject({ kind: 'transfer-out', cash: 0 })
  expect(activity('transfer', 'transfer', { security_id: 'usd', quantity: 50, amount: -50 })).toMatchObject({ kind: 'transfer-in', cash: 5000 })
  expect(activity('sell', 'distribution', { quantity: -2, amount: -50 })).toMatchObject({ kind: 'distribution', cash: undefined, confidence: 0.5 })
  expect(activity('transfer', 'split', { amount: 0 })).toMatchObject({ kind: 'split', confidence: 0.5 })
  for (const [type, subtype] of [['cash', 'tax'], ['transfer', 'exercise'], [null, null]] as const) expect(activity(type, subtype).confidence).toBeLessThan(1)
  expect(activity('buy', 'buy', { amount: null })).toMatchObject({ cash: undefined, confidence: 0.7 })
})

test('settlement date is claimed only when a trade date is known', () => {
  expect(activity('buy', 'buy')).toMatchObject({ date: '2026-12-03', settlementDate: undefined })
  expect(activity('buy', 'buy', { transaction_datetime: '2026-12-01T00:00:00Z' })).toMatchObject({ date: '2026-12-01', settlementDate: '2026-12-03' })
})

test('split positions are added up, and one unknown cost makes the total unknown', () => {
  const holding = (more: object) => ({ account_id: 'a', security_id: 's', quantity: 0.1, institution_price: 10, institution_value: 1, cost_basis: 0.9, vested_value: 1, iso_currency_code: 'USD', ...more })
  const both = map({ securities, holdings: [holding({}), holding({ quantity: 0.2, institution_value: 2, cost_basis: 1.8, vested_value: 0.5 })] })
  expect(both.holdings).toMatchObject([{ quantity: '0.3', price: '10', value: 300, costBasis: 270 }])
  expect(both.retirement).toMatchObject([{ account: 'a', vestedBalance: 150 }])

  const partial = map({ securities, holdings: [holding({}), holding({ cost_basis: null, vested_value: null })] })
  expect(partial.holdings[0].costBasis).toBeUndefined()
  expect(partial.retirement).toEqual([])
  expect(partial.warnings.join()).toMatch(/Vesting/)
  expect(map({ securities: [], holdings: [holding({})] }).errors).toHaveLength(1)
})

test('a token from an earlier version is deleted, never sent, and the user is told to pair again', async () => {
  const saved = new Map([['ledgerly.plaid-service', '{"url":"http://localhost:50000","token":"secret"}']])
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) }
  const asked: string[] = []
  const client = createClient({ storage, fetch: async (url) => (asked.push(String(url)), Response.json({})) })
  expect(saved.get('ledgerly.plaid-service')).not.toContain('secret')
  expect([client.paired(), client.outdated(), client.url()]).toEqual([false, true, 'http://127.0.0.1:50000'])
  await expect(client.request('GET', '/v1/status')).rejects.toMatchObject({ code: 'not-configured' })
  expect(asked).toEqual([])
})

test('the direction of shares survives where the kind does not say it', () => {
  const at = (type: string, subtype: string, quantity: number) => activity(type, subtype, { quantity, amount: 0 })
  expect(at('transfer', 'merger', -50)).toMatchObject({ kind: 'merger', quantity: '50', direction: 'out' })
  expect(at('transfer', 'merger', -50).confidence).toBeUndefined()
  expect(at('transfer', 'merger', 25)).toMatchObject({ kind: 'merger', quantity: '25', direction: 'in' })
  expect(at('transfer', 'split', -45)).toMatchObject({ kind: 'split', direction: 'out' })
  // The kind says one thing and the sign another.
  for (const [type, subtype, quantity] of [['transfer', 'spin off', -4], ['cash', 'deposit', -4], ['cash', 'withdrawal', 4], ['buy', 'buy', -4], ['buy', 'contribution', -4], ['sell', 'distribution', 4]] as const) expect(at(type, subtype, quantity).confidence, subtype).toBeLessThan(1)
  expect(at('transfer', 'merger', 0).confidence).toBeLessThan(1)
})

test('activity is called complete only for accounts of which everything could be read', () => {
  const inv = (id: string) => ({ ...account('investment', 'brokerage', {}), account_id: id })
  const row = (more: object = {}) => ({ investment_transaction_id: 'i', account_id: 'a', security_id: 's', date: '2026-12-03', name: 'N', quantity: 2, amount: 50, price: 25, fees: 0, type: 'buy', subtype: 'buy', ...more })
  const from = (p: Payload) => map({ accounts: [inv('a'), inv('b'), { ...account('depository', 'checking', {}), account_id: 'c' }], securities, holdings: [], investmentsFrom: '2024-12-27', ...p }).activityFrom
  expect(from({})).toEqual([{ account: 'a', date: '2024-12-27' }, { account: 'b', date: '2024-12-27' }])
  expect(from({ investmentTransactions: [row({ date: 'x' })] })).toEqual([{ account: 'b', date: '2024-12-27' }])
  expect(from({ holdings: [{ account_id: 'b', security_id: 'unknown', quantity: 1 }] })).toEqual([{ account: 'a', date: '2024-12-27' }])
  for (const p of [{ investmentTransactions: ['junk'] }, { holdings: undefined }, { investmentsFrom: undefined }, { investmentsFrom: 'soon' }]) expect(from(p)).toBeUndefined()
})
