import type { ActivityKind, Cents, Decimal, ISODate, Security } from '@/core/types'
import { detectDateOrder, parseDate, tidy } from '@/data/import/shared'
import { emptyBatch } from '../core/types'
import type { SourceAccountInfo, SourceActivity, SourceRetirement, SourceSecurity } from '../core/types'
import { actionKey, readAction, readCapitalGain, readContributionSource, readSplit } from './actions'
import { bodyRange, CREDIT_WORD, DEBIT_WORD, splitAsOf } from './analyze'
import { FIELD_LABELS, WIDE_SOURCES } from './fields'
import type { Field } from './fields'
import { abs, checkTotal, currencyOf, Exact, isBlank, isCurrency, isNegative, isZero, parseNumber, toCents } from './numbers'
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

/** Which way cash moves for each kind, for sources that print amounts without a sign. */
export const CASH_SIGN: Partial<Record<ActivityKind, 1 | -1>> = {
  buy: -1, sell: 1, dividend: 1, interest: 1, reinvest: -1, 'transfer-in': 1, 'transfer-out': -1, contribution: 1, distribution: -1, fee: -1, 'return-of-capital': 1,
}

/** "Account Total" or "Total for January", but not "Total Stock Market Fund". */
const TOTAL = /^(?:[\p{L}&]+[\s-]+){0,3}(?:sub)?totals?\s*:?$|^totals?\s+(?:for|of|value|amount|balance|assets|credits?|debits?)\b/iu

/** Collects the doubts about one row. The lowest confidence stated wins. */
class Doubts {
  confidence = 1
  warnings: string[] = []
  add(message: string, confidence = 1) {
    if (!this.warnings.includes(message)) this.warnings.push(message)
    this.confidence = Math.min(this.confidence, confidence)
  }
  get fields() {
    return { ...(this.confidence < 1 ? { confidence: this.confidence } : {}), ...(this.warnings.length ? { warnings: this.warnings } : {}) }
  }
}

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
    let expected: number | undefined
    const follows = list.every((r) => {
      if (expected !== undefined) expected += r.amount ?? NaN
      if (r.balance === undefined) return true
      const fits = expected === undefined || expected === r.balance
      expected = r.balance
      return fits
    })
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

