import type { ActivityKind, Cents, ContributionSource, Decimal, ISODate, Security } from '@/core/types'
import { parseDate, tidy } from './dates'
import type { SourceAccountInfo, SourceActivity, SourceHolding, SourceRetirement, SourceSecurity, SourceTransaction } from '../core/types'
import { Doubts } from '../core/doubts'
import { emptyFileBatch, NO_QUANTITY, settlePrice } from './apply'
import { checkCells, checkRows, ImportError } from './errors'
import type { Limits } from './errors'
import { detectDecimalMark, Exact, isNegative, isZero, parseNumber, toCents } from '../core/numbers'
import { institutionIn } from './presets'
import { OFX_ASSET_CLASS, securityKind } from './securities'
import { countOf } from './text'
import type { FileBatch } from './types'

/** One OFX element. Leaves have `value`, aggregates have `children`. */
interface Node { name: string; value: string; children: Node[]; at: number }

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
/** Decoded once only, so "&amp;lt;" stays "&lt;". */
const decode = (s: string) => (s.includes('&') ? s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) => {
  if (name) return NAMED[name.toLowerCase()] ?? all
  const code = dec ? Number(dec) : parseInt(hex, 16)
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : all
}) : s)

const TAG = /<(\/?)([A-Za-z][\w.]*)\s*(\/?)>([^<]*(?:<(?!\/?[A-Za-z][\w.]*\s*\/?>)[^<]*)*)/g
const MAX_DEPTH = 200
/** Records that cannot contain themselves, so a second one means the first was never closed. */
const RECORD = /^(STMTTRNP?|STMTRS|CCSTMTRS|INVSTMTRS|INVPOS|SECINFO)$/

/** OFX 1 leaves out closing tags of single values, so an empty value first looks like a group and is undone when its parent closes. */
const parseTree = (text: string): { root: Node; complete: boolean } => {
  const root: Node = { name: '', value: '', children: [], at: 0 }
  const stack = [root]
  const closeTo = (depth: number) => {
    while (stack.length > depth) {
      const node = stack.pop()!
      // A record that was never closed still owns its values.
      if (stack.length === depth || RECORD.test(node.name)) continue
      for (const c of node.children.splice(0)) stack[stack.length - 1].children.push(c)
    }
  }
  const start = text.search(/<OFX>/i)
  TAG.lastIndex = Math.max(0, start)
  for (let m = TAG.exec(text); m; m = TAG.exec(text)) {
    const name = m[2].toUpperCase()
    if (m[1]) {
      const depth = stack.findLastIndex((n) => n.name === name)
      if (depth > 0) closeTo(depth)
      continue
    }
    if (RECORD.test(name)) {
      const open = stack.findLastIndex((n) => n.name === name)
      if (open > 0) closeTo(open)
    }
    const node: Node = { name, value: decode(m[4]).trim(), children: [], at: m.index }
    stack[stack.length - 1].children.push(node)
    if (!m[3] && !node.value) {
      stack.push(node)
      if (stack.length > MAX_DEPTH) throw new ImportError('malformed', 'The file is not valid OFX: its elements are nested too deeply.')
    }
  }
  return { root, complete: stack.length === 1 }
}

const kid = (n: Node | undefined, name: string) => n?.children.find((c) => c.name === name)
const val = (n: Node | undefined, name: string): string => kid(n, name)?.value ?? ''
/** First match anywhere below. */
const find = (n: Node | undefined, name: string): Node | undefined => {
  for (const c of n?.children ?? []) {
    if (c.name === name) return c
    const hit = find(c, name)
    if (hit) return hit
  }
  return undefined
}
const findAll = (n: Node, name: string, out: Node[] = []): Node[] => {
  for (const c of n.children) {
    if (c.name === name) out.push(c)
    else findAll(c, name, out)
  }
  return out
}
/** Plain data for auditing, with repeated elements as lists. */
const plain = (n: Node): unknown => {
  if (!n.children.length) return n.value
  const groups = new Map<string, unknown[]>()
  for (const c of n.children) {
    const same = groups.get(c.name)
    if (same) same.push(plain(c))
    else groups.set(c.name, [plain(c)])
  }
  return Object.fromEntries([...groups].map(([k, v]) => [k, v.length === 1 ? v[0] : v]))
}
const day = (s: string): ISODate | undefined => parseDate(s.slice(0, 8), 'ymd') ?? undefined

