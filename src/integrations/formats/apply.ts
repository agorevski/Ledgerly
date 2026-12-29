import type { ActivityKind, Cents, Decimal, ISODate, Security } from '@/core/types'
import { detectDateOrder, parseDate, tidy } from './dates'
import { balancesFollow, balanceSteps } from '../core/balances'
import { Doubts } from '../core/doubts'
import { emptyBatch } from '../core/types'
import type { SourceAccountInfo, SourceActivity, SourceRetirement, SourceSecurity } from '../core/types'
import { actionKey, CASH_SIGN, readAction, readCapitalGain, readContributionSource, readSplit } from './actions'
import { bodyRange, CREDIT_WORD, DEBIT_WORD, splitAsOf } from './analyze'
import { FIELD_LABELS, WIDE_SOURCES } from './fields'
import type { Field } from './fields'
import { abs, checkTotal, currencyOf, Exact, isBlank, isCurrency, isNegative, isZero, parseNumber, toCents } from '../core/numbers'
import type { InstitutionPreset } from './presets'
import { isCusip, isIsin, isOptionSymbol, securityKind } from './securities'
import { cellText, isDateText, tableSignature } from './table'
import type { Table } from './table'
import type { ColumnMapping, FileBatch } from './types'

export interface ApplyContext {
  file: string
  institution?: Pick<InstitutionPreset, 'id' | 'name' | 'kind'>
  account?: { externalId: string; name: string; mask?: string }
  accountKind?: SourceAccountInfo['kind']
}

/** Kinds that can add or remove shares. */
const EITHER_WAY: ActivityKind[] = ['merger', 'spin-off', 'split']
export const NO_QUANTITY = 'The file gives a value but no quantity.'

/** "Account Total" or "Total for January", but not "Total Stock Market Fund". */
const TOTAL = /^(?:[\p{L}&]+[\s-]+){0,3}(?:sub)?totals?\s*:?$|^totals?\s+(?:for|of|value|amount|balance|assets|credits?|debits?)\b/iu

interface CashRow { date: ISODate; /** Undefined when the row does not say how it moved cash. */ amount?: Cents; balance?: Cents; currency?: string; original: unknown; row: number; confidence: number }

/**
 * The latest cash balance at the end of a day, if every printed balance follows from the one before it and the rows in between.
 * Files list days in either direction, and the rows of one day in either direction as well. Undefined when neither
 * reading fits, or when both fit and give different results.
 */
const closingCash = (rows: CashRow[]): CashRow | undefined => {
  if (new Set(rows.map((r) => r.currency)).size > 1) return undefined
  const found = new Map<string, CashRow>()
  for (const order of [rows, [...rows].reverse()]) {
    const list = [...order].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    const follows = balanceSteps(list).every((s) => s.expected === undefined || s.expected === s.at.balance)
    const last = follows && list.findLast((r, i) => r.balance !== undefined && list[i + 1]?.date !== r.date)
    if (last) found.set(`${last.date}|${last.balance}`, last)
  }
  return found.size === 1 ? [...found.values()][0] : undefined
}

export const emptyFileBatch = (): FileBatch => ({ ...emptyBatch(), securities: [], prices: [] })

/** Fixes bond prices quoted per 100 of face value, and reports totals that do not add up. */
export const settlePrice = (quantity: Decimal | undefined, price: Decimal | undefined, total: Cents | undefined, extras: Cents[], doubt: (message: string, confidence?: number) => void, multiplier?: Decimal): Decimal | undefined => {
  if (!quantity || !price || !total || isZero(quantity) || isZero(price)) return price
  const result = checkTotal(multiplier ? new Exact(quantity).times(multiplier).toFixed() : quantity, price, total, extras)
  if (result === 'per-hundred') {
    doubt('The price is quoted per 100 of face value, so it was divided by 100.')
    return new Exact(price).div(100).toFixed()
  }
  if (result === 'contract') doubt('The amount is 100 times quantity times price, as for an option contract. The file does not state the contract size.')
  if (result === 'mismatch') doubt('Quantity times price does not match the amount.', 0.7)
  return price
}

interface Vesting {
  account: string
  asOf: ISODate
  balances: (Cents | undefined)[]
  ratios: (Decimal | undefined)[]
  sources: NonNullable<SourceRetirement['sources']>
  schedule: NonNullable<SourceRetirement['vestingSchedule']>
  formulas: Set<string>
  originals: unknown[]
  row: number
  doubts: Doubts
}
interface RunningRow { date: ISODate; amount: Cents; balance: Cents; account: string; original: unknown; row: number; confidence: number; currency?: string }