export const applyMapping = (table: Table, mapping: ColumnMapping, context: ApplyContext): FileBatch => {
  const batch = emptyFileBatch()
  batch.warnings.push(...table.notes)
  const { columns, category } = mapping
  const range = bodyRange(table, mapping.headerRow)
  const titles = mapping.headerRow >= 0 ? table.rows[mapping.headerRow] ?? [] : []
  const names: string[] = []
  const nameOf = (i: number) => {
    if (names[i] === undefined) {
      const title = titles[i]?.trim() || `Column ${i + 1}`
      names[i] = names.includes(title) ? `${title} (${i + 1})` : title
    }
    return names[i]
  }
  for (let i = 0; i < titles.length; i++) nameOf(i)
  const header = mapping.headerRow >= 0 ? tableSignature(titles) : ''
  const has = (f: Field) => columns[f] !== undefined
  const base = mapping.unsure?.some((u) => u !== 'date-order') ? 0.5 : 1
  const unsureOrder = !!mapping.unsure?.includes('date-order')

  const accounts = new Map<string, SourceAccountInfo>()
  const prefix = context.institution?.id ?? 'file'
  const label = context.institution?.name ?? 'Account'
  const accountFor = (row: string[], currency?: string): string => {
    const number = cellText(row, columns.account)
    const name = cellText(row, columns.accountName)
    const own = number || name
    const externalId = own ? `${prefix}:${own}` : context.account?.externalId ?? `${prefix}:${header || 'untitled'}`
    if (!accounts.has(externalId)) {
      const digits = /(\d{2,4})\D*$/.exec(number)?.[1]
      const mask = own ? digits : context.account?.mask
      accounts.set(externalId, {
        externalId,
        name: name || (own ? (digits ? `${label} ••${digits}` : own) : context.account?.name ?? context.file),
        ...(mask ? { mask } : {}),
        ...(context.accountKind ?? (category === 'transactions' || category === 'balances' ? undefined : 'investment') ? { kind: context.accountKind ?? 'investment' } : {}),
        ...(context.institution ? { institution: { name: context.institution.name, kind: context.institution.kind } } : {}),
        ...(currency ? { currency } : {}),
      })
    }
    return externalId
  }

  const dates = new Map<string, { date: ISODate | null; unclear: boolean }>()
  const readDate = (raw: string) => {
    let hit = dates.get(raw)
    if (!hit) {
      const [first] = splitAsOf(raw)
      hit = { date: parseDate(first, mapping.dateOrder), unclear: unsureOrder && detectDateOrder([first]).ambiguous }
      dates.set(raw, hit)
    }
    return hit
  }

  const debits = has('debit') ? table.rows.slice(...range).map((r) => parseNumber(cellText(r, columns.debit), mapping.decimal)) : []
  // Withdrawals are printed as 12.00 or -12.00. If any are positive, a negative one is a reversal.
  const debitsPositive = debits.some((v) => v && !isNegative(v) && !isZero(v))

  const left: string[] = []
  let repeated = 0
  const running: { date: ISODate; amount: Cents; balance: Cents; account: string; original: unknown; row: number; confidence: number; currency?: string }[] = []
  const cashRows = new Map<string, CashRow[]>()
  /** Whether the file puts a minus before shares that go out, and the rows that need to know. */
  const signs = { negative: false, plain: false, open: [] as number[] }
  const vesting = new Map<string, { account: string; asOf: ISODate; balances: (Cents | undefined)[]; ratios: (Decimal | undefined)[]; sources: NonNullable<SourceRetirement['sources']>; schedule: NonNullable<SourceRetirement['vestingSchedule']>; formulas: Set<string>; originals: unknown[]; row: number; doubts: Doubts }>()
  /** Rows describe the plan rather than what happened in it, so a balance column is the balance of a source. */
  const describesPlan = category === 'retirement' && !has('amount') && !has('action') && !has('quantity') && !(Object.keys(WIDE_SOURCES) as Field[]).some(has)
  const ratioCells = has('vestedRatio') ? table.rows.slice(...range).map((r) => cellText(r, columns.vestedRatio)) : []
  const percentages = ratioCells.some((c) => c.includes('%') || Number(parseNumber(c, mapping.decimal) ?? 0) > 1)

  for (let r = range[0]; r < range[1]; r++) {
    const row = table.rows[r]
    const get = (f: Field) => { const s = cellText(row, columns[f]); return isBlank(s) ? '' : s }
    const filled = row.filter((c) => c.trim())
    if (header && filled.length > 1 && tableSignature(row) === header) { repeated++; continue }
    const when = get('date') || get('postedDate') || get('asOf')
    // Notes and totals printed around the records.
    if (!(when && isDateText(splitAsOf(when)[0])) && !(category === 'holdings' && get('quantity'))) {
      const lead = TOTAL.test(filled[0].trim())
      if (lead || (filled.length === 1 && !/^[^\p{L}]*\d/u.test(filled[0].trim())) || (filled.length <= 2 && filled[0].trim().length > 60)) {
        left.push(filled.map((c) => c.trim()).join(' ').slice(0, 80))
        continue
      }
    }

    const original = Object.fromEntries(row.map((c, i) => [nameOf(i), c] as const).filter(([, c]) => c !== ''))
    const location = { file: context.file, row: table.lines[r] }
    const reject = (message: string) => { batch.errors.push({ message, original, location }) }
    const doubts = new Doubts()
    doubts.confidence = base

    const needDate = (...fields: Field[]): ISODate | null => {
      const raw = fields.map(get).find(Boolean)
      if (!raw) {
        if (mapping.asOf) return mapping.asOf
        reject('The date is missing')
        return null
      }
      const { date, unclear } = readDate(raw)
      if (!date) reject(`"${raw.slice(0, 60)}" is not a valid date`)
      else if (unclear) doubts.add('The day and month of this date could be the other way round.', 0.5)
      return date
    }
    const otherDate = (f: Field): ISODate | undefined => {
      const raw = get(f)
      if (!raw) return undefined
      const { date } = readDate(raw)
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
      if (!c.exact) doubts.add(`${FIELD_LABELS[f]} ${v} was rounded to whole cents.`)
      return c.cents
    }
    const optionalCents = (f: Field) => cents(optional(f), f)
    /** The signed amount as the file states it. A string is the reason it cannot be used. */
    const statedAmount = (): Cents | undefined | { error: string } => {
      if (has('debit') || has('credit')) {
        const debit = number('debit')
        const credit = number('credit')
        if (debit === null || credit === null) return { error: `"${get(debit === null ? 'debit' : 'credit').slice(0, 60)}" is not a valid amount` }
        if (debit !== undefined || credit !== undefined) {
          if (debit && credit && !isZero(debit) && !isZero(credit)) doubts.add('Both the debit and the credit are filled. The difference was used.', 0.5)
          const out = new Exact(debit ?? 0)
          return cents(new Exact(credit ?? 0).minus(debitsPositive ? out : out.neg()).toFixed(), debit !== undefined ? 'debit' : 'credit')
        }
        if (!has('amount')) return undefined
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
    const noteVesting = (asOf: ISODate, account: string) => {
      const balance = optionalCents('vestedBalance')
      let ratio = optional('vestedRatio')
      const held = describesPlan ? optionalCents('balance') : undefined
      const formula = get('matchFormula')
      const years = describesPlan ? optional('serviceYears') : undefined
      if (balance === undefined && ratio === undefined && held === undefined && !formula) return false
      if (ratio !== undefined && percentages) ratio = new Exact(ratio).div(100).toFixed()
      if (ratio !== undefined && (isNegative(ratio) || new Exact(ratio).gt(1))) {
        doubts.add(`"${get('vestedRatio').slice(0, 20)}" is not a valid vested percentage.`, 0.5)
        ratio = undefined
      }
      const key = `${account}\n${asOf}`
      const v = vesting.get(key) ?? { account, asOf, balances: [], ratios: [], sources: [], schedule: [], formulas: new Set<string>(), originals: [], row: location.row, doubts: new Doubts() }
      if (held !== undefined) {
        const named = get('contributionSource')
        const source = readContributionSource(named)
        const same = source && v.sources.find((x) => x.source === source)
        if (same) same.balance += held
        else if (source) v.sources.push({ source, balance: held })
        else if (named) doubts.add(`The contribution source "${named.slice(0, 60)}" was not recognised, so its balance is only in the original data.`, 0.8)
        else batch.balances.push({ account, date: asOf, balance: held, role: 'current', original, location, ...doubts.fields })
      }
      if (formula) v.formulas.add(formula)
      // A row for a number of years is a step of the schedule, not what is vested today.
      const step = has('serviceYears')
      if (step && years !== undefined && !isNegative(years) && ratio !== undefined) v.schedule.push({ years: Number(years), ratio })
      else if (step) doubts.add('A step of the vesting schedule could not be read.', 0.5)
      v.balances.push(balance); v.ratios.push(step ? undefined : ratio); v.originals.push(original)
      v.doubts.confidence = Math.min(v.doubts.confidence, doubts.confidence)
      doubts.warnings.forEach((w) => v.doubts.add(w))
      vesting.set(key, v)
      return true
    }

    const addTransaction = (date: ISODate, amount: Cents, description: string, account: string, currency?: string) => {
      const posted = otherDate('postedDate')
      const memo = get('memo')
      const merchant = has('description') ? get('merchant') : ''
      const status = get('status').toLowerCase()
      const [, effective] = splitAsOf(get('date'))
      if (effective) doubts.add(`The bank dates this as of ${effective}.`)
      batch.transactions.push({
        account, date: posted ?? date, amount, description, original, location,
        ...(posted && posted !== date ? { authorizedDate: date } : {}),
        ...(currency ? { currency } : {}), ...(merchant ? { merchant } : {}), ...(get('category') ? { category: get('category') } : {}),
        ...(memo && memo !== description ? { memo } : {}), ...(get('checkNumber') ? { checkNumber: get('checkNumber') } : {}),
        ...(get('externalId') ? { externalId: get('externalId') } : {}), ...(/\bpending\b|\bauthori[sz]ed\b/.test(status) ? { pending: true } : {}),
        ...doubts.fields,
      })
    }

    if (category === 'transactions') {
      const date = needDate('date', 'postedDate')
      if (!date) continue
      let amount = statedAmount()
      if (typeof amount === 'object') { reject(amount.error); continue }
      if (amount === undefined) { reject('The amount is missing'); continue }
      if (!amount) { reject('The amount is zero'); continue }
      if (mapping.sign === 'type-column') {
        const word = get('type')
        if (DEBIT_WORD.test(word)) amount = -Math.abs(amount)
        else if (!CREDIT_WORD.test(word)) doubts.add('The file does not say whether this is money in or out.', 0.4)
      } else if (mapping.sign === 'inverted') amount = -amount
      const currency = currencyIn('amount', 'debit', 'credit')
      const description = get('description') || get('merchant') || get('memo')
      if (!description) doubts.add('The description is missing.')
      const account = accountFor(row, currency)
      addTransaction(date, amount, description || 'No description', account, currency)
      const balance = has('balance') ? number('balance') : undefined
      const value = balance ? toCents(balance) : null
      if (value) running.push({ date: batch.transactions[batch.transactions.length - 1].date, amount, balance: value.cents, account, original, row: location.row, confidence: doubts.confidence, ...(currency ? { currency } : {}) })
      continue
    }

    if (category === 'balances') {
      const date = needDate('asOf')
      if (!date) continue
      const raw = number('balance')
      const value = raw ? cents(raw, 'balance') : undefined
      if (value === undefined) { reject(get('balance') ? `"${get('balance').slice(0, 60)}" is not a valid balance` : 'The balance is missing'); continue }
      const currency = currencyIn('balance')
      const available = optionalCents('available')
      batch.balances.push({
        account: accountFor(row, currency), date, balance: mapping.sign === 'inverted' ? -value : value, role: has('asOf') ? 'closing' : 'current', original, location,
        ...(available !== undefined ? { available } : {}), ...(currency ? { currency } : {}), ...doubts.fields,
      })
      continue
    }

    if (category === 'holdings') {
      const date = needDate('asOf')
      if (!date) continue
      const currency = currencyIn('value', 'price', 'costBasis')
      const security = readSecurity(currency)
      if (!security) { reject('The security is missing'); continue }
      const rawQuantity = number('quantity')
      if (rawQuantity === null) { reject(`"${get('quantity').slice(0, 60)}" is not a valid quantity`); continue }
      const value = optionalCents('value')
      const quantity = rawQuantity
      if (quantity === undefined) {
        if (value === undefined) { reject('The quantity and the value are missing'); continue }
        if (/\*\*$/.test(get('symbol')) || securityKind(`${get('symbol')} ${security.name}`) === 'cash') security.kind = 'cash'
        if (/^pending activity$/i.test(security.name)) doubts.add('This is unsettled activity, not a position.', 0.5)
        else doubts.add(NO_QUANTITY)
      }
      let price = optional('price')
      if (price) price = settlePrice(quantity, price, value, [], (m, c) => doubts.add(m, c))
      let costBasis = optionalCents('costBasis')
      if (costBasis === undefined && has('averageCost')) {
        const average = optional('averageCost')
        if (average && quantity === undefined) doubts.add('The total cost is unknown because the file gives only an average cost and no quantity.')
        else if (average && quantity) {
          costBasis = cents(new Exact(average).times(quantity).toDecimalPlaces(2).toFixed(), 'averageCost')
          doubts.add('The total cost was worked out from the average cost in the file.')
        }
      }
      const account = accountFor(row, currency)
      batch.holdings.push({
        account, security, date, original, location, ...(quantity !== undefined ? { quantity } : {}), ...(price ? { price } : {}), ...(value !== undefined ? { value } : {}),
        ...(costBasis !== undefined ? { costBasis } : {}), ...doubts.fields,
      })
      noteVesting(date, account)
      continue
    }

    // Activity and retirement.
    const date = needDate('date', 'postedDate', 'asOf')
    if (!date) continue
    const currency = currencyIn('amount', 'debit', 'credit', 'price')
    const account = accountFor(row, currency)
    const vested = category === 'retirement' && noteVesting(date, account)
    if (describesPlan && vested) continue
    const wide = (Object.entries(WIDE_SOURCES) as [Field, NonNullable<SourceActivity['contribution']>][]).filter(([f]) => has(f))
    if (wide.length) {
      let found = false
      for (const [f, contribution] of wide) {
        const v = number(f)
        if (v === null) { reject(`${FIELD_LABELS[f]}: "${get(f).slice(0, 60)}" is not a valid amount`); found = true; continue }
        const cash = cents(v, f)
        if (v === undefined) continue
        found = true
        if (cash === undefined) { reject(`${FIELD_LABELS[f]} is too large to be an amount`); continue }
        if (!cash) continue
        batch.activities.push({ account, date, kind: 'contribution', cash, contribution, description: `${FIELD_LABELS[f]} contribution`, original, location, ...doubts.fields })
      }
      if (!found && !vested) reject('The row has no contribution amounts')
      continue
    }

    const action = get('action')
    const quantity = optional('quantity')
    const stated = statedAmount()
    if (typeof stated === 'object') { reject(stated.error); continue }
    if (!action && stated === undefined && quantity === undefined) {
      if (!vested) reject('The row has no action, quantity or amount')
      continue
    }
    const moved = quantity !== undefined && !isZero(quantity)
    const sourceText = get('contributionSource')
    const contribution = readContributionSource(sourceText) ?? (/contrib|deferral|match|rollover/i.test(action) ? readContributionSource(action) : undefined)
    if (sourceText && !contribution) doubts.add(`The contribution source "${sourceText.slice(0, 60)}" was not recognised.`, 0.8)

    const named = get('security')
    const chosen = mapping.actions?.[actionKey(action)]
    let reading = chosen ? { kind: chosen } : readAction(action, {
      quantity: moved, negativeQuantity: isNegative(quantity), cash: stated ?? 0, security: named, symbol: get('symbol'), retirement: category === 'retirement',
    })
    if (!reading && !action && category === 'retirement' && contribution) reading = { kind: 'contribution' }
    if (!reading) {
      reading = { kind: 'other' }
      doubts.add(action ? `The action "${action.slice(0, 80)}" was not recognised.` : 'The action is missing.', 0.5)
    }
    if ('review' in reading && reading.review) doubts.add(reading.review as string, 0.5)

    const noteCash = (amount: Cents | undefined, on = date) => {
      if (!has('cashBalance')) return
      const printed = number('cashBalance')
      const balance = printed ? toCents(printed) : null
      const row: CashRow = { date: on, original, row: location.row, confidence: doubts.confidence, ...(amount !== undefined ? { amount } : {}), ...(balance?.exact ? { balance: balance.cents } : {}), ...(currency ? { currency } : {}) }
      const list = cashRows.get(account)
      if (list) list.push(row)
      else cashRows.set(account, [row])
    }
    const memo = get('description')
    const words = [action, ...[named, memo].filter((s) => s && !/^no description$/i.test(s) && !action.toLowerCase().includes(s.toLowerCase()))]
    const description = tidy([...new Set(words)].join(' ')) || 'No description'
    const identified = !!(get('symbol') || get('cusip') || get('isin'))
    if (reading.kind === 'cash' && !moved && !identified) {
      if (!stated) { reject(stated === undefined ? 'The amount is missing' : 'The amount is zero'); continue }
      if (mapping.sign === 'by-action') doubts.add('The file does not say whether this is money in or out.', 0.4)
      addTransaction(date, stated, description, account, currency)
      noteCash(stated, batch.transactions[batch.transactions.length - 1].date)
      continue
    }
    let kind: ActivityKind = reading.kind === 'cash' ? 'other' : reading.kind
    if (reading.kind === 'cash') doubts.add(`The action "${action.slice(0, 80)}" was not recognised.`, 0.5)

    const security = identified || moved ? readSecurity(currencyOf(get('price'))) : undefined
    const multiplier = optional('multiplier')
    const capitalGain = kind === 'dividend' || kind === 'reinvest' ? readCapitalGain(action, { security: named, symbol: get('symbol') }) : undefined
    if (moved && !security) doubts.add('The security is missing.', 0.5)
    const fee = [optionalCents('commission'), optionalCents('fees')].filter((f): f is number => f !== undefined)
    const accrued = optionalCents('accruedInterest')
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
    if (kind !== 'split' && kind !== 'dividend' && price) price = settlePrice(quantity, price, stated, extras, (m, c) => doubts.add(m, c), multiplier)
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
    if (!moved && !cash && kind !== 'split') {
      if (stated === undefined) reject('The amount is missing')
      else reject('The amount is zero')
      continue
    }
    // As the import records it: shares moved in kind and splits leave the cash alone, and a trade in the cash fund is no simple payment.
    const inKind = kind === 'split' || (moved && (kind === 'transfer-in' || kind === 'transfer-out'))
    noteCash(security?.kind === 'cash' && moved ? undefined : cash ?? (inKind ? 0 : undefined))
    const settlementDate = otherDate('settlementDate')
    const [, effective] = splitAsOf(get('date'))
    if (effective) doubts.add(`The institution dates this as of ${effective}.`)
    // A plain minus on a purchase may only mark a correction, so it says nothing about the other rows.
    if (moved && isNegative(quantity) && (kind === 'sell' || EITHER_WAY.includes(kind) || kind === 'transfer-out' || kind === 'distribution')) signs.negative = true
    if (moved && kind === 'sell' && !isNegative(quantity)) signs.plain = true
    const turns = moved && EITHER_WAY.includes(kind) && !ratio
    if (turns && !isNegative(quantity)) signs.open.push(batch.activities.length)
    batch.activities.push({
      account, date, kind, description, original, location, ...(turns && isNegative(quantity) ? { direction: 'out' as const } : {}),
      ...(security ? { security } : {}), ...(settlementDate ? { settlementDate } : {}), ...(quantity && moved ? { quantity: abs(quantity) } : {}),
      ...(price ? { price: abs(price) } : {}), ...(fee.length ? { fee: fee.reduce((s, f) => s + Math.abs(f), 0) } : {}),
      ...(cash !== undefined ? { cash } : {}), ...(ratio ? { ratio } : {}), ...(costBasis !== undefined ? { costBasis } : {}),
      ...(contribution ? { contribution } : {}), ...(currency ? { currency } : {}), ...(multiplier && !isZero(multiplier) ? { multiplier } : {}), ...(capitalGain ? { capitalGain } : {}), ...(get('externalId') ? { externalId: get('externalId') } : {}), ...doubts.fields,
    })
  }

  // Shares are known to have come in only when this file writes shares that went out with a minus.
  if (signs.negative && !signs.plain) for (const i of signs.open) batch.activities[i].direction = 'in'

  for (const [account, rows] of cashRows) {
    if (rows.filter((r) => r.balance !== undefined).length < 2) continue
    const last = closingCash(rows)
    if (!last) { batch.warnings.push('The cash balances in the file do not follow from the amounts, so they were not used. Rows may be missing or out of order.'); continue }
    batch.holdings.push({
      account, security: { name: 'Cash', kind: 'cash', ...(last.currency ? { currency: last.currency } : {}) }, assetClass: 'cash', date: last.date, value: last.balance!, original: last.original,
      location: { file: context.file, row: last.row }, ...(last.confidence < 1 ? { confidence: last.confidence } : {}),
    })
  }

  for (const v of vesting.values()) {
    const all = v.balances.every((b) => b !== undefined)
    const single = v.balances.length === 1
    if (!single && v.ratios.some((x) => x !== undefined)) v.doubts.add('The vested percentages of several rows cannot be combined, so they are kept only in the original data.')
    if (!single && !all && v.balances.some((b) => b !== undefined)) v.doubts.add('Some rows have no vested balance, so no total was recorded.')
    const vestedBalance = all ? v.balances.reduce<number>((s, b) => s + b!, 0) : undefined
    const vestedRatio = single ? v.ratios[0] : undefined
    if (v.formulas.size > 1) v.doubts.add('The file gives several match formulas, so they are kept only in the original data.')
    const matchFormula = v.formulas.size === 1 ? [...v.formulas][0] : undefined
    if (vestedBalance === undefined && vestedRatio === undefined && !matchFormula && !v.sources.length && !v.schedule.length) { batch.warnings.push(...v.doubts.warnings); continue }
    batch.retirement.push({
      account: v.account, asOf: v.asOf, original: single ? v.originals[0] : v.originals, location: { file: context.file, row: v.row },
      ...(vestedBalance !== undefined ? { vestedBalance } : {}), ...(vestedRatio !== undefined ? { vestedRatio } : {}),
      ...(matchFormula ? { matchFormula } : {}), ...(v.sources.length ? { sources: v.sources } : {}), ...(v.schedule.length ? { vestingSchedule: v.schedule.sort((a, b) => a.years - b.years) } : {}), ...v.doubts.fields,
    })
  }

  // A running balance that follows from the amounts gives the closing balance of the file.
  for (const account of new Set(running.map((x) => x.account))) {
    const list = running.filter((x) => x.account === account)
    if (list.length < 2) continue
    const steps = list.length - 1
    /** Cards often print what is owed as a positive number, whichever sign the amounts have. The rows show which it is. */
    const lastBy = (sign: 1 | -1) => {
      let up = 0
      let down = 0
      for (let i = 1; i < list.length; i++) {
        if (sign * list[i - 1].balance + list[i].amount === sign * list[i].balance) up++
        if (sign * list[i].balance + list[i - 1].amount === sign * list[i - 1].balance) down++
      }
      return up === steps ? list[list.length - 1] : down === steps ? list[0] : undefined
    }
    const plain = lastBy(1)
    const last = plain ?? lastBy(-1)
    if (last) batch.balances.push({
      account, date: last.date, balance: (plain ? last.balance : -last.balance) || 0, role: 'closing', original: last.original, location: { file: context.file, row: last.row },
      ...(last.currency ? { currency: last.currency } : {}), ...(last.confidence < 1 ? { confidence: last.confidence } : {}),
    })
    else batch.warnings.push('The running balance does not follow from the amounts, so no closing balance was recorded. Rows may be missing or out of order.')
  }

  if (table.unterminated) batch.errors.push({ message: 'A quoted value is never closed, so rows after this one may be missing', location: { file: context.file, row: table.lines[table.lines.length - 1] } })
  if (left.length) batch.warnings.push(`Left out ${left.length} ${left.length === 1 ? 'line that is not a record' : 'lines that are not records'}: ${left.slice(0, 5).map((s) => `"${s}"`).join(', ')}${left.length > 5 ? ' and others' : ''}.`)
  if (repeated) batch.warnings.push(`Skipped ${repeated} repeated ${repeated === 1 ? 'header' : 'headers'}.`)
  const codes = new Set([...batch.transactions, ...batch.activities].map((t) => t.currency).filter(Boolean))
  if (codes.size > 1) batch.warnings.push(`The file has amounts in ${[...codes].join(', ')}.`)
  batch.accounts = [...accounts.values()]
  return batch
}
