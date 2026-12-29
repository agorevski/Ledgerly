import type { ActivityKind, Cents, Decimal, Security } from '@/core/types'
import { AMBIGUOUS_DATES, detectDateOrder, parseDate, tidy } from './dates'
import type { DateOrder } from './dates'
import type { SourceAccountInfo, SourceActivity, SourceSecurity, SourceTransaction } from '../core/types'
import { emptyFileBatch, settlePrice } from './apply'
import { checkCells, checkRows } from './errors'
import type { Limits } from './errors'
import { abs, detectDecimalMark, Exact, isZero, parseNumber, toCents } from './numbers'
import { securityKind } from './securities'
import { countLines } from './text'
import type { FileBatch } from './types'

export const isQif = (head: string) => /^\uFEFF?\s*!(type|account|option|clear)\b/i.test(head)

type Split = NonNullable<SourceTransaction['splits']>[number]
interface Entry { line: number; fields: string[]; account: string }
const KINDS: Record<string, SourceAccountInfo['kind']> = { bank: 'checking', ccard: 'credit', cash: 'cash', invst: 'investment', port: 'investment', '401(k)/403(b)': 'investment', 'oth a': 'asset', 'oth l': 'loan' }

/** kind, and which way cash moves. An X at the end means the cash came from or went to another account. */
const ACTIONS: Record<string, { kind: ActivityKind; cash: 1 | -1 | 0; review?: string }> = {
  buy: { kind: 'buy', cash: -1 }, sell: { kind: 'sell', cash: 1 }, div: { kind: 'dividend', cash: 1 }, intinc: { kind: 'interest', cash: 1 },
  cglong: { kind: 'dividend', cash: 1 }, cgshort: { kind: 'dividend', cash: 1 }, cgmid: { kind: 'dividend', cash: 1 },
  reinvdiv: { kind: 'reinvest', cash: 0 }, reinvint: { kind: 'reinvest', cash: 0 }, reinvlg: { kind: 'reinvest', cash: 0 }, reinvsh: { kind: 'reinvest', cash: 0 }, reinvmd: { kind: 'reinvest', cash: 0 },
  shrsin: { kind: 'transfer-in', cash: 0 }, shrsout: { kind: 'transfer-out', cash: 0 }, stksplit: { kind: 'split', cash: 0 },
  rtrncap: { kind: 'return-of-capital', cash: 1 }, miscinc: { kind: 'other', cash: 1 }, miscexp: { kind: 'fee', cash: -1 }, margint: { kind: 'interest', cash: -1 },
  xin: { kind: 'transfer-in', cash: 1 }, xout: { kind: 'transfer-out', cash: -1 }, contrib: { kind: 'contribution', cash: 1 }, withdrw: { kind: 'distribution', cash: -1 },
  shtsell: { kind: 'sell', cash: 1, review: 'This opens a short position, which needs checking.' }, cvrshrt: { kind: 'buy', cash: -1, review: 'This closes a short position, which needs checking.' },
  grant: { kind: 'other', cash: 0, review: 'Employee stock events need checking.' }, vest: { kind: 'other', cash: 0, review: 'Employee stock events need checking.' },
  exercise: { kind: 'other', cash: 0, review: 'Employee stock events need checking.' }, exercis: { kind: 'other', cash: 0, review: 'Employee stock events need checking.' }, expire: { kind: 'other', cash: 0, review: 'Employee stock events need checking.' },
}

const GAINS: Record<string, SourceActivity['capitalGain']> = { cglong: 'long', reinvlg: 'long', cgshort: 'short', reinvsh: 'short', cgmid: 'unspecified', reinvmd: 'unspecified' }

/** Old files write prices as fractions, such as "150 1/2". Only denominators with an exact decimal form are accepted. */
const readPrice = (s: string, decimal: '.' | ','): Decimal | null => {
  const m = /^(?:(\d+)[ -])?(\d{1,3})\/(2|4|8|16|32|64|128|256)$/.exec(s.trim())
  return m ? new Exact(m[2]).div(m[3]).plus(m[1] ?? 0).toFixed() : parseNumber(s, decimal)
}