/** What all rows of one table share, and what the passes after the rows need. */
interface Sheet {
  table: Table
  mapping: ColumnMapping
  context: ApplyContext
  batch: FileBatch
  names: string[]
  header: string
  base: number
  unsureOrder: boolean
  accounts: Map<string, SourceAccountInfo>
  dates: Map<string, { date: ISODate | null; unclear: boolean }>
  /** Withdrawals are printed as 12.00 or -12.00. If any are positive, a negative one is a reversal. */
  debitsPositive: boolean
  /** Rows describe the plan rather than what happened in it, so a balance column is the balance of a source. */
  describesPlan: boolean
  percentages: boolean
  left: string[]
  repeated: number
  running: RunningRow[]
  cashRows: Map<string, CashRow[]>
  /** Whether the file puts a minus before shares that go out, and the rows that need to know. */
  signs: { negative: boolean; plain: boolean; open: number[] }
  vesting: Map<string, Vesting>
}

const has = (sh: Sheet, f: Field) => sh.mapping.columns[f] !== undefined
const cell = (sh: Sheet, row: string[], f: Field) => { const s = cellText(row, sh.mapping.columns[f]); return isBlank(s) ? '' : s }

const openSheet = (table: Table, mapping: ColumnMapping, context: ApplyContext): Sheet => {
  const range = bodyRange(table, mapping.headerRow)
  const titles = mapping.headerRow >= 0 ? table.rows[mapping.headerRow] ?? [] : []
  const names: string[] = []
  for (let i = 0; i < titles.length; i++) {
    const title = titles[i]?.trim() || `Column ${i + 1}`
    names[i] = names.includes(title) ? `${title} (${i + 1})` : title
  }
  const { columns, category } = mapping
  const body = table.rows.slice(...range)
  const debits = columns.debit !== undefined ? body.map((r) => parseNumber(cellText(r, columns.debit), mapping.decimal)) : []
  const ratioCells = columns.vestedRatio !== undefined ? body.map((r) => cellText(r, columns.vestedRatio)) : []
  const sh: Sheet = {
    table, mapping, context, batch: emptyFileBatch(), names, header: mapping.headerRow >= 0 ? tableSignature(titles) : '',
    base: mapping.unsure?.some((u) => u !== 'date-order') ? 0.5 : 1, unsureOrder: !!mapping.unsure?.includes('date-order'),
    accounts: new Map(), dates: new Map(), debitsPositive: debits.some((v) => v && !isNegative(v) && !isZero(v)), describesPlan: false,
    percentages: ratioCells.some((c) => c.includes('%') || Number(parseNumber(c, mapping.decimal) ?? 0) > 1),
    left: [], repeated: 0, running: [], cashRows: new Map(), signs: { negative: false, plain: false, open: [] }, vesting: new Map(),
  }
  sh.describesPlan = category === 'retirement' && !has(sh, 'amount') && !has(sh, 'action') && !has(sh, 'quantity') && !(Object.keys(WIDE_SOURCES) as Field[]).some((f) => has(sh, f))
  sh.batch.warnings.push(...table.notes)
  return sh
}

const nameOf = (sh: Sheet, i: number) => {
  if (sh.names[i] === undefined) {
    const title = `Column ${i + 1}`
    sh.names[i] = sh.names.includes(title) ? `${title} (${i + 1})` : title
  }
  return sh.names[i]
}

const accountFor = (sh: Sheet, row: string[], currency?: string): string => {
  const { context, mapping: { columns, category } } = sh
  const prefix = context.institution?.id ?? 'file'
  const number = cellText(row, columns.account)
  const name = cellText(row, columns.accountName)
  const own = number || name
  const externalId = own ? `${prefix}:${own}` : context.account?.externalId ?? `${prefix}:${sh.header || 'untitled'}`
  if (!sh.accounts.has(externalId)) {
    const digits = /(\d{2,4})\D*$/.exec(number)?.[1]
    const mask = own ? digits : context.account?.mask
    const kind = context.accountKind ?? (category === 'transactions' || category === 'balances' ? undefined : 'investment')
    sh.accounts.set(externalId, {
      externalId,
      name: name || (own ? (digits ? `${context.institution?.name ?? 'Account'} ••${digits}` : own) : context.account?.name ?? context.file),
      ...(mask ? { mask } : {}), ...(kind ? { kind } : {}),
      ...(context.institution ? { institution: { name: context.institution.name, kind: context.institution.kind } } : {}),
      ...(currency ? { currency } : {}),
    })
  }
  return externalId
}

const readDateCell = (sh: Sheet, raw: string) => {
  let hit = sh.dates.get(raw)
  if (!hit) {
    const [first] = splitAsOf(raw)
    hit = { date: parseDate(first, sh.mapping.dateOrder), unclear: sh.unsureOrder && detectDateOrder([first]).ambiguous }
    sh.dates.set(raw, hit)
  }
  return hit
}

