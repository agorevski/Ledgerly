import type { Cents } from '@/core/types'
import { parseDate } from './dates'
import type { SourceAccountInfo } from '../core/types'
import { Doubts } from '../core/doubts'
import { emptyFileBatch } from './apply'
import { checkCells, checkRows, ImportError } from './errors'
import type { Limits } from './errors'
import { isZero, parseNumber, toCents } from '../core/numbers'
import { countOf } from './text'
import type { FileBatch } from './types'

/**
 * The documented import format. JSON_IMPORT.md explains it, and `jsonSchema()` turns this table into a
 * JSON Schema, so the documentation, the schema and the checks below cannot drift apart.
 */
type Kind = { items: Shape } | 'years' | 'text' | 'date' | 'money' | 'decimal' | 'ratio' | 'boolean' | 'currency' | readonly string[]
interface Prop { kind: Kind; required?: true; about: string }
interface Shape { [field: string]: Prop }

export const JSON_FORMAT = 'ledgerly-import'
export const JSON_VERSION = 1
const ACCOUNT: Prop = { kind: 'text', required: true, about: 'The id of an entry in accounts.' }
const ID: Prop = { kind: 'text', about: 'Stable id from the source. Used to recognise the record again.' }
const DATE: Prop = { kind: 'date', required: true, about: 'YYYY-MM-DD.' }
const CONTRIBUTIONS = ['employee-traditional', 'employee-roth', 'after-tax', 'employer-match', 'employer-other', 'rollover'] as const
const SECURITY: Shape = {
  symbol: { kind: 'text', about: 'Ticker.' }, cusip: { kind: 'text', about: 'CUSIP.' }, isin: { kind: 'text', about: 'ISIN.' }, securityName: { kind: 'text', about: 'Full name.' },
  securityKind: { kind: ['stock', 'etf', 'mutual-fund', 'bond', 'cash', 'crypto', 'option', 'other'], about: 'Type of security.' },
  securityCurrency: { kind: 'currency', about: 'Currency the security is priced in.' },
  assetClass: { kind: ['us-stock', 'intl-stock', 'bond', 'crypto', 'cash', 'real-estate', 'other'], about: 'Asset class.' },
}
export const JSON_SHAPES = {
  accounts: {
    id: { kind: 'text', required: true, about: 'Your id for the account. Keep it the same in every file.' }, name: { kind: 'text', required: true, about: 'Shown to the user.' },
    kind: { kind: ['checking', 'savings', 'cash', 'credit', 'investment', 'loan', 'asset'], about: 'Account type.' }, mask: { kind: 'text', about: 'Last digits.' },
    currency: { kind: 'currency', about: 'Three-letter code.' }, owner: { kind: 'text', about: 'Account owner.' }, institution: { kind: 'text', about: 'Institution name.' },
    balance: { kind: 'money', about: 'Current balance. Negative when money is owed.' }, available: { kind: 'money', about: 'Available balance.' }, creditLimit: { kind: 'money', about: 'Credit limit.' },
  },
  transactions: {
    account: ACCOUNT, id: ID, date: DATE, amount: { kind: 'money', required: true, about: 'Negative is money out of the account.' }, description: { kind: 'text', required: true, about: 'As the bank states it.' },
    authorizedDate: { kind: 'date', about: 'When the purchase was made.' }, currency: { kind: 'currency', about: 'When it differs from the account.' }, merchant: { kind: 'text', about: 'Merchant name.' },
    category: { kind: 'text', about: 'Category name.' }, memo: { kind: 'text', about: 'Extra text.' }, checkNumber: { kind: 'text', about: 'Check number.' },
    pending: { kind: 'boolean', about: 'Not posted yet.' }, replaces: { kind: 'text', about: 'Id of the pending transaction this one replaces.' }, transferAccount: { kind: 'text', about: 'Account on the other side of a transfer.' },
  },
  activities: {
    account: ACCOUNT, id: ID, date: DATE,
    kind: { kind: ['buy', 'sell', 'dividend', 'interest', 'reinvest', 'transfer-in', 'transfer-out', 'contribution', 'distribution', 'fee', 'split', 'merger', 'spin-off', 'return-of-capital', 'other'], required: true, about: 'What happened.' },
    ...SECURITY, settlementDate: { kind: 'date', about: 'Settlement date.' }, quantity: { kind: 'decimal', about: 'Shares. Always positive; kind gives the direction.' },
    direction: { kind: ['in', 'out'], about: 'Mergers, spin-offs and splits without a ratio: whether the shares arrived or left.' },
    price: { kind: 'decimal', about: 'Per share, in currency units.' }, fee: { kind: 'money', about: 'Commission and fees, positive.' }, cash: { kind: 'money', about: 'Signed effect on the cash in the account.' },
    ratio: { kind: 'decimal', about: 'Splits: new shares per old share.' }, costBasis: { kind: 'money', about: 'Cost of shares that arrived without a purchase.' },
    contribution: { kind: CONTRIBUTIONS, about: 'Who contributed.' },
    currency: { kind: 'currency', about: 'Currency of cash, fee and price, when it differs from the account.' }, multiplier: { kind: 'decimal', about: 'Options: shares per contract. The quantity counts contracts.' },
    capitalGain: { kind: ['short', 'long', 'unspecified'], about: 'Set on capital gain distributions.' }, description: { kind: 'text', about: 'As the source states it.' },
  },
  holdings: {
    account: ACCOUNT, id: ID, date: DATE, ...SECURITY, quantity: { kind: 'decimal', about: 'Shares held. Leave out when only the value is known.' }, price: { kind: 'decimal', about: 'Per share.' },
    value: { kind: 'money', about: 'Market value.' }, costBasis: { kind: 'money', about: 'Total cost. Leave out when unknown.' },
  },
  balances: {
    account: ACCOUNT, id: ID, date: DATE, balance: { kind: 'money', required: true, about: 'Negative when money is owed.' }, available: { kind: 'money', about: 'Available balance.' },
    currency: { kind: 'currency', about: 'Three-letter code.' }, role: { kind: ['opening', 'closing', 'current'], required: true, about: 'Which balance this is.' },
  },
  retirement: {
    account: ACCOUNT, id: ID, asOf: DATE, vestedBalance: { kind: 'money', about: 'Vested balance.' }, vestedRatio: { kind: 'ratio', about: 'Vested share from 0 to 1. Write 80 percent as 0.8.' },
    vestingSchedule: { kind: { items: { years: { kind: 'years', required: true, about: 'Years of service.' }, ratio: { kind: 'ratio', required: true, about: 'Vested share after those years.' } } }, about: 'Steps of the plan.' },
    matchFormula: { kind: 'text', about: 'How the employer matches, in words.' },
    sources: { kind: { items: { source: { kind: CONTRIBUTIONS, required: true, about: 'Who contributed.' }, balance: { kind: 'money', required: true, about: 'Balance from that source.' } } }, about: 'Balance per contribution source.' },
  },
  securities: { ...SECURITY },
  prices: { date: DATE, ...SECURITY, price: { kind: 'decimal', required: true, about: 'Per share.' } },
} satisfies Record<string, Shape>
type ListName = keyof typeof JSON_SHAPES
const LISTS = Object.keys(JSON_SHAPES) as ListName[]