const SOURCES: Record<string, ContributionSource> = {
  PRETAX: 'employee-traditional', ROTH: 'employee-roth', AFTERTAX: 'after-tax', MATCH: 'employer-match', PROFITSHARING: 'employer-other', ROLLOVER: 'rollover',
}
const ACCOUNT_KINDS: Record<string, SourceAccountInfo['kind']> = { CHECKING: 'checking', SAVINGS: 'savings', MONEYMRKT: 'savings', CD: 'savings', CREDITLINE: 'loan' }

export const isOfx = (head: string) => /OFXHEADER\s*[:=]|<\?OFX\b|<OFX>/i.test(head)

/** What every record of one file shares. */
interface Ofx {
  batch: FileBatch
  limits: Limits
  where: (n: Node) => { file: string; row: number }
  lineOf: (n: Node) => number
  mark: ReturnType<typeof detectDecimalMark>
  /** The institution named in the sign-on, and its preset when one is known. */
  fid: string
  institutionName: string
  known: ReturnType<typeof institutionIn>
  securities: Map<string, SourceSecurity>
  /** Shares per option contract. */
  contracts: Map<string, Decimal>
  /** Transaction ids seen per account. */
  seen: Map<string, number>
  records: number
}

const count = (o: Ofx) => checkRows(++o.records, o.limits.rows)

/** Reads the numbers of one record and gathers its doubts. */
const reader = (o: Ofx) => {
  const doubts = new Doubts(o.mark.ambiguous ? 0.5 : 1)
  const doubt = doubts.add
  const number = (n: Node | undefined, name: string): Decimal | undefined => {
    const raw = val(n, name)
    if (!raw) return undefined
    const v = parseNumber(raw, o.mark.decimal)
    if (v === null) doubt(`${name} "${raw.slice(0, 40)}" is not a valid number.`, 0.5)
    return v ?? undefined
  }
  const cents = (n: Node | undefined, name: string): Cents | undefined => {
    const v = number(n, name)
    const c = v === undefined ? null : toCents(v)
    if (v !== undefined && !c) doubt(`${name} is too large to be an amount.`, 0.3)
    if (c && !c.exact) doubt(`${name} was rounded to whole cents.`)
    return c?.cents
  }
  return { doubt, number, cents, fields: () => doubts.fields }
}

const idOf = (secid: Node | undefined) => (val(secid, 'UNIQUEID') ? `${val(secid, 'UNIQUEIDTYPE').toUpperCase() || 'ID'}:${val(secid, 'UNIQUEID')}` : '')
const identifiers = (secid: Node | undefined): Partial<SourceSecurity> => {
  const id = val(secid, 'UNIQUEID')
  const type = val(secid, 'UNIQUEIDTYPE').toUpperCase()
  return { externalId: idOf(secid), ...(type === 'CUSIP' ? { cusip: id } : type === 'ISIN' ? { isin: id } : {}) }
}

const readSecurities = (o: Ofx, root: Node) => {
  for (const list of findAll(root, 'SECLIST')) for (const info of list.children) {
    const sec = kid(info, 'SECINFO')
    const secid = kid(sec, 'SECID')
    if (!sec || !idOf(secid)) continue
    const name = tidy(val(sec, 'SECNAME'))
    const symbol = tidy(val(sec, 'TICKER'))
    const assetClass = OFX_ASSET_CLASS[(val(info, 'ASSETCLASS') || val(sec, 'ASSETCLASS')).toUpperCase()]
    const base: Record<string, Security['kind']> = { STOCKINFO: 'stock', MFINFO: 'mutual-fund', DEBTINFO: 'bond', OPTINFO: 'option' }
    // ETFs are listed as stocks or funds. Only the name can tell them apart.
    const kind = /\bETF\b/i.test(name) ? 'etf' : assetClass === 'cash' ? 'cash' : base[info.name] ?? securityKind(name)
    const currency = val(kid(sec, 'CURRENCY'), 'CURSYM').toUpperCase()
    const security: SourceSecurity = { ...identifiers(secid), name: name || symbol || val(secid, 'UNIQUEID'), ...(symbol ? { symbol } : {}), ...(kind ? { kind } : {}), ...(assetClass ? { assetClass } : {}), ...(currency ? { currency } : {}) }
    o.securities.set(idOf(secid), security)
    const r = reader(o)
    const size = r.number(info, 'SHPERCTRCT')
    if (size && !isZero(size)) o.contracts.set(idOf(secid), size)
    let price = r.number(sec, 'UNITPRICE')
    const date = day(val(sec, 'DTASOF'))
    // Bonds are quoted per 100 of face value.
    if (price && info.name === 'DEBTINFO') price = new Exact(price).div(100).toFixed()
    if (price && date) o.batch.prices.push({ security, date, price, original: plain(info), location: o.where(info) })
  }
}