/** Repeated headers, notes and totals printed around the records. */
const leftOut = (sh: Sheet, row: string[]): boolean => {
  const filled = row.filter((c) => c.trim())
  if (sh.header && filled.length > 1 && tableSignature(row) === sh.header) { sh.repeated++; return true }
  const when = cell(sh, row, 'date') || cell(sh, row, 'postedDate') || cell(sh, row, 'asOf')
  if (!(when && isDateText(splitAsOf(when)[0])) && !(sh.mapping.category === 'holdings' && cell(sh, row, 'quantity'))) {
    const lead = TOTAL.test(filled[0].trim())
    if (lead || (filled.length === 1 && !/^[^\p{L}]*\d/u.test(filled[0].trim())) || (filled.length <= 2 && filled[0].trim().length > 60)) {
      sh.left.push(filled.map((c) => c.trim()).join(' ').slice(0, 80))
      return true
    }
  }
  return false
}

/** Reads the cells of one row and collects its doubts. */
const rowReader = (sh: Sheet, row: string[], line: number) => {
  const { mapping, batch } = sh
  const get = (f: Field) => cell(sh, row, f)
  const original = Object.fromEntries(row.map((c, i) => [nameOf(sh, i), c] as const).filter(([, c]) => c !== ''))
  const location = { file: sh.context.file, row: line }
  const reject = (message: string) => { batch.errors.push({ message, original, location }) }
  const doubts = new Doubts(sh.base)

  const needDate = (...fields: Field[]): ISODate | null => {
    const raw = fields.map(get).find(Boolean)
    if (!raw) {
      if (mapping.asOf) return mapping.asOf
      reject('The date is missing')
      return null
    }
    const { date, unclear } = readDateCell(sh, raw)
    if (!date) reject(`"${raw.slice(0, 60)}" is not a valid date`)
    else if (unclear) doubts.add('The day and month of this date could be the other way round.', 0.5)
    return date
  }
  const otherDate = (f: Field): ISODate | undefined => {
    const raw = get(f)
    if (!raw) return undefined
    const { date } = readDateCell(sh, raw)
    if (!date) doubts.add(`${FIELD_LABELS[f]}: "${raw.slice(0, 60)}" is not a valid date.`, 0.8)
    return date ?? undefined
  }
  /** null means the cell is filled but unreadable. */
  const number = (f: Field): Decimal | null | undefined => { const s = get(f); return s ? parseNumber(f === 'vestedRatio' ? s.replace(/\s*%$/, '') : s, mapping.decimal) : undefined }
  const optional = (f: Field): Decimal | undefined => {
    const v = number(f)
    if (v === null) doubts.add(`${FIELD_LABELS[f]}: "${get(f).slice(0, 60)}" is not a valid number.`, 0.5)
    return v ?? undefined
  }
  const cents = (v: Decimal | undefined, f: Field): Cents | undefined => {
    if (v === undefined) return undefined
    const c = toCents(v)
    if (!c) { doubts.add(`${FIELD_LABELS[f]} is too large to be an amount.`, 0.3); return undefined }
    if (!c.exact) doubts.add(`${FIELD_LABELS[f]} was rounded to whole cents.`)
    return c.cents
  }
  const optionalCents = (f: Field) => cents(optional(f), f)
  /** The signed amount as the file states it. A string is the reason it cannot be used. */
  const statedAmount = (): Cents | undefined | { error: string } => {
    if (has(sh, 'debit') || has(sh, 'credit')) {
      const debit = number('debit')
      const credit = number('credit')
      if (debit === null || credit === null) return { error: `"${get(debit === null ? 'debit' : 'credit').slice(0, 60)}" is not a valid amount` }
      if (debit !== undefined || credit !== undefined) {
        if (debit && credit && !isZero(debit) && !isZero(credit)) doubts.add('Both the debit and the credit are filled. The difference was used.', 0.5)
        const out = new Exact(debit ?? 0)
        return cents(new Exact(credit ?? 0).minus(sh.debitsPositive ? out : out.neg()).toFixed(), debit !== undefined ? 'debit' : 'credit')
      }
      if (!has(sh, 'amount')) return undefined
    }
    const v = number('amount')
    if (v === null) return { error: `"${get('amount').slice(0, 60)}" is not a valid amount` }
    return cents(v, 'amount')
  }
  const currencyIn = (...fields: Field[]) => {
    const stated = get('currency').toUpperCase()
    if (stated) {
      if (isCurrency(stated)) return stated
      if (/^[A-Z]{3}$/.test(stated)) return stated
      doubts.add(`"${stated.slice(0, 20)}" is not a currency code.`, 0.8)
    }
    return fields.map((f) => currencyOf(get(f))).find(Boolean) ?? mapping.currency
  }
  const readSecurity = (currency?: string): SourceSecurity | undefined => {
    let symbol = get('symbol').replace(/\*+$/, '').trim()
    let cusip = get('cusip').toUpperCase()
    let isin = get('isin').toUpperCase()
    if (!cusip && isCusip(symbol)) { cusip = symbol; symbol = '' }
    if (!isin && isIsin(symbol)) { isin = symbol; symbol = '' }
    const name = get('security')
    if (!symbol && !cusip && !isin && !name) return undefined
    const type = get('securityType')
    const kind: Security['kind'] | undefined = isOptionSymbol(symbol) ? 'option' : type ? securityKind(type) : undefined
    return {
      name: name || symbol || cusip || isin, ...(symbol ? { symbol } : {}), ...(cusip ? { cusip } : {}), ...(isin ? { isin } : {}),
      ...(kind ? { kind } : {}), ...(currency ? { currency } : {}),
    }
  }
  return { row, get, original, location, reject, doubts, needDate, otherDate, number, optional, cents, optionalCents, statedAmount, currencyIn, readSecurity }
}
type Row = ReturnType<typeof rowReader>