const field = (e: Entry, code: string) => e.fields.find((f) => f[0] === code)?.slice(1).trim() ?? ''

/** "Food:Dining/Class" keeps the category; "[Savings]" is a transfer. */
const readCategory = (s: string): { category?: string; transferAccount?: string } => {
  const transfer = /^\[(.+?)\]/.exec(s.trim())
  if (transfer) return { transferAccount: transfer[1].trim() }
  const category = tidy(s.split('/')[0])
  return category ? { category } : {}
}

/** One bank, card or cash register entry. Opening balances are read separately. */
const readCash = (e: Entry, file: string, dateOrder: DateOrder, decimal: '.' | ',', errors: FileBatch['errors'], notes: string[]): Omit<SourceTransaction, 'account'> | undefined => {
  const original = e.fields
  const location = { file, row: e.line }
  const fail = (message: string) => { errors.push({ message, original, location }); return undefined }
  const rawDate = field(e, 'D')
  const date = parseDate(rawDate, dateOrder)
  if (!date) return fail(rawDate ? `"${rawDate}" is not a valid date` : 'The date is missing')
  const payee = tidy(field(e, 'P'))
  if (/^opening balance$/i.test(payee)) return
  const warnings: string[] = []
  const cents = (raw: string) => {
    const v = parseNumber(raw, decimal)
    const c = v === null ? null : toCents(v)
    if (c && !c.exact) warnings.push(`${raw} was rounded to whole cents.`)
    return c?.cents ?? null
  }
  const rawAmount = field(e, 'T') || field(e, 'U')
  const amount = cents(rawAmount)
  if (amount === null) return fail(rawAmount ? `"${rawAmount}" is not a valid amount` : 'The amount is missing')
  if (!amount) return fail('The amount is zero')

  const splits: Split[] = []
  let badSplit = false
  for (const f of e.fields) {
    const value = f.slice(1).trim()
    const last = splits[splits.length - 1]
    if (f[0] === 'S') {
      const c = readCategory(value)
      splits.push({ amount: 0, ...(c.category ? { category: c.category } : {}) })
      // One transaction cannot be part spending and part transfer.
      if (c.transferAccount) badSplit = true
    } else if (f[0] === 'E' && last) last.note = tidy(value)
    else if (f[0] === '$' && last) {
      const part = cents(value)
      if (part === null) badSplit = true
      else last.amount = part
    }
  }
  if (splits.length && (badSplit || splits.reduce((s, x) => s + x.amount, 0) !== amount)) {
    notes.push(`Line ${e.line}: the split could not be used, so "${payee || 'this transaction'}" is imported as a single amount.`)
    splits.length = 0
  }
  const memo = tidy(field(e, 'M'))
  const checkNumber = field(e, 'N')
  return {
    date, amount, description: payee || memo || 'Unknown payee', original, location,
    ...(payee && memo ? { memo } : {}), ...(checkNumber ? { checkNumber } : {}),
    ...(splits.length ? { splits } : readCategory(field(e, 'L'))), ...(warnings.length ? { warnings } : {}),
  }
}