const securityOf = (o: Ofx, secid: Node | undefined): SourceSecurity | undefined => {
  const id = idOf(secid)
  return id ? o.securities.get(id) ?? { name: val(secid, 'UNIQUEID'), ...identifiers(secid) } : undefined
}

const checkId = (o: Ofx, account: string, id: string, doubt: (m: string, c?: number) => void) => {
  if (!id) return
  const key = `${account}\n${id}`
  const n = (o.seen.get(key) ?? 0) + 1
  o.seen.set(key, n)
  if (n > 1) doubt('Another entry in this file has the same transaction ID.', 0.7)
}

const addAccount = (o: Ofx, from: Node | undefined, statement: Node, kind: SourceAccountInfo['kind'], currency: string): string => {
  const id = val(from, 'ACCTID')
  if (!id) o.batch.warnings.push('An account in the file has no number.')
  const bank = val(from, 'BANKID') || val(from, 'BROKERID') || o.fid
  const externalId = [bank, id || `line-${o.lineOf(statement)}`].filter(Boolean).join(':')
  const digits = /(\d{2,4})\D*$/.exec(id)?.[1]
  const type = val(from, 'ACCTTYPE').toLowerCase()
  const word = kind === 'investment' ? 'Investment' : kind === 'credit' ? 'Card' : type ? type[0].toUpperCase() + type.slice(1).replace('mrkt', ' market').replace('line', ' line') : 'Account'
  if (!o.batch.accounts.some((a) => a.externalId === externalId)) o.batch.accounts.push({
    externalId, name: `${o.institutionName ? `${o.institutionName} ` : ''}${o.institutionName ? word.toLowerCase() : word}${digits ? ` ••${digits}` : ''}`,
    ...(digits ? { mask: digits } : {}), ...(kind ? { kind } : {}), ...(currency ? { currency } : {}),
    ...(o.institutionName ? { institution: { name: o.institutionName, kind: o.known?.kind ?? (kind === 'investment' ? 'brokerage' : kind === 'credit' ? 'card' : 'bank') } } : {}),
  })
  return externalId
}

const readBank = (o: Ofx, n: Node, account: string, currency: string, pending = false): SourceTransaction | null => {
  const r = reader(o)
  const reject = (message: string) => { o.batch.errors.push({ message, original: plain(n), location: o.where(n) }); return null }
  const corrects = val(n, 'CORRECTFITID')
  const withdraw = () => { o.batch.removed.push(corrects); (o.batch.removedAccounts ??= []).push(account) }
  if (corrects && /^delete$/i.test(val(n, 'CORRECTACTION'))) {
    withdraw()
    o.batch.warnings.push(`The institution withdrew transaction ${corrects}.`)
    return null
  }
  const rawDate = val(n, 'DTPOSTED') || val(n, 'DTTRAN') || val(n, 'DTUSER')
  const date = day(rawDate)
  if (!date) return reject(rawDate ? `"${rawDate.slice(0, 40)}" is not a valid date` : 'The date is missing')
  const raw = val(n, 'TRNAMT')
  const amount = r.cents(n, 'TRNAMT')
  if (amount === undefined) return reject(raw ? `"${raw.slice(0, 40)}" is not a valid amount` : 'The amount is missing')
  if (!amount) return reject('The amount is zero')
  // Only a correction that can be read takes the place of the older entry.
  if (corrects) withdraw()
  const id = val(n, 'FITID')
  checkId(o, account, id, r.doubt)
  const memo = tidy(val(n, 'MEMO'))
  const check = val(n, 'CHECKNUM')
  const description = tidy(val(n, 'NAME') || val(kid(n, 'PAYEE'), 'NAME')) || memo || (check ? `Check ${check}` : tidy(val(n, 'TRNTYPE'))) || 'No description'
  const used = day(val(n, 'DTUSER'))
  // CURRENCY means the amount is in that currency. ORIGCURRENCY means it was already converted.
  const other = val(kid(n, 'CURRENCY'), 'CURSYM').toUpperCase()
  const to = kid(n, 'BANKACCTTO') ?? kid(n, 'CCACCTTO')
  return {
    account, date, amount, description, original: plain(n), location: o.where(n), ...(used && used !== date ? { authorizedDate: used } : {}),
    ...(id ? { externalId: id } : {}), ...(other || currency ? { currency: other || currency } : {}), ...(memo && memo !== description ? { memo } : {}),
    ...(check ? { checkNumber: check } : {}), ...(to && val(to, 'ACCTID') ? { transferAccount: val(to, 'ACCTID') } : {}), ...(pending ? { pending: true } : {}), ...r.fields(),
  }
}