/** Collects vesting figures per account and date. False when the row has none. */
const noteVesting = (sh: Sheet, x: Row, asOf: ISODate, account: string) => {
  const { get, optional, optionalCents, doubts, original, location } = x
  const balance = optionalCents('vestedBalance')
  let ratio = optional('vestedRatio')
  const held = sh.describesPlan ? optionalCents('balance') : undefined
  const formula = get('matchFormula')
  const years = sh.describesPlan ? optional('serviceYears') : undefined
  if (balance === undefined && ratio === undefined && held === undefined && !formula) return false
  if (ratio !== undefined && sh.percentages) ratio = new Exact(ratio).div(100).toFixed()
  if (ratio !== undefined && (isNegative(ratio) || new Exact(ratio).gt(1))) {
    doubts.add(`"${get('vestedRatio').slice(0, 20)}" is not a valid vested percentage.`, 0.5)
    ratio = undefined
  }
  const key = `${account}\n${asOf}`
  const v = sh.vesting.get(key) ?? { account, asOf, balances: [], ratios: [], sources: [], schedule: [], formulas: new Set<string>(), originals: [], row: location.row, doubts: new Doubts() }
  if (held !== undefined) {
    const named = get('contributionSource')
    const source = readContributionSource(named)
    const same = source && v.sources.find((s) => s.source === source)
    if (same) same.balance += held
    else if (source) v.sources.push({ source, balance: held })
    else if (named) doubts.add(`The contribution source "${named.slice(0, 60)}" was not recognised, so its balance is only in the original data.`, 0.8)
    else sh.batch.balances.push({ account, date: asOf, balance: held, role: 'current', original, location, ...doubts.fields })
  }
  if (formula) v.formulas.add(formula)
  // A row for a number of years is a step of the schedule, not what is vested today.
  const step = has(sh, 'serviceYears')
  if (step && years !== undefined && !isNegative(years) && ratio !== undefined) v.schedule.push({ years: Number(years), ratio })
  else if (step) doubts.add('A step of the vesting schedule could not be read.', 0.5)
  v.balances.push(balance); v.ratios.push(step ? undefined : ratio); v.originals.push(original)
  v.doubts.confidence = Math.min(v.doubts.confidence, doubts.confidence)
  doubts.warnings.forEach((w) => v.doubts.add(w))
  sh.vesting.set(key, v)
  return true
}

const addTransaction = (sh: Sheet, x: Row, date: ISODate, amount: Cents, description: string, account: string, currency?: string) => {
  const { get } = x
  const posted = x.otherDate('postedDate')
  const memo = get('memo')
  const merchant = has(sh, 'description') ? get('merchant') : ''
  const status = get('status').toLowerCase()
  const [, effective] = splitAsOf(get('date'))
  if (effective) x.doubts.add(`The bank dates this as of ${effective}.`)
  sh.batch.transactions.push({
    account, date: posted ?? date, amount, description, original: x.original, location: x.location,
    ...(posted && posted !== date ? { authorizedDate: date } : {}),
    ...(currency ? { currency } : {}), ...(merchant ? { merchant } : {}), ...(get('category') ? { category: get('category') } : {}),
    ...(memo && memo !== description ? { memo } : {}), ...(get('checkNumber') ? { checkNumber: get('checkNumber') } : {}),
    ...(get('externalId') ? { externalId: get('externalId') } : {}), ...(/\bpending\b|\bauthori[sz]ed\b/.test(status) ? { pending: true } : {}),
    ...x.doubts.fields,
  })
}