export const readQif = (text: string, file: string, limits: Limits, options: { dateOrder?: DateOrder; fallbackDateOrder?: 'mdy' | 'dmy' } = {}): FileBatch => {
  checkCells(countLines(text), limits.cells)
  const batch = emptyFileBatch()
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const cash: Entry[] = []
  const trades: Entry[] = []
  const lists: Entry[] = []
  const prices: { line: number; text: string }[] = []
  const kinds = new Map<string, SourceAccountInfo['kind']>()
  let mode: 'cash' | 'account' | 'invst' | 'security' | 'prices' | 'skip' = 'cash'
  let account = ''
  let fields: string[] = []
  let start = 1
  let records = 0
  const skipped = new Set<string>()
  const end = () => {
    if (!fields.length) return
    checkRows(++records, limits.rows)
    const entry = { line: start, fields, account }
    if (mode === 'cash') cash.push(entry)
    else if (mode === 'invst') trades.push(entry)
    else if (mode === 'security') lists.push(entry)
    else if (mode === 'account') {
      const name = fields.find((f) => f[0] === 'N')?.slice(1).trim()
      const type = fields.find((f) => f[0] === 'T')?.slice(1).trim().toLowerCase()
      if (name) { account = name; if (type) kinds.set(name, KINDS[type]) }
    }
    fields = []
  }
  lines.forEach((raw, i) => {
    const s = raw.trimEnd()
    if (!s.trim()) return
    if (s[0] === '!') {
      end()
      if (/^!(option|clear)/i.test(s)) return
      const type = /^!type:\s*(.+)$/i.exec(s)?.[1].toLowerCase() ?? ''
      if (/^!account/i.test(s)) mode = 'account'
      else if (/^(bank|ccard|cash|oth)/.test(type)) mode = 'cash'
      else if (/^(invst|port|401)/.test(type)) mode = 'invst'
      else if (/^security/.test(type)) mode = 'security'
      else if (/^prices?/.test(type)) mode = 'prices'
      else { mode = 'skip'; skipped.add(s.slice(1, 40)) }
      if ((mode === 'cash' || mode === 'invst') && account && !kinds.has(account)) kinds.set(account, KINDS[type.trim()])
      if (!account && (mode === 'cash' || mode === 'invst')) kinds.set('', KINDS[type.trim()])
    } else if (s[0] === '^') end()
    else if (mode === 'prices') { checkRows(++records, limits.rows); prices.push({ line: i + 1, text: s }) }
    else {
      if (!fields.length) start = i + 1
      fields.push(s)
    }
  })
  end()
  const lists401 = [...skipped].filter((s) => !/^type:\s*(cat|class|tag|budget|memorized)/i.test(s))
  if (lists401.length) batch.warnings.push(`Sections that are not transactions were left out: ${lists401.join(', ')}.`)

  const all = [...cash, ...trades]
  const priceDates = prices.map((p) => /"\s*([^"]*\d[^"]*)"\s*$/.exec(p.text)?.[1] ?? p.text.split(',').at(-1)!.replace(/"/g, ''))
  const detected = detectDateOrder([...all.map((e) => field(e, 'D')), ...priceDates].filter(Boolean), options.fallbackDateOrder)
  const dateOrder = options.dateOrder ?? detected.order
  const ambiguous = !options.dateOrder && detected.ambiguous
  if (ambiguous) batch.warnings.push(AMBIGUOUS_DATES)
  const unclear = (raw: string) => ambiguous && detectDateOrder([raw]).ambiguous
  const AMBIGUOUS_DAY = 'The day and month of this date could be the other way round.'

  const accountFor = (name: string) => {
    const externalId = `qif:${name || 'untitled'}`
    if (!batch.accounts.some((a) => a.externalId === externalId)) {
      // QIF calls checking and savings accounts both "Bank", so only the name can tell.
      const stated = kinds.get(name)
      const kind = stated === 'checking' && /\bsavings?\b/i.test(name) && !/\bchecking\b/i.test(name) ? 'savings' : stated
      batch.accounts.push({ externalId, name: name || file, ...(kind ? { kind } : {}) })
      if (!name) batch.warnings.push('The file does not say which account it belongs to.')
    }
    return externalId
  }

  const mark = detectDecimalMark(all.flatMap((e) => e.fields.filter((f) => 'TU$O'.includes(f[0])).map((f) => f.slice(1))))
  const notes: string[] = []
  for (const e of cash) {
    const t = readCash(e, file, dateOrder, mark.decimal, batch.errors, notes)
    if (!t) continue
    const doubt = unclear(field(e, 'D'))
    batch.transactions.push({ account: accountFor(e.account), ...t, ...(doubt ? { confidence: 0.5, warnings: [...t.warnings ?? [], AMBIGUOUS_DAY] } : {}) })
  }
  batch.warnings.push(...notes)

  for (const e of cash) {
    if (!/^opening balance$/i.test(tidy(field(e, 'P')))) continue
    const date = parseDate(field(e, 'D'), dateOrder)
    const amount = parseNumber(field(e, 'T') || field(e, 'U'), mark.decimal)
    const c = amount === null ? null : toCents(amount)
    if (date && c) batch.balances.push({ account: accountFor(e.account), date, balance: c.cents, role: 'opening', original: e.fields, location: { file, row: e.line }, ...(unclear(field(e, 'D')) ? { confidence: 0.5, warnings: [AMBIGUOUS_DAY] } : {}) })
    else batch.errors.push({ message: 'The opening balance could not be read', original: e.fields, location: { file, row: e.line } })
  }

  const securities = new Map<string, SourceSecurity>()
  const bySymbol = new Map<string, SourceSecurity>()
  for (const e of lists) {
    const name = tidy(field(e, 'N'))
    const symbol = field(e, 'S')
    if (!name) { batch.errors.push({ message: 'The security has no name', original: e.fields, location: { file, row: e.line } }); continue }
    const kind: Security['kind'] | undefined = securityKind(field(e, 'T'))
    const s: SourceSecurity = { name, ...(symbol ? { symbol } : {}), ...(kind ? { kind } : {}) }
    securities.set(name.toLowerCase(), s)
    if (symbol) bySymbol.set(symbol.toUpperCase(), s)
  }

  for (const e of trades) {
    const original = e.fields
    const location = { file, row: e.line }
    const reject = (message: string) => { batch.errors.push({ message, original, location }) }
    const warnings: string[] = []
    let confidence = mark.ambiguous ? 0.5 : 1
    const doubt = (m: string, c = 1) => { warnings.push(m); confidence = Math.min(confidence, c) }
    const rawDate = field(e, 'D')
    const date = parseDate(rawDate, dateOrder)
    if (!date) { reject(rawDate ? `"${rawDate.slice(0, 40)}" is not a valid date` : 'The date is missing'); continue }
    if (unclear(rawDate)) doubt(AMBIGUOUS_DAY, 0.5)

    const action = field(e, 'N').toLowerCase().replace(/\s+/g, '')
    if (action === 'reminder') { batch.warnings.push(`A reminder on line ${e.line} was left out.`); continue }
    const crossing = action.length > 1 && !ACTIONS[action] && action.endsWith('x') && !!ACTIONS[action.slice(0, -1)]
    let rule = ACTIONS[crossing ? action.slice(0, -1) : action]
    const money = (code: string): Cents | undefined | null => {
      const raw = field(e, code)
      if (!raw) return undefined
      const v = parseNumber(raw, mark.decimal)
      const c = v === null ? null : toCents(v)
      if (c && !c.exact) doubt(`${raw} was rounded to whole cents.`)
      return c ? c.cents : null
    }
    const amount = money('T') ?? money('U')
    if (amount === null) { reject(`"${(field(e, 'T') || field(e, 'U')).slice(0, 40)}" is not a valid amount`); continue }
    const memo = tidy(field(e, 'M'))
    const payee = tidy(field(e, 'P'))
    if (!rule && (action === 'cash' || !action) && amount) {
      // A plain cash entry inside an investment account.
      const category = tidy(field(e, 'L'))
      const other = /^\[(.+)\]/.exec(category)?.[1]
      batch.transactions.push({ account: accountFor(e.account), date, amount, description: payee || memo || 'Cash', original, location, ...(memo && payee ? { memo } : {}), ...(other ? { transferAccount: other } : category ? { category } : {}), ...(confidence < 1 ? { confidence } : {}), ...(warnings.length ? { warnings } : {}) })
      continue
    }
    if (!rule) { rule = { kind: 'other', cash: 0 }; doubt(`The action "${field(e, 'N').slice(0, 40)}" was not recognised.`, 0.5) }
    if (rule.review) doubt(rule.review, 0.5)

    const read = (code: string, what: string, parse = (s: string) => parseNumber(s, mark.decimal)) => {
      const raw = field(e, code)
      const v = raw ? parse(raw) : undefined
      if (v === null) doubt(`The ${what} "${raw.slice(0, 40)}" is not a valid number.`, 0.5)
      return v ?? undefined
    }
    let quantity = read('Q', 'quantity')
    let price = read('I', 'price', (s) => readPrice(s, mark.decimal))
    const fee = money('O')
    if (fee === null) doubt('The commission is not a valid number.', 0.5)
    const name = tidy(field(e, 'Y'))
    const security = name ? securities.get(name.toLowerCase()) ?? { name } : undefined
    if (security) securities.set(name.toLowerCase(), security)
    const trading = rule.kind === 'buy' || rule.kind === 'sell' || rule.kind === 'reinvest'
    if (!security && (trading || rule.kind === 'split' || action.startsWith('shrs'))) doubt('The security is missing.', 0.5)
    if (trading) {
      if (!quantity || isZero(quantity)) doubt('The quantity is missing.', 0.5)
      if (amount === undefined) doubt('The amount is missing.', 0.7)
      price = settlePrice(quantity, price, amount ?? undefined, fee ? [fee] : [], doubt)
    }
    let ratio: Decimal | undefined
    if (rule.kind === 'split') {
      // Quicken writes new shares per ten old ones.
      if (quantity && !isZero(quantity)) { ratio = new Exact(abs(quantity)).div(10).toFixed(); doubt(`The split was read as ${ratio} new shares for each old one. Check it.`, 0.8) }
      else doubt('The file does not state the split ratio.', 0.5)
      quantity = undefined
    } else if (rule.kind === 'other' && amount && rule.cash === 0) doubt('The file does not say whether this is money in or out.', 0.5)
    if (amount === undefined && !quantity && rule.kind !== 'split') { reject('The row has no quantity or amount'); continue }

    // Expenses and income keep a printed minus sign, which marks a correction.
    const flow = amount === undefined ? (rule.cash === 0 && rule.kind !== 'other' ? 0 : undefined) : rule.cash === 0 ? (rule.kind === 'other' ? undefined : 0) : amount * rule.cash || 0
    if (amount !== undefined && amount < 0 && rule.cash) doubt('The amount is negative for this action. It may be a correction.', 0.7)
    const id = accountFor(e.account)
    const activity: SourceActivity = {
      account: id, date, kind: rule.kind, description: [field(e, 'N'), name || payee, memo].filter(Boolean).join(' ') || 'No description', original, location,
      ...(security ? { security } : {}), ...(quantity && !isZero(quantity) ? { quantity: abs(quantity) } : {}), ...(price ? { price } : {}),
      ...(fee ? { fee: Math.abs(fee) } : {}), ...(flow !== undefined ? { cash: flow } : {}), ...(ratio ? { ratio } : {}),
      ...(GAINS[crossing ? action.slice(0, -1) : action] ? { capitalGain: GAINS[crossing ? action.slice(0, -1) : action] } : {}),
      ...(rule.kind === 'reinvest' && amount ? { costBasis: Math.abs(amount) } : {}), ...(confidence < 1 ? { confidence } : {}), ...(warnings.length ? { warnings } : {}),
    }
    batch.activities.push(activity)
    if (crossing && flow && !['transfer-in', 'transfer-out', 'contribution', 'distribution'].includes(rule.kind)) {
      const other = /^\[(.+)\]/.exec(field(e, 'L'))?.[1] ?? 'another account'
      const moved = money('$') || flow
      // The cash never stayed here, so the other half of the movement is recorded as well.
      batch.activities.push({ account: id, date, kind: flow > 0 ? 'transfer-out' : 'transfer-in', cash: flow > 0 ? -Math.abs(moved) : Math.abs(moved), description: `Transfer ${flow > 0 ? 'to' : 'from'} ${other}`, original, location, ...(confidence < 1 ? { confidence } : {}) })
    }
  }

  prices.forEach((p, i) => {
    const m = /^\s*"?([^",]+)"?\s*,\s*"?([^",]*(?:,\d+)?)"?\s*,/.exec(p.text)
    const location = { file, row: p.line }
    const date = parseDate(priceDates[i], dateOrder)
    const price = m && m[2].trim() ? readPrice(m[2].trim(), mark.decimal === ',' && !/\./.test(m[2]) ? ',' : '.') : null
    if (!m || !date || !price) { batch.errors.push({ message: 'The price could not be read', original: p.text, location }); return }
    const symbol = m[1].trim()
    batch.prices.push({ security: bySymbol.get(symbol.toUpperCase()) ?? { name: symbol, symbol }, date, price, original: p.text, location })
  })
  batch.securities = [...securities.values()]
  if (!records) batch.warnings.push('The file contains no records.')
  return batch
}