const readBankStatement = (o: Ofx, statement: Node) => {
  const from = kid(statement, 'BANKACCTFROM') ?? kid(statement, 'CCACCTFROM')
  const currency = val(statement, 'CURDEF').toUpperCase()
  const account = addAccount(o, from, statement, statement.name === 'CCSTMTRS' ? 'credit' : ACCOUNT_KINDS[val(from, 'ACCTTYPE').toUpperCase()], currency)
  for (const [list, tag, pending] of [['BANKTRANLIST', 'STMTTRN', false], ['BANKTRANLISTP', 'STMTTRNP', true]] as const) {
    for (const group of findAll(statement, list)) for (const n of group.children) {
      if (n.name !== tag) continue
      count(o)
      const t = readBank(o, n, account, currency, pending)
      if (t) o.batch.transactions.push(t)
    }
  }
  const ledger = kid(statement, 'LEDGERBAL')
  const available = kid(statement, 'AVAILBAL')
  if (ledger) {
    const r = reader(o)
    const balance = r.cents(ledger, 'BALAMT')
    const date = day(val(ledger, 'DTASOF')) ?? day(val(kid(statement, 'BANKTRANLIST'), 'DTEND'))
    const free = available ? r.cents(available, 'BALAMT') : undefined
    if (balance === undefined || !date) o.batch.errors.push({ message: `The balance has no valid ${date ? 'amount' : 'date'}`, original: plain(ledger), location: o.where(ledger) })
    else o.batch.balances.push({ account, date, balance, role: 'closing', original: { LEDGERBAL: plain(ledger), ...(available ? { AVAILBAL: plain(available) } : {}) }, location: o.where(ledger), ...(free !== undefined ? { available: free } : {}), ...(currency ? { currency } : {}), ...r.fields() })
  }
}

const readInvestmentStatement = (o: Ofx, statement: Node) => {
  const currency = val(statement, 'CURDEF').toUpperCase()
  const account = addAccount(o, kid(statement, 'INVACCTFROM'), statement, 'investment', currency)
  const asOf = day(val(statement, 'DTASOF'))
  let withoutPayroll = 0

  for (const n of kid(statement, 'INVTRANLIST')?.children ?? []) {
    if (n.name === 'DTSTART' || n.name === 'DTEND') continue
    count(o)
    if (n.name === 'INVBANKTRAN') {
      const t = kid(n, 'STMTTRN')
      const read = t && readBank(o, t, account, currency)
      if (!read) continue
      const type = val(t, 'TRNTYPE').toUpperCase()
      const source = SOURCES[(val(n, 'INV401KSOURCE') || val(t, 'INV401KSOURCE')).toUpperCase()]
      const kind: ActivityKind | undefined = type === 'INT' ? 'interest' : type === 'DIV' ? 'dividend' : type === 'FEE' || type === 'SRVCHG' ? 'fee'
        : source && read.amount > 0 ? 'contribution' : type === 'XFER' ? (read.amount < 0 ? 'transfer-out' : 'transfer-in') : undefined
      if (!kind) { o.batch.transactions.push(read); continue }
      const { amount, authorizedDate: _a, memo: _m, checkNumber: _n, transferAccount: _t, pending: _p, ...rest } = read
      o.batch.activities.push({ ...rest, kind, cash: amount, ...(source ? { contribution: source } : {}) })
      continue
    }
    const activity = readInvestment(o, n, account, currency)
    if (activity) {
      o.batch.activities.push(activity.record)
      if (activity.unpaid) withoutPayroll++
    }
  }
  if (withoutPayroll) o.batch.warnings.push(`${withoutPayroll} plan ${withoutPayroll === 1 ? 'purchase names' : 'purchases name'} a contribution source but no payroll date. Fund exchanges look the same, so they were kept as purchases.`)

  readPositions(o, statement, account, asOf, currency)
  readPlan(o, statement, account, asOf, currency)
}