const rowTransaction = (sh: Sheet, x: Row) => {
  const { get, doubts, reject } = x
  const date = x.needDate('date', 'postedDate')
  if (!date) return
  let amount = x.statedAmount()
  if (typeof amount === 'object') return reject(amount.error)
  if (amount === undefined) return reject('The amount is missing')
  if (!amount) return reject('The amount is zero')
  if (sh.mapping.sign === 'type-column') {
    const word = get('type')
    if (DEBIT_WORD.test(word)) amount = -Math.abs(amount)
    else if (!CREDIT_WORD.test(word)) doubts.add('The file does not say whether this is money in or out.', 0.4)
  } else if (sh.mapping.sign === 'inverted') amount = -amount
  const currency = x.currencyIn('amount', 'debit', 'credit')
  const description = get('description') || get('merchant') || get('memo')
  if (!description) doubts.add('The description is missing.')
  const account = accountFor(sh, x.row, currency)
  addTransaction(sh, x, date, amount, description || 'No description', account, currency)
  const balance = has(sh, 'balance') ? x.number('balance') : undefined
  const value = balance ? toCents(balance) : null
  if (value) sh.running.push({ date: sh.batch.transactions[sh.batch.transactions.length - 1].date, amount, balance: value.cents, account, original: x.original, row: x.location.row, confidence: doubts.confidence, ...(currency ? { currency } : {}) })
}

const rowBalance = (sh: Sheet, x: Row) => {
  const { get } = x
  const date = x.needDate('asOf')
  if (!date) return
  const raw = x.number('balance')
  const value = raw ? x.cents(raw, 'balance') : undefined
  if (value === undefined) return x.reject(get('balance') ? `"${get('balance').slice(0, 60)}" is not a valid balance` : 'The balance is missing')
  const currency = x.currencyIn('balance')
  const available = x.optionalCents('available')
  sh.batch.balances.push({
    account: accountFor(sh, x.row, currency), date, balance: sh.mapping.sign === 'inverted' ? -value : value, role: has(sh, 'asOf') ? 'closing' : 'current', original: x.original, location: x.location,
    ...(available !== undefined ? { available } : {}), ...(currency ? { currency } : {}), ...x.doubts.fields,
  })
}

const rowHolding = (sh: Sheet, x: Row) => {
  const { get, doubts, optional } = x
  const date = x.needDate('asOf')
  if (!date) return
  const currency = x.currencyIn('value', 'price', 'costBasis')
  const security = x.readSecurity(currency)
  if (!security) return x.reject('The security is missing')
  const quantity = x.number('quantity')
  if (quantity === null) return x.reject(`"${get('quantity').slice(0, 60)}" is not a valid quantity`)
  const value = x.optionalCents('value')
  if (quantity === undefined) {
    if (value === undefined) return x.reject('The quantity and the value are missing')
    if (/\*\*$/.test(get('symbol')) || securityKind(`${get('symbol')} ${security.name}`) === 'cash') security.kind = 'cash'
    if (/^pending activity$/i.test(security.name)) doubts.add('This is unsettled activity, not a position.', 0.5)
    else doubts.add(NO_QUANTITY)
  }
  let price = optional('price')
  if (price) price = settlePrice(quantity, price, value, [], doubts.add)
  let costBasis = x.optionalCents('costBasis')
  if (costBasis === undefined && has(sh, 'averageCost')) {
    const average = optional('averageCost')
    if (average && quantity === undefined) doubts.add('The total cost is unknown because the file gives only an average cost and no quantity.')
    else if (average && quantity) {
      costBasis = x.cents(new Exact(average).times(quantity).toDecimalPlaces(2).toFixed(), 'averageCost')
      doubts.add('The total cost was worked out from the average cost in the file.')
    }
  }
  const account = accountFor(sh, x.row, currency)
  sh.batch.holdings.push({
    account, security, date, original: x.original, location: x.location, ...(quantity !== undefined ? { quantity } : {}), ...(price ? { price } : {}), ...(value !== undefined ? { value } : {}),
    ...(costBasis !== undefined ? { costBasis } : {}), ...doubts.fields,
  })
  noteVesting(sh, x, date, account)
}

/** Contributions printed in one column per source. */
const rowContributions = (sh: Sheet, x: Row, wide: [Field, NonNullable<SourceActivity['contribution']>][], date: ISODate, account: string, vested: boolean) => {
  let found = false
  for (const [f, contribution] of wide) {
    const v = x.number(f)
    if (v === null) { x.reject(`${FIELD_LABELS[f]}: "${x.get(f).slice(0, 60)}" is not a valid amount`); found = true; continue }
    const cash = x.cents(v, f)
    if (v === undefined) continue
    found = true
    if (cash === undefined) { x.reject(`${FIELD_LABELS[f]} is too large to be an amount`); continue }
    if (!cash) continue
    sh.batch.activities.push({ account, date, kind: 'contribution', cash, contribution, description: `${FIELD_LABELS[f]} contribution`, original: x.original, location: x.location, ...x.doubts.fields })
  }
  if (!found && !vested) x.reject('The row has no contribution amounts')
}

