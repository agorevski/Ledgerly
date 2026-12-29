import { Decimal } from 'decimal.js'
import type { AccountKind, ActivityKind, Cents, ISODate, Security } from '@/core/types'
import { fromDate } from '@/core/dates'
import type { Notice } from '../../../../server/src/contract.ts'
import {
  emptyBatch, type SourceAccountInfo, type SourceActivity, type SourceBatch, type SourceHolding, type SourceSecurity, type SourceTransaction,
} from '@/integrations/core'

/**
 * Turns Plaid records into canonical ones. Nothing outside this file knows Plaid's names or signs.
 * Plaid counts money leaving an account as positive, for bank and investment records alike. Ledgerly is the opposite.
 */

type Row = Record<string, unknown>
export interface Payload {
  accounts?: unknown
  updatedAt?: { transactions?: string; investments?: string }
  transactions?: unknown
  removed?: unknown
  holdings?: unknown
  securities?: unknown
  investmentTransactions?: unknown
  investmentsFrom?: unknown
  notices?: unknown
  checkpoint?: unknown
}

class BadRow extends Error {}
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)
const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const required = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new BadRow(`Missing or invalid ${what}.`)
  return v
}

/** Own copy, so the precision needed here does not change other users of the library. */
const Exact = Decimal.clone({ precision: 60 })
/** The service sends numbers a float cannot hold as text, so both forms are exact. */
const decimal = (v: unknown): Decimal | undefined => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^-?\d{1,30}(\.\d{1,30})?(e[+-]?\d{1,3})?$/i.test(v))) return undefined
  const d = new Exact(v)
  return d.isFinite() ? d : undefined
}
const plain = (d: Decimal | undefined) => d?.toFixed()

const cents = (v: unknown, what: string, warnings?: string[]): Cents | undefined => {
  const d = decimal(v)?.times(100)
  if (!d) return undefined
  const whole = d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  if (!whole.eq(d)) warnings?.push(`The ${what} had fractions of a cent and was rounded.`)
  if (whole.abs().gt(Number.MAX_SAFE_INTEGER)) throw new BadRow(`The ${what} is too large.`)
  return whole.toNumber() || 0
}
const negate = (c: Cents | undefined) => (c === undefined ? undefined : -c || 0)

const date = (v: unknown): ISODate | undefined => {
  const s = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v : undefined
  return s && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : undefined
}
/** Midnight UTC means the source gave only a date. Any other time is a moment, shown as the local day. */
const dayOf = (v: unknown): ISODate | undefined => {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return undefined
  return /T00:00:00(\.0+)?(Z|\+00:00)$/.test(v) ? date(v.slice(0, 10)) : fromDate(new Date(v))
}

const currency = (row: Row) => text(row.iso_currency_code, 10) ?? text(row.unofficial_currency_code, 20)
/** Coins and points do not have cents, so forcing them into cents would lose value. */
const needsCents = (row: Row) => {
  if (text(row.unofficial_currency_code)) throw new BadRow(`Amounts in ${text(row.unofficial_currency_code, 20)} cannot be stored in cents.`)
}

const savings = new Set(['savings', 'money market', 'cd', 'hsa', 'gic', 'cash isa'])
const kindOf = (a: Row): AccountKind | undefined => {
  switch (a.type) {
    case 'depository': return savings.has(String(a.subtype)) ? 'savings' : 'checking'
    case 'credit': return 'credit'
    case 'loan': return 'loan'
    case 'investment': case 'brokerage': return 'investment'
    default: return undefined
  }
}
const retirementSubtypes = new Set([
  '401a', '401k', '403B', '457b', 'ira', 'keogh', 'pension', 'profit sharing plan', 'retirement', 'roth', 'roth 401k', 'roth 403B', 'roth 457b',
  'roth pension', 'roth profit sharing plan', 'roth thrift savings plan', 'sarsep', 'sep ira', 'simple ira', 'thrift savings plan',
])
export const isRetirement = (account: unknown) => isRow(account) && kindOf(account) === 'investment' && retirementSubtypes.has(String(account.subtype))