function readInvestment(o: Ofx, n: Node, account: string, statementCurrency: string): { record: SourceActivity; unpaid: boolean } | null {
  const body = kid(n, 'INVBUY') ?? kid(n, 'INVSELL') ?? n
  const tran = kid(body, 'INVTRAN') ?? kid(n, 'INVTRAN')
  const original = { [n.name]: plain(n) }
  const reject = (message: string) => { o.batch.errors.push({ message, original, location: o.where(n) }); return null }
  const r = reader(o)
  const rawDate = val(tran, 'DTTRADE')
  const date = day(rawDate)
  if (!date) return reject(rawDate ? `"${rawDate.slice(0, 40)}" is not a valid date` : 'The trade date is missing')
  const id = val(tran, 'FITID')
  checkId(o, account, id, r.doubt)
  if (val(tran, 'REVERSALFITID')) r.doubt(`This reverses transaction ${val(tran, 'REVERSALFITID')}.`, 0.5)
  const security = securityOf(o, kid(body, 'SECID'))
  const settlementDate = day(val(tran, 'DTSETTLE'))
  const memo = tidy(val(tran, 'MEMO'))
  const units = r.number(body, 'UNITS')
  let price = r.number(body, 'UNITPRICE')
  const total = r.cents(body, 'TOTAL')
  const costs = ['COMMISSION', 'TAXES', 'FEES', 'LOAD', 'PENALTY', 'WITHHOLDING', 'STATEWITHHOLDING'].map((f) => r.cents(body, f))
  // Withheld tax and penalties reduce the proceeds but are not trading fees.
  const fees = costs.slice(0, 4).filter((c): c is number => c !== undefined)
  const accrued = r.cents(body, 'ACCRDINT') ?? r.cents(n, 'ACCRDINT')
  const sourceName = val(body, 'INV401KSOURCE').toUpperCase()
  const source = SOURCES[sourceName]
  if (sourceName && !source) r.doubt(`The plan source ${sourceName} does not say who contributed.`)
  // As for bank entries, ORIGCURRENCY means the amounts were already converted.
  const currency = val(kid(body, 'CURRENCY'), 'CURSYM').toUpperCase() || statementCurrency
  const stated = r.number(n, 'SHPERCTRCT')
  const multiplier = stated && !isZero(stated) ? stated : o.contracts.get(idOf(kid(body, 'SECID')))

  let kind: ActivityKind = 'other'
  let cash: Cents | undefined = total
  let ratio: Decimal | undefined
  let costBasis: Cents | undefined
  let unpaid = false
  const income = val(n, 'INCOMETYPE').toUpperCase()
  if (/^BUY/.test(n.name)) {
    kind = 'buy'
    const type = val(n, 'BUYTYPE').toUpperCase()
    if (/COVER|CLOSE/.test(type)) r.doubt('This closes a short position, which needs checking.', 0.5)
    if (kid(body, 'DTPAYROLL') && source) {
      kind = 'contribution'
      // Payroll money buys the shares directly, so no cash is left in the account.
      if (total) costBasis = Math.abs(total)
      cash = 0
    } else if (source) unpaid = true
    if (cash && cash > 0) r.doubt('The amount has the opposite sign of a purchase. It may be a correction.', 0.5)
  } else if (/^SELL/.test(n.name)) {
    kind = 'sell'
    if (/SHORT|OPEN/.test(val(n, 'SELLTYPE').toUpperCase())) r.doubt('This opens a short position, which needs checking.', 0.5)
    if (cash && cash < 0) r.doubt('The amount has the opposite sign of a sale. It may be a correction.', 0.5)
  } else if (n.name === 'INCOME') kind = income === 'INTEREST' ? 'interest' : income === 'MISC' ? 'other' : 'dividend'
  else if (n.name === 'REINVEST') {
    kind = 'reinvest'
    // One OFX record is both the income and the purchase, so cash does not change.
    if (total) costBasis = Math.abs(total)
    cash = 0
  } else if (n.name === 'RETOFCAP') kind = 'return-of-capital'
  else if (n.name === 'MARGININTEREST') kind = 'interest'
  else if (n.name === 'INVEXPENSE') kind = 'fee'
  else if (n.name === 'SPLIT') {
    kind = 'split'
    const [top, bottom] = [r.number(n, 'NUMERATOR'), r.number(n, 'DENOMINATOR')]
    if (top && bottom && !isZero(top) && !isZero(bottom)) ratio = new Exact(top).div(bottom).toSignificantDigits(34).toFixed()
    else r.doubt('The file does not state the split ratio.', 0.5)
    cash = r.cents(n, 'FRACCASH')
  } else if (n.name === 'TRANSFER') {
    kind = /^out$/i.test(val(n, 'TFERACTION')) || isNegative(units) ? 'transfer-out' : 'transfer-in'
    cash = 0
    if (val(n, 'AVGCOSTBASIS')) r.doubt('The file states an average cost, but OFX does not say whether that is per share, so the cost was left open.')
  } else r.doubt(`${n.name} entries need checking.`, 0.5)

  const change = n.name === 'SPLIT' && r.number(n, 'NEWUNITS') && r.number(n, 'OLDUNITS')
    ? new Exact(r.number(n, 'NEWUNITS')!).minus(r.number(n, 'OLDUNITS')!).toFixed() : undefined
  const quantity = units ?? change
  // Without a ratio, only the units themselves can say which way a split went.
  const direction = kind !== 'split' || ratio || !quantity || isZero(quantity) ? undefined : isNegative(change ?? quantity) ? 'out' as const : change ? 'in' as const : undefined
  if (/^(BUY|SELL|REINVEST)/.test(n.name)) {
    if (!units || isZero(units)) r.doubt('The quantity is missing.', 0.5)
    if (total === undefined) r.doubt('The total is missing.', 0.7)
    if (n.name === 'BUYDEBT' || n.name === 'SELLDEBT') {
      if (price) { price = new Exact(price).div(100).toFixed(); r.doubt('The price is quoted per 100 of face value, so it was divided by 100.') }
    } else price = settlePrice(units, price, total, [...costs.filter((c): c is number => c !== undefined), ...(accrued ? [accrued] : [])], r.doubt, multiplier)
  }
  if (!security && kind !== 'interest' && kind !== 'fee' && kind !== 'other') r.doubt('The security is missing.', 0.5)
  const label = security?.symbol ?? security?.name
  const words: Partial<Record<ActivityKind, string>> = { buy: 'Buy', sell: 'Sell', dividend: /^CG/.test(income) ? 'Capital gain distribution' : 'Dividend', interest: 'Interest', reinvest: 'Reinvest', contribution: 'Contribution', fee: 'Fee', split: 'Split', 'return-of-capital': 'Return of capital', 'transfer-in': 'Transfer in', 'transfer-out': 'Transfer out' }
  return {
    unpaid,
    record: {
      account, date, kind, description: memo || [words[kind] ?? n.name, label].filter(Boolean).join(' '), original, location: o.where(n), ...(id ? { externalId: id } : {}),
      ...(security ? { security } : {}), ...(settlementDate ? { settlementDate } : {}), ...(quantity && !isZero(quantity) ? { quantity: new Exact(quantity).abs().toFixed() } : {}),
      ...(price ? { price } : {}), ...(fees.length ? { fee: fees.reduce((s, f) => s + Math.abs(f), 0) } : {}), ...(cash !== undefined ? { cash } : {}),
      ...(ratio ? { ratio } : {}), ...(direction ? { direction } : {}), ...(costBasis !== undefined ? { costBasis } : {}), ...(source ? { contribution: source } : {}), ...(currency ? { currency } : {}), ...(multiplier ? { multiplier } : {}),
      ...(/^CG/.test(income) ? { capitalGain: income === 'CGLONG' ? 'long' : income === 'CGSHORT' ? 'short' : 'unspecified' } : {}), ...r.fields(),
    },
  }
}