/** Activity and retirement rows. */
const rowActivity = (sh: Sheet, x: Row) => {
  const { get, doubts, optional, reject } = x
  const { mapping, batch } = sh
  const date = x.needDate('date', 'postedDate', 'asOf')
  if (!date) return
  const currency = x.currencyIn('amount', 'debit', 'credit', 'price')
  const account = accountFor(sh, x.row, currency)
  const vested = mapping.category === 'retirement' && noteVesting(sh, x, date, account)
  if (sh.describesPlan && vested) return
  const wide = (Object.entries(WIDE_SOURCES) as [Field, NonNullable<SourceActivity['contribution']>][]).filter(([f]) => has(sh, f))
  if (wide.length) return rowContributions(sh, x, wide, date, account, vested)

  const action = get('action')
  const quantity = optional('quantity')
  const stated = x.statedAmount()
  if (typeof stated === 'object') return reject(stated.error)
  if (!action && stated === undefined && quantity === undefined) {
    if (!vested) reject('The row has no action, quantity or amount')
    return
  }
  const moved = quantity !== undefined && !isZero(quantity)
  const sourceText = get('contributionSource')
  const contribution = readContributionSource(sourceText) ?? (/contrib|deferral|match|rollover/i.test(action) ? readContributionSource(action) : undefined)
  if (sourceText && !contribution) doubts.add(`The contribution source "${sourceText.slice(0, 60)}" was not recognised.`, 0.8)

  const named = get('security')
  const chosen = mapping.actions?.[actionKey(action)]
  let reading = chosen ? { kind: chosen } : readAction(action, {
    quantity: moved, negativeQuantity: isNegative(quantity), cash: stated ?? 0, security: named, symbol: get('symbol'), retirement: mapping.category === 'retirement',
  })
  if (!reading && !action && mapping.category === 'retirement' && contribution) reading = { kind: 'contribution' }
  if (!reading) {
    reading = { kind: 'other' }
    doubts.add(action ? `The action "${action.slice(0, 80)}" was not recognised.` : 'The action is missing.', 0.5)
  }
  if ('review' in reading && reading.review) doubts.add(reading.review as string, 0.5)

  const noteCash = (amount: Cents | undefined, on = date) => {
    if (!has(sh, 'cashBalance')) return
    const printed = x.number('cashBalance')
    const balance = printed ? toCents(printed) : null
    const row: CashRow = { date: on, original: x.original, row: x.location.row, confidence: doubts.confidence, ...(amount !== undefined ? { amount } : {}), ...(balance?.exact ? { balance: balance.cents } : {}), ...(currency ? { currency } : {}) }
    const list = sh.cashRows.get(account)
    if (list) list.push(row)
    else sh.cashRows.set(account, [row])
  }
  const memo = get('description')
  const words = [action, ...[named, memo].filter((s) => s && !/^no description$/i.test(s) && !action.toLowerCase().includes(s.toLowerCase()))]
  const description = tidy([...new Set(words)].join(' ')) || 'No description'
  const identified = !!(get('symbol') || get('cusip') || get('isin'))
  if (reading.kind === 'cash' && !moved && !identified) {
    if (!stated) return reject(stated === undefined ? 'The amount is missing' : 'The amount is zero')
    if (mapping.sign === 'by-action') doubts.add('The file does not say whether this is money in or out.', 0.4)
    addTransaction(sh, x, date, stated, description, account, currency)
    noteCash(stated, batch.transactions[batch.transactions.length - 1].date)
    return
  }
  const kind: ActivityKind = reading.kind === 'cash' ? 'other' : reading.kind
  if (reading.kind === 'cash') doubts.add(`The action "${action.slice(0, 80)}" was not recognised.`, 0.5)

  const security = identified || moved ? x.readSecurity(currencyOf(get('price'))) : undefined
  const multiplier = optional('multiplier')
  const capitalGain = kind === 'dividend' || kind === 'reinvest' ? readCapitalGain(action, { security: named, symbol: get('symbol') }) : undefined
  if (moved && !security) doubts.add('The security is missing.', 0.5)
  const fee = [x.optionalCents('commission'), x.optionalCents('fees')].filter((f): f is number => f !== undefined)
  const accrued = x.optionalCents('accruedInterest')
  let cash = stated
  const direction = CASH_SIGN[kind]
  if (cash && mapping.sign === 'inverted') cash = -cash
  if (cash && mapping.sign === 'by-action') {
    if (direction) cash = Math.abs(cash) * direction
    else doubts.add('The file does not say whether this is money in or out.', 0.5)
  }
  if (cash && direction && (kind === 'buy' || kind === 'sell' || kind === 'reinvest') && Math.sign(cash) !== direction)
    doubts.add(`The amount has the opposite sign of a ${kind === 'sell' ? 'sale' : 'purchase'}. It may be a correction.`, 0.5)
  if (quantity && ((kind === 'buy' && isNegative(quantity)) || (kind === 'reinvest' && isNegative(quantity)))) doubts.add('The quantity is negative for a purchase. It may be a correction.', 0.5)

  const extras = [...fee, ...(accrued ? [accrued] : [])]
  let price = optional('price')
  if (kind !== 'split' && kind !== 'dividend' && price) price = settlePrice(quantity, price, stated, extras, doubts.add, multiplier)
  if ((kind === 'buy' || kind === 'sell' || kind === 'reinvest') && !moved) doubts.add('The quantity is missing.', 0.5)
  if ((kind === 'buy' || kind === 'sell') && stated === undefined && !price) doubts.add('The amount and the price are missing.', 0.5)

  let costBasis: Cents | undefined
  if (moved && kind === 'contribution') {
    // The money bought shares directly, so no cash is left in the account.
    if (cash) costBasis = Math.abs(cash)
    cash = 0
  } else if (moved && (kind === 'transfer-in' || kind === 'transfer-out')) {
    if (cash) doubts.add('The amount is the value of the shares moved, not cash or cost, so both were left open.', 0.8)
    cash = undefined
  }
  let ratio: Decimal | undefined
  if (kind === 'split') {
    const direct = optional('ratio')
    const said = readSplit(`${action} ${named} ${memo}`)
    if (direct && !isNegative(direct) && !isZero(direct)) ratio = direct
    else if (said) ratio = new Exact(said.to).div(said.from).toSignificantDigits(34).toFixed()
    else doubts.add('The file does not state the split ratio.', 0.5)
  }
  if (!moved && !cash && kind !== 'split') return reject(stated === undefined ? 'The amount is missing' : 'The amount is zero')
  // As the import records it: shares moved in kind and splits leave the cash alone, and a trade in the cash fund is no simple payment.
  const inKind = kind === 'split' || (moved && (kind === 'transfer-in' || kind === 'transfer-out'))
  noteCash(security?.kind === 'cash' && moved ? undefined : cash ?? (inKind ? 0 : undefined))
  const settlementDate = x.otherDate('settlementDate')
  const [, effective] = splitAsOf(get('date'))
  if (effective) doubts.add(`The institution dates this as of ${effective}.`)
  // A plain minus on a purchase may only mark a correction, so it says nothing about the other rows.
  if (moved && isNegative(quantity) && (kind === 'sell' || EITHER_WAY.includes(kind) || kind === 'transfer-out' || kind === 'distribution')) sh.signs.negative = true
  if (moved && kind === 'sell' && !isNegative(quantity)) sh.signs.plain = true
  const turns = moved && EITHER_WAY.includes(kind) && !ratio
  if (turns && !isNegative(quantity)) sh.signs.open.push(batch.activities.length)
  batch.activities.push({
    account, date, kind, description, original: x.original, location: x.location, ...(turns && isNegative(quantity) ? { direction: 'out' as const } : {}),
    ...(security ? { security } : {}), ...(settlementDate ? { settlementDate } : {}), ...(quantity && moved ? { quantity: abs(quantity) } : {}),
    ...(price ? { price: abs(price) } : {}), ...(fee.length ? { fee: fee.reduce((s, f) => s + Math.abs(f), 0) } : {}),
    ...(cash !== undefined ? { cash } : {}), ...(ratio ? { ratio } : {}), ...(costBasis !== undefined ? { costBasis } : {}),
    ...(contribution ? { contribution } : {}), ...(currency ? { currency } : {}), ...(multiplier && !isZero(multiplier) ? { multiplier } : {}), ...(capitalGain ? { capitalGain } : {}), ...(get('externalId') ? { externalId: get('externalId') } : {}), ...doubts.fields,
  })
}