/** Plaid reports debt as a positive balance; Ledgerly stores it as negative. */
const mapAccount = (a: Row, institution?: string): SourceAccountInfo => {
  const kind = kindOf(a)
  const b = isRow(a.balances) ? a.balances : {}
  const official = !text(b.unofficial_currency_code)
  const debt = kind === 'credit' || kind === 'loan'
  const current = official ? cents(b.current, 'balance') : undefined
  return {
    externalId: required(text(a.account_id), 'account id'),
    name: text(a.name, 200) ?? text(a.official_name, 200) ?? 'Account',
    mask: text(a.mask, 10), kind, currency: currency(b),
    institution: institution ? { name: institution, kind: kind === 'credit' ? 'card' : kind === 'investment' ? (isRetirement(a) ? 'retirement' : 'brokerage') : kind ? 'bank' : 'other' } : undefined,
    balance: debt ? negate(current) : current,
    available: official ? cents(b.available, 'available balance') : undefined,
    creditLimit: kind === 'credit' && official ? cents(b.limit, 'credit limit') : undefined,
  }
}
export const mapAccounts = (accounts: unknown, institution?: string): SourceAccountInfo[] =>
  rows(accounts).filter(isRow).map((a) => mapAccount(a, institution))

const sentence = (s: string) => {
  const t = s.toLowerCase().replace(/_/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}
/** "FOOD_AND_DRINK" and "FOOD_AND_DRINK_COFFEE" become "Food and drink: Coffee". */
const category = (v: unknown) => {
  if (!isRow(v)) return undefined
  const primary = text(v.primary, 100)
  if (!primary) return undefined
  const detailed = text(v.detailed, 150)
  const rest = detailed?.startsWith(`${primary}_`) ? detailed.slice(primary.length + 1) : undefined
  return rest ? `${sentence(primary)}: ${sentence(rest)}` : sentence(primary)
}

const mapTransaction = (t: Row): SourceTransaction => {
  needsCents(t)
  const warnings: string[] = []
  const amount = required(negate(cents(t.amount, 'amount', warnings)), 'amount')
  const name = text(t.name)
  return {
    account: required(text(t.account_id), 'account'),
    externalId: required(text(t.transaction_id), 'transaction id'),
    date: required(date(t.date), 'date'),
    authorizedDate: date(t.authorized_date),
    amount, currency: currency(t),
    description: text(t.original_description) ?? name ?? text(t.merchant_name) ?? 'No description',
    merchant: text(t.merchant_name),
    category: category(t.personal_finance_category),
    pending: t.pending === true,
    replaces: text(t.pending_transaction_id),
    checkNumber: text(t.check_number, 50),
    original: t,
    ...(warnings.length && { warnings }),
  }
}

const securityKinds: Record<string, Security['kind']> = {
  equity: 'stock', etf: 'etf', 'mutual fund': 'mutual-fund', 'fixed income': 'bond', cash: 'cash', cryptocurrency: 'crypto', loan: 'other', other: 'other',
}
const mapSecurity = (s: Row): SourceSecurity => ({
  externalId: text(s.security_id),
  symbol: text(s.ticker_symbol, 40), cusip: text(s.cusip, 20), isin: text(s.isin, 20),
  name: text(s.name, 200) ?? text(s.ticker_symbol, 40) ?? 'Unnamed security',
  kind: s.type === 'derivative' ? (s.option_contract || s.subtype === 'option' ? 'option' : 'other') : securityKinds[String(s.type)],
  currency: currency(s),
})

/** Adds values, or gives undefined if any is unknown: a partial total would look like the whole. */
const total = (items: Row[], field: string) =>
  items.reduce<Decimal | undefined>((sum, item) => {
    const d = decimal(item[field])
    return sum && d ? sum.plus(d) : undefined
  }, new Exact(0))

/** One position can arrive in several rows, for example per contribution source. Plaid says to add them up. */
const mapHolding = (items: Row[], security: SourceSecurity, asOf: ISODate): SourceHolding => {
  const [first] = items
  needsCents(first)
  const warnings: string[] = []
  const costBasis = cents(total(items, 'cost_basis')?.toFixed(), 'cost basis', warnings)
  if (costBasis === undefined) warnings.push('The institution did not report a cost basis.')
  const prices = new Set(items.map((i) => plain(decimal(i.institution_price))))
  return {
    account: required(text(first.account_id), 'account'),
    security, date: asOf,
    quantity: required(plain(total(items, 'quantity')), 'quantity'),
    price: prices.size === 1 ? [...prices][0] : undefined,
    value: cents(total(items, 'institution_value')?.toFixed(), 'market value', warnings),
    costBasis,
    original: items.length === 1 ? first : items,
    ...(warnings.length && { warnings }),
  }
}

const bySubtype: Record<string, ActivityKind> = {
  dividend: 'dividend', 'qualified dividend': 'dividend', 'non-qualified dividend': 'dividend',
  interest: 'interest', 'interest receivable': 'interest',
  'dividend reinvestment': 'reinvest', 'interest reinvestment': 'reinvest',
  'long-term capital gain reinvestment': 'reinvest', 'short-term capital gain reinvestment': 'reinvest',
  contribution: 'contribution', distribution: 'distribution', deposit: 'transfer-in', withdrawal: 'transfer-out',
  'account fee': 'fee', 'legal fee': 'fee', 'management fee': 'fee', 'margin expense': 'fee', 'miscellaneous fee': 'fee', 'transfer fee': 'fee', 'trust fee': 'fee',
  split: 'split', merger: 'merger', 'spin off': 'spin-off', 'return of principal': 'return-of-capital',
}
const otherSubtypes = new Set([
  'tax', 'tax withheld', 'non-resident tax', 'long-term capital gain', 'short-term capital gain', 'unqualified gain', 'pending credit', 'pending debit',
  'adjustment', 'assignment', 'exercise', 'expire', 'request', 'trade', 'stock distribution',
])

const activityKind = (t: Row, quantity: Decimal | undefined, amount: Decimal | undefined): ActivityKind => {
  const subtype = String(t.subtype)
  if (t.type === 'transfer' && (subtype === 'transfer' || subtype === 'send')) {
    // Units show direction when present; otherwise cash does, where negative is money coming in.
    if (quantity && !quantity.isZero()) return quantity.isPositive() ? 'transfer-in' : 'transfer-out'
    if (amount && !amount.isZero()) return amount.isNegative() ? 'transfer-in' : 'transfer-out'
    return 'other'
  }
  const known = bySubtype[subtype]
  if (known) return known
  if (t.type === 'buy') return 'buy'
  if (t.type === 'sell') return 'sell'
  return t.type === 'fee' && !otherSubtypes.has(subtype) ? 'fee' : 'other'
}

const mapActivity = (t: Row, securities: Map<string, SourceSecurity>): SourceActivity => {
  needsCents(t)
  const warnings: string[] = []
  let confidence: number | undefined
  const doubt = (level: number, warning: string) => {
    confidence = Math.min(confidence ?? 1, level)
    warnings.push(warning)
  }
  const quantity = decimal(t.quantity)
  const amount = decimal(t.amount)
  const kind = activityKind(t, quantity, amount)
  const id = text(t.security_id)
  const security = id ? securities.get(id) : undefined
  if (id && !security) doubt(0.5, 'The source did not describe this security.')

  let cash = negate(cents(t.amount, 'amount', warnings))
  let costBasis: Cents | undefined
  const units = !!quantity && !quantity.isZero() && security?.kind !== 'cash'
  if (cash === undefined) doubt(0.7, 'The institution did not report the amount.')
  if (t.type === 'buy' && kind === 'contribution') {
    // Documented as a cash contribution and a purchase at once, so the account's cash does not change.
    costBasis = cash === undefined ? undefined : negate(cash)
    cash = 0
    warnings.push('Contributed money was invested directly.')
  } else if (t.type === 'sell' && kind === 'distribution' && cash !== undefined) {
    cash = undefined
    doubt(0.5, 'Units were sold for a withdrawal. The source does not say whether the money stayed in the account.')
  } else if (units && t.type === 'transfer' && cash) {
    cash = kind === 'transfer-in' || kind === 'transfer-out' || kind === 'split' ? 0 : undefined
    if (cash === undefined) doubt(0.5, 'The source reports a value but does not say whether cash moved.')
  }
  // Units are positive when they arrive and negative when they leave. The kind says the same for most, but not for these.
  const direction = units && (kind === 'merger' || kind === 'spin-off' || kind === 'split') ? quantity.isNegative() ? 'out' as const : 'in' as const : undefined
  const arriving = kind === 'buy' || kind === 'reinvest' || kind === 'transfer-in' || kind === 'contribution' || kind === 'spin-off'
  const leaving = kind === 'transfer-out' || kind === 'distribution'
  if (units && (quantity.isNegative() ? arriving : leaving)) doubt(0.5, 'The kind of activity and the direction of the shares do not agree.')
  if (kind === 'merger' && security && !units) doubt(0.5, 'The source did not say how many shares this merger moved.')
  if (kind === 'split') doubt(0.5, 'The source did not give the split ratio.')
  if (kind === 'other') doubt(0.6, `This activity has no direct equivalent${t.subtype || t.type ? ` (${text(t.type, 40) ?? 'unknown'}, ${text(t.subtype, 60) ?? 'no detail'})` : ''}.`)
  if (String(t.subtype).startsWith('pending ')) doubt(0.5, 'This cash movement is still pending.')

  const posted = required(date(t.date), 'date')
  const traded = dayOf(t.transaction_datetime)
  return {
    account: required(text(t.account_id), 'account'),
    externalId: required(text(t.investment_transaction_id), 'transaction id'),
    security, kind,
    date: traded ?? posted,
    // Plaid's date is "typically" the settlement date, so it is only called that when a separate trade date exists.
    settlementDate: traded ? posted : undefined,
    quantity: quantity && !quantity.isZero() ? plain(quantity.abs()) : undefined, direction,
    price: plain(decimal(t.price)),
    fee: cents(t.fees, 'fee', warnings),
    cash, costBasis,
    description: text(t.name) ?? 'No description',
    original: t,
    ...(warnings.length && { warnings }), ...(confidence !== undefined && { confidence }),
  }
}

const notices: Record<Notice, string> = {
  'transactions-not-ready': 'Transactions are still being collected from the institution. Synchronise again in a few minutes.',
  'transactions-history-pending': 'Recent transactions have arrived. Older history is still being collected and will follow in a later synchronisation.',
  'transactions-unavailable': 'The institution did not share transactions for this connection.',
  'investments-not-ready': 'Investment data is still being collected from the institution. Synchronise again in a few minutes.',
  'investments-history-pending': 'Older investment history can take a few days to arrive. It is checked again on each synchronisation.',
  'investments-unavailable': 'The institution did not share investment data for this connection.',
}

/** Bad rows are reported in `errors` with their original values. One bad row never stops the rest. */
export const mapPayload = (data: Payload, institution: string | undefined, now: Date): SourceBatch => {
  const batch = emptyBatch()
  const collect = <T>(list: unknown, into: T[], map: (row: Row) => T) => {
    for (const row of rows(list)) {
      try {
        if (!isRow(row)) throw new BadRow('Unexpected record.')
        into.push(map(row))
      } catch (e) {
        batch.errors.push({ message: e instanceof BadRow ? e.message : 'This record could not be read.', original: row })
      }
    }
  }

  const today = fromDate(now)
  const updated = data.updatedAt
  collect(data.accounts, batch.accounts, (a) => mapAccount(a, institution))
  for (const a of rows(data.accounts).filter(isRow)) {
    const info = batch.accounts.find((x) => x.externalId === a.account_id)
    if (!info) continue
    if (isRow(a.balances) && text(a.balances.unofficial_currency_code))
      batch.errors.push({ message: `The balance of ${info.name} is in ${currency(a.balances)}, which cannot be stored in cents.`, original: a.balances })
    if (info.balance === undefined) continue
    const seen = isRow(a.balances) ? dayOf(a.balances.last_updated_datetime) : undefined
    batch.balances.push({
      account: info.externalId, role: 'current', balance: info.balance, available: info.available, currency: info.currency,
      date: seen ?? dayOf(info.kind === 'investment' ? updated?.investments : updated?.transactions) ?? today, original: a.balances,
    })
  }

  collect(data.transactions, batch.transactions, mapTransaction)
  batch.removed = rows(data.removed).filter((id): id is string => typeof id === 'string')

  const securities = new Map<string, SourceSecurity>()
  for (const s of rows(data.securities).filter(isRow)) if (text(s.security_id)) securities.set(s.security_id as string, mapSecurity(s))
  const readBefore = batch.errors.length
  collect(data.investmentTransactions, batch.activities, (t) => mapActivity(t, securities))

  const heldOn = dayOf(updated?.investments) ?? today
  const positions = new Map<string, Row[]>()
  const held = new Map<string, Row[]>()
  collect(data.holdings, [] as Row[], (h) => {
    const account = required(text(h.account_id), 'account')
    const key = JSON.stringify([account, required(text(h.security_id), 'security'), currency(h)])
    positions.set(key, [...(positions.get(key) ?? []), h])
    held.set(account, [...(held.get(account) ?? []), h])
    return h
  })
  for (const items of positions.values()) {
    try {
      const security = securities.get(items[0].security_id as string)
      batch.holdings.push(mapHolding(items, required(security, 'security details'), heldOn))
    } catch (e) {
      batch.errors.push({ message: e instanceof BadRow ? e.message : 'This holding could not be read.', original: items })
    }
  }
  // A record that could not be read leaves a gap in its account, or in any of them when it does not say which.
  const from = date(data.investmentsFrom)
  const gaps = batch.errors.slice(readBefore).flatMap(({ original }) => (Array.isArray(original) ? original : [original])).map((row) => (isRow(row) ? text(row.account_id) : undefined))
  if (from && Array.isArray(data.holdings) && !gaps.includes(undefined))
    batch.activityFrom = batch.accounts.filter((a) => a.kind === 'investment' && !gaps.includes(a.externalId)).map((a) => ({ account: a.externalId, date: from }))

  for (const [account, items] of held) {
    const reported = items.filter((h) => decimal(h.vested_value))
    if (!reported.length) continue
    if (reported.length < items.length) {
      batch.warnings.push('Vesting was reported for only some holdings of an account, so no vested balance was recorded.')
      continue
    }
    const warnings: string[] = []
    batch.retirement.push({
      account, asOf: heldOn, vestedBalance: cents(total(items, 'vested_value')?.toFixed(), 'vested balance', warnings),
      original: items, ...(warnings.length && { warnings }),
    })
  }

  for (const n of rows(data.notices)) {
    if (typeof n !== 'string' || !Object.hasOwn(notices, n)) continue
    batch.warnings.push(notices[n as Notice])
    if (/-(not-ready|history-pending)$/.test(n)) batch.moreExpected = true
  }
  if (typeof data.checkpoint === 'string') batch.checkpoint = data.checkpoint
  return batch
}