function readPositions(o: Ofx, statement: Node, account: string, asOf: ISODate | undefined, currency: string) {
  const positions = new Map<string, { nodes: Node[]; holding: SourceHolding }>()
  for (const n of kid(statement, 'INVPOSLIST')?.children ?? []) {
    count(o)
    const pos = kid(n, 'INVPOS')
    if (!pos) continue
    const r = reader(o)
    const reject = (message: string) => o.batch.errors.push({ message, original: { [n.name]: plain(n) }, location: o.where(n) })
    const security = securityOf(o, kid(pos, 'SECID'))
    if (!security) { reject('The security is missing'); continue }
    let quantity = r.number(pos, 'UNITS')
    if (quantity === undefined && val(pos, 'UNITS')) { reject(`"${val(pos, 'UNITS').slice(0, 40)}" is not a valid quantity`); continue }
    const value = r.cents(pos, 'MKTVAL')
    if (quantity === undefined) {
      if (value === undefined) { reject('The quantity and the value are missing'); continue }
      r.doubt(NO_QUANTITY)
    }
    const date = asOf ?? day(val(pos, 'DTPRICEASOF'))
    if (!date) { reject('The date of the position is missing'); continue }
    if (/^short$/i.test(val(pos, 'POSTYPE')) && quantity && !isNegative(quantity)) quantity = new Exact(quantity).neg().toFixed()
    let price = r.number(pos, 'UNITPRICE')
    if (n.name === 'POSDEBT') { if (price) { price = new Exact(price).div(100).toFixed(); r.doubt('The price is quoted per 100 of face value, so it was divided by 100.') } }
    else price = settlePrice(quantity, price, value, [], r.doubt, o.contracts.get(idOf(kid(pos, 'SECID'))))
    const holding: SourceHolding = {
      account, security, date, original: { [n.name]: plain(n) }, location: o.where(n), ...(quantity !== undefined ? { quantity } : {}), ...(price ? { price } : {}), ...(value !== undefined ? { value } : {}),
      ...(security.assetClass ? { assetClass: security.assetClass } : {}), ...r.fields(),
    }
    // Plans list one fund once per money source. The account holds the sum.
    const key = `${idOf(kid(pos, 'SECID'))}|${val(pos, 'POSTYPE').toUpperCase()}`
    const same = positions.get(key)
    if (!same) { positions.set(key, { nodes: [n], holding }); continue }
    same.nodes.push(n)
    const sum = same.holding
    const merged: SourceHolding = { ...sum, original: same.nodes.map((x) => ({ [x.name]: plain(x) })) }
    // A sum is only known when every part is.
    if (sum.quantity !== undefined && quantity !== undefined) merged.quantity = new Exact(sum.quantity).plus(quantity).toFixed()
    else delete merged.quantity
    if (sum.value !== undefined && value !== undefined) merged.value = sum.value + value
    else delete merged.value
    if (sum.price !== price) delete merged.price
    const confidence = Math.min(sum.confidence ?? 1, holding.confidence ?? 1)
    if (confidence < 1) merged.confidence = confidence
    merged.warnings = [...new Set([...(sum.warnings ?? []), ...(holding.warnings ?? []), 'The file lists this security more than once. The entries were added together.'])]
    same.holding = merged
  }
  const holdings = [...positions.values()].map((p) => p.holding)
  o.batch.holdings.push(...holdings)

  const inv = kid(statement, 'INVBAL')
  if (!inv) return
  const r = reader(o)
  const cash = r.cents(inv, 'AVAILCASH')
  if (cash && asOf) {
    if (holdings.some((h) => h.value === cash)) o.batch.warnings.push('The available cash equals the value of a listed position, so it was not added again.')
    else {
      if (holdings.some((h) => h.security.kind === 'cash' || h.assetClass === 'cash')) r.doubt('The account also lists a money market position. Check that this cash is not counted twice.', 0.7)
      o.batch.holdings.push({ account, security: { name: 'Cash', kind: 'cash', ...(currency ? { currency } : {}) }, date: asOf, value: cash, assetClass: 'cash', original: { INVBAL: plain(inv) }, location: o.where(inv), ...r.fields() })
    }
  }
  const margin = r.cents(inv, 'MARGINBALANCE')
  if (margin) o.batch.warnings.push('The account has a margin balance, which is kept only in the original file.')
}