/** A printed cash balance that follows from the activity becomes the account's cash holding. */
const cashHoldings = (sh: Sheet) => {
  for (const [account, rows] of sh.cashRows) {
    if (rows.filter((r) => r.balance !== undefined).length < 2) continue
    const last = closingCash(rows)
    if (!last) { sh.batch.warnings.push('The cash balances in the file do not follow from the amounts, so they were not used. Rows may be missing or out of order.'); continue }
    sh.batch.holdings.push({
      account, security: { name: 'Cash', kind: 'cash', ...(last.currency ? { currency: last.currency } : {}) }, assetClass: 'cash', date: last.date, value: last.balance!, original: last.original,
      location: { file: sh.context.file, row: last.row }, ...(last.confidence < 1 ? { confidence: last.confidence } : {}),
    })
  }
}

const vestingRecords = (sh: Sheet) => {
  for (const v of sh.vesting.values()) {
    const all = v.balances.every((b) => b !== undefined)
    const single = v.balances.length === 1
    if (!single && v.ratios.some((r) => r !== undefined)) v.doubts.add('The vested percentages of several rows cannot be combined, so they are kept only in the original data.')
    if (!single && !all && v.balances.some((b) => b !== undefined)) v.doubts.add('Some rows have no vested balance, so no total was recorded.')
    const vestedBalance = all ? v.balances.reduce<number>((s, b) => s + b!, 0) : undefined
    const vestedRatio = single ? v.ratios[0] : undefined
    if (v.formulas.size > 1) v.doubts.add('The file gives several match formulas, so they are kept only in the original data.')
    const matchFormula = v.formulas.size === 1 ? [...v.formulas][0] : undefined
    if (vestedBalance === undefined && vestedRatio === undefined && !matchFormula && !v.sources.length && !v.schedule.length) { sh.batch.warnings.push(...v.doubts.warnings); continue }
    sh.batch.retirement.push({
      account: v.account, asOf: v.asOf, original: single ? v.originals[0] : v.originals, location: { file: sh.context.file, row: v.row },
      ...(vestedBalance !== undefined ? { vestedBalance } : {}), ...(vestedRatio !== undefined ? { vestedRatio } : {}),
      ...(matchFormula ? { matchFormula } : {}), ...(v.sources.length ? { sources: v.sources } : {}), ...(v.schedule.length ? { vestingSchedule: v.schedule.sort((a, b) => a.years - b.years) } : {}), ...v.doubts.fields,
    })
  }
}