const NUMBER = '^-?\\d+(\\.\\d+)?$'
/** A JSON Schema (2020-12) for the format. */
export const jsonSchema = () => {
  const type = (kind: Kind): object => typeof kind === 'object' && 'items' in kind ? list(kind.items) : kind === 'years' ? { type: 'number', minimum: 0 } : kind === 'text' ? { type: 'string', maxLength: 2000 } : kind === 'date' ? { type: 'string', format: 'date' } : kind === 'boolean' ? { type: 'boolean' }
    : kind === 'currency' ? { type: 'string', pattern: '^[A-Z]{3}$' } : typeof kind === 'string' ? { type: ['string', 'number'], pattern: NUMBER } : { enum: kind }
  const list = (shape: Shape): object => ({
    type: 'array',
    items: {
      type: 'object', required: Object.entries(shape).filter(([, p]) => p.required).map(([k]) => k),
      properties: Object.fromEntries(Object.entries(shape).map(([k, p]) => [k, { ...type(p.kind), description: p.about }])),
    },
  })
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Ledgerly import', type: 'object', required: ['format', 'version', 'accounts'],
    properties: { format: { const: JSON_FORMAT }, version: { const: JSON_VERSION }, ...Object.fromEntries(LISTS.map((k) => [k, list(JSON_SHAPES[k])])) },
  }
}