function readPlan(o: Ofx, statement: Node, account: string, asOf: ISODate | undefined, currency: string) {
  const balances = kid(statement, 'INV401KBAL')
  const plan = kid(statement, 'INV401K')
  if (balances && asOf) {
    const r = reader(o)
    const total = r.cents(balances, 'TOTAL')
    if (total !== undefined) o.batch.balances.push({ account, date: asOf, balance: total, role: 'current', original: { INV401KBAL: plain(balances) }, location: o.where(balances), ...(currency ? { currency } : {}), ...r.fields() })
  }
  const when = asOf
  if (!when || (!plan && !balances)) return
  const r = reader(o)
  const record: SourceRetirement = { account, asOf: when, original: { ...(plan ? { INV401K: plain(plan) } : {}), ...(balances ? { INV401KBAL: plain(balances) } : {}) }, location: o.where((plan ?? balances)!) }

  const sources: NonNullable<SourceRetirement['sources']> = []
  for (const [name, source] of Object.entries(SOURCES)) {
    const balance = r.cents(balances, name)
    if (balance !== undefined) sources.push({ source, balance })
  }
  if (sources.length) record.sources = sources
  if (r.cents(balances, 'OTHERVEST') || r.cents(balances, 'OTHERNONVEST')) r.doubt('Balances that do not say who contributed are kept in the original data only.')

  const steps = findAll(plan ?? { name: '', value: '', children: [], at: 0 }, 'VESTINFO').map((v) => {
    const raw = val(v, 'VESTPCT')
    const percent = parseNumber(raw.replace('%', ''), o.mark.decimal)
    const ratio = percent === null ? undefined : new Exact(percent).div(100)
    if (!ratio || ratio.lt(0) || ratio.gt(1)) { o.batch.errors.push({ message: `"${raw.slice(0, 40)}" is not a valid vested percentage`, original: plain(v), location: o.where(v) }); return null }
    return { date: day(val(v, 'VESTDATE')), ratio: ratio.toFixed() }
  }).filter((s) => s !== null)
  // Without a date the percentage applies now. Later dates are the plan's schedule.
  const current = steps.filter((s) => !s.date || s.date <= when).sort((a, b) => (a.date ?? when).localeCompare(b.date ?? when)).at(-1)
  if (current) record.vestedRatio = current.ratio
  const dated = steps.filter((s) => s.date)
  const hired = day(val(plan, 'DATEOFHIRE'))
  if (dated.length) {
    // OFX gives dates and the schedule needs years of service. Only exact anniversaries convert without guessing.
    if (hired && dated.every((s) => s.date!.slice(4) === hired.slice(4) && s.date! >= hired))
      record.vestingSchedule = dated.map((s) => ({ years: Number(s.date!.slice(0, 4)) - Number(hired.slice(0, 4)), ratio: s.ratio })).sort((a, b) => a.years - b.years)
    else if (dated.length > 1 || dated[0].date! > when) r.doubt('The vesting dates cannot be written as years of service, so the schedule is kept in the original data only.')
  }
  const match = r.number(plan, 'MATCHPCT')
  if (match) record.matchFormula = `Employer match ${match}%${val(plan, 'MAXMATCHAMT') ? `, at most ${val(plan, 'MAXMATCHAMT').slice(0, 40)}` : ''}`
  if (kid(plan, 'YEARTODATE')) r.doubt('Year-to-date totals are kept in the original data only.')

  if (record.sources || record.vestedRatio !== undefined || record.vestingSchedule || record.matchFormula) o.batch.retirement.push({ ...record, ...r.fields() })
  else o.batch.warnings.push(...(r.fields().warnings ?? []))
}