/** A running balance that follows from the amounts gives the closing balance of the file. */
const closingBalances = (sh: Sheet) => {
  for (const account of new Set(sh.running.map((r) => r.account))) {
    const list = sh.running.filter((r) => r.account === account)
    if (list.length < 2) continue
    /** Cards often print what is owed as a positive number, whichever sign the amounts have. The rows show which it is. */
    const lastBy = (sign: 1 | -1) => balancesFollow(list, sign, false) ? list[list.length - 1] : balancesFollow(list, sign, true) ? list[0] : undefined
    const plain = lastBy(1)
    const last = plain ?? lastBy(-1)
    if (last) sh.batch.balances.push({
      account, date: last.date, balance: (plain ? last.balance : -last.balance) || 0, role: 'closing', original: last.original, location: { file: sh.context.file, row: last.row },
      ...(last.currency ? { currency: last.currency } : {}), ...(last.confidence < 1 ? { confidence: last.confidence } : {}),
    })
    else sh.batch.warnings.push('The running balance does not follow from the amounts, so no closing balance was recorded. Rows may be missing or out of order.')
  }
}

const endNotes = (sh: Sheet) => {
  const { batch, table, left, repeated } = sh
  if (table.unterminated) batch.errors.push({ message: 'A quoted value is never closed, so rows after this one may be missing', location: { file: sh.context.file, row: table.lines[table.lines.length - 1] } })
  if (left.length) batch.warnings.push(`Left out ${left.length} ${left.length === 1 ? 'line that is not a record' : 'lines that are not records'}: ${left.slice(0, 5).map((s) => `"${s}"`).join(', ')}${left.length > 5 ? ' and others' : ''}.`)
  if (repeated) batch.warnings.push(`Skipped ${repeated} repeated ${repeated === 1 ? 'header' : 'headers'}.`)
  const codes = new Set([...batch.transactions, ...batch.activities].map((t) => t.currency).filter(Boolean))
  if (codes.size > 1) batch.warnings.push(`The file has amounts in ${[...codes].join(', ')}.`)
}

export const applyMapping = (table: Table, mapping: ColumnMapping, context: ApplyContext): FileBatch => {
  const sh = openSheet(table, mapping, context)
  const [from, to] = bodyRange(table, mapping.headerRow)
  for (let r = from; r < to; r++) {
    const row = table.rows[r]
    if (leftOut(sh, row)) continue
    const x = rowReader(sh, row, table.lines[r])
    if (mapping.category === 'transactions') rowTransaction(sh, x)
    else if (mapping.category === 'balances') rowBalance(sh, x)
    else if (mapping.category === 'holdings') rowHolding(sh, x)
    else rowActivity(sh, x)
  }
  // Shares are known to have come in only when this file writes shares that went out with a minus.
  if (sh.signs.negative && !sh.signs.plain) for (const i of sh.signs.open) sh.batch.activities[i].direction = 'in'
  cashHoldings(sh)
  vestingRecords(sh)
  closingBalances(sh)
  endNotes(sh)
  sh.batch.accounts = [...sh.accounts.values()]
  return sh.batch
}