type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Bad records are reported by their path, such as "transactions[3].amount", and the rest are kept. */
export const readJson = (text: string, file: string, limits: Limits): FileBatch => {
  checkCells(countOf(text, '{['), limits.cells)
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new ImportError('malformed', 'The file is not valid JSON.')
  }
  if (!isRow(data) || data.format !== JSON_FORMAT) throw new ImportError('unsupported', `This JSON file is not in the import format. It must start with "format": "${JSON_FORMAT}".`)
  if (data.version !== JSON_VERSION) throw new ImportError('unsupported', `Version ${String(data.version).slice(0, 20)} of the import format is not supported. This app reads version ${JSON_VERSION}.`)
  const batch = emptyFileBatch()
  const unknown = Object.keys(data).filter((k) => !['format', 'version', '$schema', ...LISTS].includes(k))
  if (unknown.length) batch.warnings.push(`Unknown sections were ignored: ${unknown.slice(0, 10).map((k) => k.slice(0, 40)).join(', ')}.`)
  let records = 0

  const fields = (path: string, value: Row, shape: Shape, problems: string[], warnings: string[]): Record<string, unknown> => {
    const v: Record<string, unknown> = {}
    for (const [key, { kind, required }] of Object.entries(shape)) {
      const raw = Object.hasOwn(value, key) ? value[key] : undefined
      if (raw === undefined || raw === null || raw === '') { if (required) problems.push(`${path}.${key} is missing`); continue }
      const wrong = (what: string) => { problems.push(`${path}.${key} must be ${what}`) }
      if (typeof kind === 'object' && 'items' in kind) {
        if (!Array.isArray(raw) || raw.length > 100) { wrong('a list of at most 100 entries'); continue }
        v[key] = raw.map((item, i) => {
          if (isRow(item)) return fields(`${path}.${key}[${i}]`, item, kind.items, problems, warnings)
          problems.push(`${path}.${key}[${i}] is not an object`)
          return {}
        })
      } else if (typeof kind === 'object') { if (kind.includes(raw as string)) v[key] = raw; else wrong(`one of ${kind.join(', ')}`) }
      else if (kind === 'text') { if (typeof raw === 'string' && raw.length <= 2000) v[key] = raw; else wrong('text of at most 2000 characters') }
      else if (kind === 'boolean') { if (typeof raw === 'boolean') v[key] = raw; else wrong('true or false') }
      else if (kind === 'years') { if (typeof raw === 'number' && raw >= 0 && raw <= 100) v[key] = raw; else wrong('a number of years') }
      else if (kind === 'date') { if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && parseDate(raw, 'ymd')) v[key] = raw; else wrong('a date such as 2026-01-31') }
      else if (kind === 'currency') { if (typeof raw === 'string' && /^[A-Z]{3}$/.test(raw)) v[key] = raw; else wrong('a three-letter currency code') }
      else {
        const s = typeof raw === 'number' ? String(raw) : raw
        const n = typeof s === 'string' && /^-?\d+(\.\d+)?$/.test(s) ? parseNumber(s) : null
        if (n === null) wrong('a number such as "-12.34"')
        else if (kind === 'decimal') v[key] = n
        else if (kind === 'ratio') { if (Number(n) >= 0 && Number(n) <= 1) v[key] = n; else wrong('between 0 and 1') }
        else {
          const c = toCents(n)
          if (!c) wrong('a smaller amount')
          else { v[key] = c.cents; if (!c.exact) warnings.push(`${key} ${n} was rounded to whole cents.`) }
        }
      }
    }
    const extra = Object.keys(value).filter((k) => !Object.hasOwn(shape, k))
    if (extra.length) warnings.push(`Unknown fields were kept only in the original data: ${extra.slice(0, 10).map((k) => k.slice(0, 40)).join(', ')}.`)
    return v
  }

  /** Checks one record. Returns its values in internal form, or null after reporting what is wrong. */
  const check = (list: ListName, value: unknown, index: number): { v: Record<string, unknown>; warnings: string[] } | null => {
    const path = `${list}[${index}]`
    const location = { file, row: index + 1 }
    if (!isRow(value)) { batch.errors.push({ message: `${path} is not an object`, original: value, location }); return null }
    const shape: Shape = JSON_SHAPES[list]
    const problems: string[] = []
    const warnings: string[] = []
    const v = fields(path, value, shape, problems, warnings)
    if (v.account !== undefined && !known.has(v.account as string)) problems.push(`${path}.account "${String(v.account).slice(0, 60)}" is not listed in accounts`)
    if (problems.length) { batch.errors.push({ message: problems.join('. '), original: value, location }); return null }
    return { v, warnings }
  }
  const each = (list: ListName, use: (v: Record<string, unknown>, common: { original: unknown; location: { file: string; row: number }; warnings?: string[]; externalId?: string }) => void) => {
    const values = data[list]
    if (values === undefined) return
    if (!Array.isArray(values)) { batch.errors.push({ message: `${list} must be a list` }); return }
    checkRows((records += values.length), limits.rows)
    values.forEach((value, i) => {
      const hit = check(list, value, i)
      if (!hit) return
      const { id, ...v } = hit.v
      use(v, { original: value, location: { file, row: i + 1 }, ...(hit.warnings.length ? { warnings: hit.warnings } : {}), ...(typeof id === 'string' ? { externalId: id } : {}) })
    })
  }
  const known = new Set<string>()

  each('accounts', ({ institution, ...v }, { externalId, warnings }) => {
    if (known.has(externalId!)) { batch.errors.push({ message: `The account id "${externalId!.slice(0, 60)}" is used twice` }); return }
    known.add(externalId!)
    if (warnings) batch.warnings.push(...warnings)
    batch.accounts.push({ ...v, externalId: externalId!, ...(institution ? { institution: { name: institution as string, kind: 'other' } } : {}) } as SourceAccountInfo)
  })
  const securityOf = (v: Record<string, unknown>) => {
    const { symbol, cusip, isin, securityName, securityKind, securityCurrency, assetClass, ...rest } = v
    const name = (securityName ?? symbol ?? cusip ?? isin) as string | undefined
    return { rest, assetClass, security: name ? { name, ...Object.fromEntries(Object.entries({ symbol, cusip, isin, kind: securityKind, currency: securityCurrency, assetClass }).filter(([, x]) => x !== undefined)) } : undefined }
  }
  each('transactions', (v, common) => {
    if (!v.amount) { batch.errors.push({ message: `transactions[${common.location.row - 1}].amount is zero`, original: common.original, location: common.location }); return }
    batch.transactions.push({ ...v, ...common } as (typeof batch.transactions)[number])
  })
  each('activities', (v, common) => {
    const { rest, security } = securityOf(v)
    const doubts = new Doubts()
    if (['buy', 'sell', 'reinvest', 'split'].includes(v.kind as string) && !security) doubts.add('The security is missing.', 0.5)
    if (['buy', 'sell', 'reinvest'].includes(v.kind as string) && (v.quantity === undefined || isZero(v.quantity as string))) doubts.add('The quantity is missing.', 0.5)
    if (v.capitalGain && v.kind !== 'dividend' && v.kind !== 'reinvest') doubts.add('Only dividends and reinvestments can be capital gain distributions.', 0.5)
    if (String(v.quantity ?? '').startsWith('-') || Number(v.fee ?? 0) < (0 as Cents)) {
      batch.errors.push({ message: `activities[${common.location.row - 1}]: quantity and fee must be positive`, original: common.original, location: common.location })
      return
    }
    const warnings = [...(common.warnings ?? []), ...doubts.warnings]
    batch.activities.push({ description: String(v.kind), ...rest, ...common, ...(security ? { security } : {}), ...(warnings.length ? { warnings } : {}), ...(doubts.confidence < 1 ? { confidence: doubts.confidence } : {}) } as (typeof batch.activities)[number])
  })
  each('holdings', (v, common) => {
    const { rest, security, assetClass } = securityOf(v)
    if (!security) { batch.errors.push({ message: `holdings[${common.location.row - 1}] needs a symbol, cusip, isin or securityName`, original: common.original, location: common.location }); return }
    if (v.quantity === undefined && v.value === undefined) { batch.errors.push({ message: `holdings[${common.location.row - 1}] needs a quantity or a value`, original: common.original, location: common.location }); return }
    batch.holdings.push({ ...rest, ...common, security, ...(assetClass ? { assetClass } : {}) } as (typeof batch.holdings)[number])
  })
  each('balances', (v, common) => batch.balances.push({ ...v, ...common } as (typeof batch.balances)[number]))
  each('retirement', (v, common) => {
    if (!['vestedBalance', 'vestedRatio', 'vestingSchedule', 'matchFormula', 'sources'].some((k) => v[k] !== undefined)) { batch.errors.push({ message: `retirement[${common.location.row - 1}] has no plan details`, original: common.original, location: common.location }); return }
    batch.retirement.push({ ...v, ...common } as (typeof batch.retirement)[number])
  })
  each('securities', (v, common) => {
    const { security } = securityOf(v)
    if (security) batch.securities.push(security)
    else batch.errors.push({ message: `securities[${common.location.row - 1}] needs a symbol, cusip, isin or securityName`, original: common.original, location: common.location })
    if (common.warnings) batch.warnings.push(...common.warnings)
  })
  each('prices', (v, common) => {
    const { security } = securityOf(v)
    if (!security || String(v.price).startsWith('-')) batch.errors.push({ message: `prices[${common.location.row - 1}] needs ${security ? 'a positive price' : 'a symbol, cusip, isin or securityName'}`, original: common.original, location: common.location })
    else batch.prices.push({ security, date: v.date as string, price: v.price as string, ...common })
  })
  if (!records) batch.warnings.push('The file contains no records.')
  return batch
}