export const readOfx = (input: string, file: string, limits: Limits): FileBatch => {
  checkCells(countOf(input, '<'), limits.cells)
  const batch = emptyFileBatch()
  // CDATA is unwrapped in place, keeping its line breaks so line numbers stay right.
  const text = input.includes('<![CDATA[') ? input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')) : input
  if (!/<OFX>/i.test(text)) throw new ImportError('malformed', 'The file has no OFX data. Download it again.')
  const { root, complete } = parseTree(text)
  if (!complete) batch.warnings.push('The file ends early, so records may be missing. Download it again if anything is absent.')

  const breaks: number[] = []
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) breaks.push(i)
  const lineOf = (n: Node) => {
    let low = 0
    let high = breaks.length
    while (low < high) { const mid = (low + high) >> 1; if (breaks[mid] < n.at) low = mid + 1; else high = mid }
    return low + 1
  }

  const samples: string[] = []
  for (const m of text.matchAll(/<(?:TRNAMT|TOTAL|BALAMT|MKTVAL)>\s*([^<\r\n]*)/gi)) if (samples.push(m[1]) > 20_000) break
  const mark = detectDecimalMark(samples)
  if (mark.ambiguous) batch.warnings.push('The amounts use both a comma and a point, or could be read either way. Check them.')

  const signon = find(root, 'SONRS')
  const org = val(find(signon, 'FI'), 'ORG')
  const known = institutionIn(org)
  const o: Ofx = {
    batch, limits, lineOf, where: (n) => ({ file, row: lineOf(n) }), mark, fid: val(find(signon, 'FI'), 'FID'), institutionName: known?.name ?? org, known,
    securities: new Map(), contracts: new Map(), seen: new Map(), records: 0,
  }
  for (const status of findAll(root, 'STATUS')) {
    const code = val(status, 'CODE')
    if (/^error$/i.test(val(status, 'SEVERITY')) || (code && Number(code) >= 2000)) batch.errors.push({ message: `The institution reported a problem: ${tidy(val(status, 'MESSAGE')) || `code ${code}`}`, original: plain(status), location: o.where(status) })
  }
  readSecurities(o, root)
  for (const statement of [...findAll(root, 'STMTRS'), ...findAll(root, 'CCSTMTRS')]) readBankStatement(o, statement)
  for (const statement of findAll(root, 'INVSTMTRS')) readInvestmentStatement(o, statement)
  batch.securities = [...o.securities.values()]
  if (!batch.accounts.length && !batch.errors.length) batch.warnings.push('The file contains no statements.')
  return batch
}
