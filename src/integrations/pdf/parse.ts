import { addDays } from '@/core/dates'
import type { AccountKind, ActivityKind, Cents, Decimal, ISODate } from '@/core/types'
import { balanceSteps } from '../core/balances'
import { checkTotal, Exact, isNegative, isZero } from '../core/numbers'
import { isCusip, securityKind } from '../formats/securities'
import { CASH_SIGN, readAction, readContributionSource, UNCLEAR_DIRECTION, type ActionContext } from '../formats/actions'
import { readSigns } from '../formats/signs'
import { emptyBatch, type SourceAccountInfo, type SourceBatch, type SourceActivity, type SourceBalance, type SourceSecurity, type SourceTransaction } from '../core/types'
import {
  AVAILABLE, CARDHOLDER, CASH_CLOSING, CASH_OPENING, classify, CLOSING, CONTRIBUTION, CREDIT_LIMIT, FEES, findInstitution, GAIN,
  headerAt, isSummary, NET_CHANGE, NUMERIC, OPENING, readStyle, RETURN, sectionOf, VESTED, WITHDRAWAL, type Column, type Header, type Role, type Section,
} from './facts'
import { boxOf, linesOf, type PageText } from './layout'
import { cellsOf, tokenise, type Cell, type Style, type TLine, type Token } from './tokens'
import type { PdfImportResult, PdfReview, ReviewItem, StatementCheck, StatementFact, StatementKind, StatementReview } from './types'
import { normal, parseColumnMoney, parseNumber, resolveDate, type Money, type Period, type PrintedDate } from './values'

interface Row {
  lines: TLine[]
  date?: PrintedDate
  second?: { role: 'posted' | 'settle'; date: PrintedDate }
  carried: boolean
  desc: string[]
  descX: number
  symbol?: string
  type?: string
  check?: string
  values: Map<Role, Token>
  section: Section | null
  table: Header | null
  unclearColumn: boolean
}

interface Draft { kind: ReviewItem['kind']; /** Position in the batch. */ index: number; item: { confidence?: number; warnings?: string[] }; lines: TLine[]; verified: boolean; failed: boolean }

interface TxDraft { row: Row; tx: SourceTransaction; draft: Draft; balance?: Cents }

/** One account's share of the document. */
interface Segment {
  number?: string
  title?: string
  rows: Row[]
  holdings: Row[]
  opening?: { cents: Cents; line: TLine; sign?: Money['sign'] }
  closing?: Segment['opening']
  cashOpening?: Cents
  cashClosing?: Cents
  limit?: Cents
  available?: Cents
  vested?: { cents?: Cents; ratio?: string; line: TLine }
  contributions: { label: string; cents: Cents; line: TLine }[]
  flows: { kind: 'fee' | 'distribution'; label: string; cents: Cents; line: TLine }[]
  gains: Cents[]
  totals: { section: Section | null; cents: Cents; line: TLine; count: number; role: 'rows' | 'holdings' }[]
  facts: StatementFact[]
  cashHeld: Cents
}

const newSegment = (number?: string): Segment => ({ number, rows: [], holdings: [], contributions: [], flows: [], gains: [], totals: [], facts: [], cashHeld: 0 })

const ACCOUNT_NUMBER = /\b(?:account|acct|card|member|participant|plan|policy)\.? ?(?:(?:number|no\.?|#|num|id)(?: ?[:#])? ?(?:ending in |ending )?|: ?|ending in |ending )([a-z]{0,3}[x*•.\d][x*•.\d -]{2,28}\d)\b/i
const NOISE = /^(page \d+( of \d+)?|\d+ of \d+|\d+\s*\/\s*\d+)$|^continued\b|intentionally left blank/i
const FILLER = /^(on|as|of|at|for|the|this|period|to|through|:|[.·…_ ]+|\*+|[-–—]|usd|\([^)]*\))$/i
const TOTAL = /^(?:sub-?|grand |account |portfolio |plan )?totals?\b/i

const MAX_LINE = 1000

const digits = (s: string) => s.replace(/\D/g, '')
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const abs = Math.abs
/** Brokers write "YOU BOUGHT ACME INC"; the action is not part of the name. */
const ACTION = /^(?:you )?(?:bought|sold|buy|sell|purchased?|dividend(?: received)?|reinvest(?:ed|ment)?(?: dividend)?)\b[: ]*/i

/** What every account in one document shares. */
interface Doc {
  batch: SourceBatch
  review: PdfReview
  pageReview: Map<number, PdfReview['pages'][number]>
  options: { fileName?: string }
  kind: StatementKind
  text: string
  institution: ReturnType<typeof findInstitution>
  period: Period
  style: Style
  unread: Map<TLine, string>
}

export const parseStatement = (pages: PageText[], options: { fileName?: string } = {}): PdfImportResult => {
  const batch = emptyBatch()
  const review: PdfReview = {
    kind: 'unknown', recognised: false, statements: [],
    pages: pages.map((p) => ({
      page: p.page, width: p.width, height: p.height, source: p.source,
      ...(p.ocrConfidence === undefined ? {} : { ocrConfidence: p.ocrConfidence }), items: [], unread: [],
    })),
  }
  const pageReview = new Map(review.pages.map((p) => [p.page, p]))
  const printed = pages.flatMap(linesOf)
  // No statement prints a line this long, and matching labels in it takes time that grows with its square.
  const raw = printed.filter((l) => l.text.length <= MAX_LINE)
  for (const l of printed) if (l.text.length > MAX_LINE) pageReview.get(l.page)?.unread.push({ text: `${l.text.slice(0, MAX_LINE)}…`, box: boxOf(l), reason: 'This line is too long to be part of a statement.', ocr: l.ocr })
  if (!raw.length) return { batch, review }

  const text = raw.map((l) => l.text).join('\n')
  const { style, period, ambiguous } = readStyle(raw)
  const kind = classify(text, period.to !== undefined && raw.some((l) => ACCOUNT_NUMBER.test(l.text)))
  if (period.to) style.years.add(Number(period.to.slice(0, 4)))
  if (period.from) style.years.add(Number(period.from.slice(0, 4)))
  const lines = raw.map((l) => tokenise(l, style))
  const institution = findInstitution(raw, pages[raw[0].page - 1]?.height ?? 792)
  const repeated = repeatedText(lines, pages.length)
  const unread = new Map<TLine, string>()

  const segments = walk(lines, { kind, style, repeated, unread })
  const hasAnchor = segments.some((s) => s.opening || s.closing || s.number) || period.to !== undefined
  const found = segments.some((s) => s.rows.length || s.holdings.length || s.opening || s.closing || s.contributions.length || s.vested)
  // An invoice or a price list also has dates and amounts. Without a sign of an account it is not imported.
  review.recognised = found && hasAnchor && kind !== 'unknown'
  review.kind = review.recognised ? kind : 'unknown'

  if (review.recognised) {
    const ids = new Set<string>()
    const doc: Doc = { batch, review, pageReview, options, kind, text, institution, period, style, unread }
    for (const s of segments) buildAccount(doc, s, ids)
    if (ambiguous) batch.warnings.push('Some dates could be read as month first or day first. Check them before importing.')
    if (!period.to) batch.warnings.push('No statement date was found.')
  } else {
    for (const s of segments) {
      for (const r of [...s.rows, ...s.holdings]) for (const l of r.lines) unread.set(l, 'The file was not recognised as a statement.')
    }
  }
  for (const [l, reason] of unread) pageReview.get(l.page)?.unread.push({ text: l.text, box: boxOf(l), reason, ocr: l.ocr })
  for (const p of review.pages) p.unread.sort((a, b) => a.box.y - b.box.y)
  return { batch, review }
}

const openBook = (doc: Doc, s: Segment, ids: Set<string>) => {
  const { batch, review, options, kind, text, institution, period, style, unread } = doc
  const own: StatementKind = kind
  const accountKind = kindOf(own, s.title ?? '', text)
  const mask = s.number ? digits(s.number).slice(-4) : undefined
  const base = ['pdf', institution?.name ?? 'unknown', accountKind ?? own, mask ?? 'unnumbered'].join(':').toLowerCase().replace(/\s+/g, '-')
  let account = base
  for (let n = 2; ids.has(account); n++) account = `${base}:${n}`
  ids.add(account)

  const owed = own === 'card'
  const signed = (b: NonNullable<Segment['opening']>): Cents => (owed ? (b.sign === 'CR' ? abs(b.cents) : -b.cents || 0) : b.cents)
  const opening = s.opening && signed(s.opening)
  const closing = s.closing && signed(s.closing)
  const info: SourceAccountInfo = { externalId: account, name: s.title ?? (institution ? `${institution.name} ${LABEL[own].toLowerCase()}` : LABEL[own]) }
  if (mask) info.mask = mask
  if (accountKind) info.kind = accountKind
  if (institution) info.institution = institution
  if (closing !== undefined) info.balance = closing
  if (s.limit !== undefined) info.creditLimit = s.limit
  if (s.available !== undefined) info.available = s.available
  batch.accounts.push(info)
  if (!mask) batch.warnings.push('No account number was found. Check which account this statement belongs to.')

  const statement: StatementReview = { account, kind: own, ...period, checks: [], facts: s.facts }
  if (opening !== undefined) statement.opening = opening
  if (closing !== undefined) statement.closing = closing
  review.statements.push(statement)
  const check = (c: Omit<StatementCheck, 'account' | 'difference' | 'agrees'>) => {
    const full = { ...c, account, difference: c.actual - c.expected, agrees: c.actual === c.expected }
    statement.checks.push(full)
    return full.agrees
  }

  const drafts: Draft[] = []
  const add = <T extends Draft['item']>(kindOfItem: Draft['kind'], list: T[], item: T, from: TLine[]): Draft => {
    const draft = { kind: kindOfItem, index: list.push(item) - 1, item, lines: from, verified: false, failed: false }
    drafts.push(draft)
    return draft
  }
  const source = (from: TLine[]) => ({
    account,
    original: { text: from.map((l) => l.text), page: from[0].page, ...(from[0].ocr ? { recognisedFromImage: true } : {}) },
    location: { ...(options.fileName ? { file: options.fileName } : {}), page: from[0].page, row: from[0].row },
  })
  const reject = (row: { lines: TLine[] }, message: string) => {
    for (const l of row.lines) unread.set(l, message)
    batch.errors.push({ message, original: row.lines.map((l) => l.text), location: source(row.lines).location })
  }
  const dateOf = (p: PrintedDate, warnings: string[]): ISODate | null => {
    const d = resolveDate(p, style.order, period)
    if (d && (period.from && d < addDays(period.from, -60) || period.to && d > addDays(period.to, 5))) warnings.push('The date is outside the statement period.')
    return d
  }

  const balances: { draft: Draft; role: 'opening' | 'closing' }[] = []
  const balance = (role: 'opening' | 'closing', at: Segment['opening'], cents: Cents | undefined, date: ISODate | undefined) => {
    if (!at || cents === undefined) return
    if (!date) { batch.warnings.push(`The ${role} balance was used to check the transactions but not recorded, because its date is not stated.`); return }
    const item: SourceBalance = { ...source([at.line]), date, balance: cents, role }
    balances.push({ role, draft: add('balances', batch.balances, item, [at.line]) })
  }
  balance('opening', s.opening, opening, period.from)
  balance('closing', s.closing, closing, period.to)
  const settle = (agrees: boolean) => { for (const b of balances) { b.draft.verified = agrees; b.draft.failed = !agrees } }
  return { ...doc, s, own, owed, opening, closing, drafts, balances, add, source, reject, dateOf, check, settle }
}
type Book = ReturnType<typeof openBook>

const buildAccount = (doc: Doc, s: Segment, ids: Set<string>) => {
  const b = openBook(doc, s, ids)
  if (b.own === 'bank' || b.own === 'card') buildTransactions(b)
  else buildInvestments(b)
  buildHoldings(b)
  finishBook(b)
}

function buildTransactions(b: Book) {
  const { batch, style, unread, s, own, owed, opening, closing, add, source, reject, dateOf, check, settle } = b
  const listed = new Set(s.rows.filter((r) => r.table?.type !== 'checks' && r.check).map((r) => r.check))
  const rows = s.rows.filter((r) => {
    // Some banks list checks twice: in the activity and again in number order.
    if (r.table?.type !== 'checks' || !r.check || !listed.has(r.check)) return true
    const twin = s.rows.find((o) => o !== r && o.check === r.check && amountOf(style, o) !== undefined && abs(amountOf(style, o)!) === abs(amountOf(style, r) ?? NaN))
    if (!twin) return true
    batch.warnings.push(`Check ${r.check} is listed twice on the statement and was read once.`)
    return false
  })
  const styles = signStyles(style, rows)
  const money = rows.flatMap((r): { row: Row; cents?: Cents; balance?: Cents }[] => {
    const cents = directed(style, r, styles, own)
    const b = r.values.get('balance')?.money
    return [{ row: r, cents, balance: b && (owed ? -b.cents || 0 : b.cents) }]
  })
  directFromBalances(money, opening)
  if (owed) settleCardSigns(money, opening, closing)

  const txs: TxDraft[] = []
  let undirected = 0
  for (const m of money) {
    const { row } = m
    const printed = amountOf(style, row)
    const warnings: string[] = []
    const date = row.date && dateOf(row.second?.role === 'posted' ? row.second.date : row.date, warnings)
    const authorized = row.second?.role === 'posted' ? dateOf(row.date!, []) : null
    const description = clean(row.desc.join(' ')) || (row.check ? `Check ${row.check}` : '')
    if (printed === undefined) { reject(row, 'No amount could be read on this line.'); undirected++; continue }
    if (printed === 0) { for (const l of row.lines) unread.set(l, 'The amount is zero.'); continue }
    if (!date) { reject(row, 'The year of this date is not stated.'); undirected++; continue }
    if (m.cents === undefined) { reject(row, 'The statement does not show whether this is money in or out.'); undirected++; continue }
    if (!description) warnings.push('No description was found.')
    if (row.carried) warnings.push('The date was printed once for several lines; this line uses the one above.')
    if (row.unclearColumn) warnings.push('The amount sits between two columns.')
    const tx: SourceTransaction = { ...source(row.lines), date, amount: m.cents, description }
    if (authorized && authorized !== date) tx.authorizedDate = authorized
    if (row.type) {
      if (row.table?.columns.some((c) => c.role === 'type' && /category/i.test(c.text))) tx.category = row.type
      else tx.memo = row.type
    }
    if (row.check) tx.checkNumber = row.check
    if (row.section?.pending) tx.pending = true
    if (warnings.length) tx.warnings = warnings
    txs.push({ row, tx, draft: add('transactions', batch.transactions, tx, row.lines), balance: m.balance })
  }
  const posted = txs.filter((t) => !t.tx.pending)

  const bySection = new Map<Section | null, TxDraft[]>()
  for (const x of posted) { const same = bySection.get(x.row.section); if (same) same.push(x); else bySection.set(x.row.section, [x]) }
  const unreadable = new Set(rows.filter((r) => amountOf(style, r) === undefined).map((r) => r.section))
  for (const t of s.totals.filter((x) => x.role === 'rows' && x.count > 0)) {
    const mine = bySection.get(t.section) ?? []
    if (!t.section || !mine.length || unreadable.has(t.section)) continue
    const agrees = check({
      kind: 'section-total', expected: abs(t.cents), actual: abs(mine.reduce((n, x) => n + x.tx.amount, 0)), box: boxOf(t.line),
      message: `Lines under "${t.section.title}" against its printed total.`,
    })
    // A total proves the amounts, but only the balances prove their direction.
    for (const x of mine) { if (agrees) x.draft.verified = true; else x.draft.failed = true }
  }

  const running = runningBalance(posted, opening)
  if (running) {
    for (const r of running) {
      if (r.difference === 0) for (const x of r.rows) { x.draft.verified = true; x.draft.failed = false }
      else {
        const at = r.rows.at(-1)!
        check({ kind: 'running-balance', expected: r.expected, actual: r.expected + r.difference, box: boxOf(at.row.lines[0]), message: 'Running balance against the lines before it.' })
        for (const x of r.rows) x.draft.failed = true
      }
    }
    if (running.every((r) => r.difference === 0)) {
      const last = running.at(-1)!
      check({ kind: 'running-balance', expected: last.expected, actual: last.expected, message: `All ${running.length} printed running balances agree.` })
    }
  }

  if (opening !== undefined && closing !== undefined) {
    const actual = opening + posted.reduce((n, x) => n + x.tx.amount, 0)
    const agrees = check({
      kind: 'opening-closing', expected: closing, actual,
      message: undirected ? `Opening balance plus transactions against the closing balance; ${undirected} lines could not be used.` : 'Opening balance plus transactions against the closing balance.',
    })
    settle(agrees)
    if (agrees) for (const x of posted) { x.draft.verified = true; x.draft.failed = false }
    else {
      const proved = new Set(running?.filter((r) => r.difference === 0).flatMap((r) => r.rows))
      for (const x of posted) if (!proved.has(x)) { x.draft.verified = false; x.draft.failed = true }
      batch.warnings.push('The transactions found do not add up to the closing balance. The statement check shows by how much.')
    }
  } else if (posted.length) batch.warnings.push('The statement gave no opening and closing balance to check the transactions against.')
}

function buildInvestments(b: Book) {
  const { batch, style, s, add, source, reject, dateOf, check } = b
  const cash: Cents[] = []
  let cashKnown = true
  const activities: { draft: Draft; item: SourceActivity }[] = []
  for (const row of s.rows) {
    const warnings: string[] = []
    const date = row.date && dateOf(row.date, warnings)
    if (!date) { reject(row, 'The year of this date is not stated.'); cashKnown = false; continue }
    const description = clean(row.desc.join(' '))
    const amount = row.values.get('debit') ?? row.values.get('credit') ?? row.values.get('amount')
    const printed = amount && parseColumnMoney(amount.text, style.mark)
    const signPrinted = amount?.money?.sign
    const column = row.values.has('debit') ? -1 : row.values.has('credit') ? 1 : undefined
    const quantity = row.values.get('quantity')
    const q = quantity && parseNumber(quantity.text, style.mark)
    const direction = column ?? (signPrinted ? (signPrinted === '-' || signPrinted === 'DR' ? -1 : 1) : undefined)
    const security = securityOf(row)
    const context: ActionContext = {
      security: q || row.symbol ? security?.name : undefined, symbol: row.symbol, quantity: !!q && !isZero(q), negativeQuantity: isNegative(q ?? undefined),
      ...(typeof printed === 'number' ? { cash: (direction ?? 1) * abs(printed) } : {}),
    }
    const named = actionOf(row.type ?? '', context) ?? actionOf(description, context) ?? actionOf(row.section?.title ?? '', context)
    if (named?.review) warnings.push(named.review)
    let activity = named?.kind
    if (activity === 'transfer') {
      const way = direction ?? (/\b(in|deposit|received|from)\b/i.test(description) ? 1 : /\b(out|to|sent)\b/i.test(description) ? -1 : row.section?.sign)
      if (!way) { reject(row, 'The statement does not show whether this moved in or out.'); cashKnown = false; continue }
      activity = way > 0 ? 'transfer-in' : 'transfer-out'
    }
    const item: SourceActivity = { ...source(row.lines), date, kind: (activity as SourceActivity['kind'] | undefined) ?? 'other', description: description || row.type || '' }
    if (!activity) warnings.push('The type of activity was not recognised.')
    if (row.second?.role === 'settle') { const d = dateOf(row.second.date, []); if (d) item.settlementDate = d }
    if (security && (q || row.symbol)) item.security = security
    if (q) item.quantity = q.replace(/^-/, '')
    const price = row.values.get('price')
    const p = price && parseNumber(price.text, style.mark)
    if (p) item.price = p
    const fee = row.values.get('fee')
    const f = fee && parseColumnMoney(fee.text, style.mark)
    if (f) item.fee = abs(f)
    if (item.kind === 'contribution') {
      const from = readContributionSource(`${row.type ?? ''} ${description} ${row.section?.title ?? ''}`)
      if (from) item.contribution = from
      else warnings.push('The statement does not say what kind of contribution this is.')
    }
    if (printed !== undefined && printed !== null) {
      const usual = CASH_SIGN[item.kind]
      // Buys and sells are often printed as plain amounts; for the rest a printed minus is a reversal.
      const way = item.kind === 'buy' || item.kind === 'sell' ? usual : column ?? (direction === -1 ? -1 : usual ?? direction)
      if (way) { item.cash = way * abs(printed) || 0; if (usual && way !== usual) warnings.push('The sign is the opposite of what is usual for this activity.') }
      else warnings.push('The statement does not show whether cash went in or out.')
    } else if (amount || !q) { reject(row, 'No amount could be read on this line.'); cashKnown = false; continue }
    if (item.cash === undefined) cashKnown = false
    else cash.push(item.cash)
    if (row.unclearColumn) warnings.push('A figure on this line could not be matched to a column with certainty.')
    if (row.carried) warnings.push('The date was printed once for several lines; this line uses the one above.')
    if (warnings.length) item.warnings = warnings
    const draft = add('activities', batch.activities, item, row.lines)
    if (q && p && printed && ['buy', 'sell', 'reinvest'].includes(item.kind)) {
      const net = item.fee ? abs(printed) + (item.kind === 'sell' ? item.fee : -item.fee) : abs(printed)
      if (checkTotal(q, p, net) === 'match') draft.verified = true
      else {
        draft.failed = true
        check({ kind: 'quantity-price', expected: product(q, p), actual: net, box: boxOf(row.lines[0]), message: 'Amount against quantity times price.' })
      }
    }
    activities.push({ draft, item })
  }
  if (s.cashOpening !== undefined && s.cashClosing !== undefined && activities.length) {
    const agrees = check({
      kind: 'cash-balance', expected: s.cashClosing, actual: s.cashOpening + cash.reduce((a, b) => a + b, 0),
      message: cashKnown ? 'Opening cash plus activity against closing cash.' : 'Opening cash plus activity against closing cash; some lines had no usable amount.',
    })
    for (const a of activities) { if (agrees) a.draft.verified = true; else if (!a.draft.verified) a.draft.failed = true }
  }
  buildPeriodTotals(b, activities)
}

/** Plans usually print totals for the period rather than dated entries. */
function buildPeriodTotals(b: Book, dated: { draft: Draft; item: SourceActivity }[]) {
  const { batch, period, unread, s, own, opening, closing, add, source, reject, check, settle } = b
  const datedSum = (k: SourceActivity['kind']) => dated.filter((a) => a.item.kind === k)
  const unique = new Map<string, Segment['contributions'][number]>()
  for (const c of s.contributions) {
    const key = c.label.toLowerCase()
    const other = unique.get(key)
    if (!other) unique.set(key, c)
    else if (other.cents !== c.cents) unread.set(c.line, `The statement shows "${c.label}" more than once with different amounts. The first was used.`)
  }
  let list = [...unique.values()]
  const sum = (cs: { cents: Cents }[]) => cs.reduce((n, c) => n + c.cents, 0)
  const isTotal = (c: { label: string }) => /^total|^(your )?contributions?$/i.test(c.label)
  /** A heading figure such as "Employer contributions" that later lines may break down. */
  const isParent = (c: { label: string }) => !isTotal(c) && (readContributionSource(c.label) === undefined || /^(employer|company)( contributions?)?$/i.test(c.label))
  const specific = list.filter((c) => !isTotal(c) && !isParent(c))
  const drop = (c: Segment['contributions'][number], parts: Segment['contributions']) => {
    if (sum(parts) === c.cents) s.facts.push(fact('summary', c.label, c.line, c.cents))
    else unread.set(c.line, 'This total does not match the contributions listed. It was not imported.')
    return false
  }
  list = list.filter((c) => {
    if (!isParent(c)) return true
    const side = /employer|company/i.test(c.label) ? /^employer/ : /^(employee|after-tax)/
    const parts = specific.filter((p) => side.test(readContributionSource(p.label)!))
    return parts.length ? drop(c, parts) : true
  })
  const parts = list.filter((c) => !isTotal(c))
  if (parts.length) list = list.filter((c) => !isTotal(c) || drop(c, parts))
  const totals: { draft: Draft; cash: Cents }[] = []
  const push = (item: Omit<SourceActivity, 'account' | 'original' | 'location' | 'date'>, line: TLine, warnings: string[]) => {
    if (!period.to) return reject({ lines: [line] }, 'The statement date is not known, so this total has no date.')
    const full: SourceActivity = { ...source([line]), date: period.to, ...item, warnings: ['A total for the period. It is dated the last day of the statement.', ...warnings] }
    totals.push({ draft: add('activities', batch.activities, full, [line]), cash: item.cash! })
  }
  if (!datedSum('contribution').length) {
    for (const c of list) {
      if (!c.cents) continue
      const from = readContributionSource(c.label)
      push({ kind: 'contribution', cash: c.cents, description: c.label, ...(from ? { contribution: from } : {}) }, c.line,
        [...(from ? [] : ['The statement does not say what kind of contribution this is.']), ...(c.cents < 0 ? ['The amount is negative, which usually means a correction.'] : [])])
    }
  } else for (const c of list) s.facts.push(fact('summary', c.label, c.line, c.cents))
  for (const f of s.flows) {
    if (!f.cents) continue
    if (own !== 'retirement' || datedSum(f.kind).length) { s.facts.push(fact(f.kind === 'fee' ? 'fees' : 'summary', f.label, f.line, f.cents)); continue }
    push({ kind: f.kind, cash: -abs(f.cents), description: f.label }, f.line, [])
  }
  if (own !== 'retirement' || opening === undefined || closing === undefined || !s.gains.length) return
  const moved = dated.filter((a) => ['contribution', 'distribution', 'fee', 'transfer-in', 'transfer-out'].includes(a.item.kind))
  const entries = [...totals.map((t) => t.cash), ...moved.map((a) => a.item.cash ?? 0)]
  const agrees = check({
    kind: 'opening-closing', expected: closing, actual: [opening, ...entries, ...s.gains].reduce((a, b) => a + b, 0),
    message: 'Opening value plus contributions, withdrawals, fees and gains against the closing value.',
  })
  settle(agrees)
  for (const { draft } of [...totals, ...moved]) { draft.verified ||= agrees; draft.failed ||= !agrees }
  if (!agrees) batch.warnings.push('The activity found does not explain the change in account value. Some lines may not have been understood.')
}

function buildHoldings(b: Book) {
  const { batch, period, style, s, closing, balances, add, source, reject, check } = b
  if (!s.holdings.length) return
  const kept: { draft: Draft; value?: Cents }[] = []
  let complete = true
  let value = s.cashHeld
  for (const row of s.holdings) {
    const v = row.values.get('balance')
    const cents = v && parseColumnMoney(v.text, style.mark)
    const quantity = row.values.get('quantity')
    const q = quantity && parseNumber(quantity.text, style.mark)
    const security = securityOf(row)
    if (row.table?.clash) { reject(row, 'Two columns have the same heading, so it is not clear which figure is current.'); complete = false; continue }
    if (!q && typeof cents === 'number' && isSubtotal(style, row, s.holdings)) { reject(row, 'This looks like a subtotal of the holdings beside it. It was not imported.'); continue }
    if (typeof cents === 'number') value += cents
    else complete = false
    if (!security) { reject(row, 'This holding has no name.'); continue }
    if (!q && typeof cents !== 'number') { reject(row, 'Neither the value nor the number of units of this holding could be read.'); continue }
    if (!period.to) { reject(row, 'The date of this holding is not known.'); continue }
    const price = row.values.get('price')
    const p = price && parseNumber(price.text, style.mark)
    const cost = row.values.get('cost')
    const c = cost && parseColumnMoney(cost.text, style.mark)
    const warnings: string[] = []
    if (cost && cost.kind !== 'blank' && c === null) warnings.push('The cost basis could not be read.')
    if (row.unclearColumn) warnings.push('A figure on this line could not be matched to a column with certainty.')
    if (!q) warnings.push(quantity && quantity.kind !== 'blank' ? 'The number of units could not be read.' : 'The statement shows only a value, not a number of shares or units.')
    const draft = add('holdings', batch.holdings, {
      ...source(row.lines), security, date: period.to, ...(q ? { quantity: q } : {}),
      ...(p ? { price: p } : {}), ...(typeof cents === 'number' ? { value: cents } : {}), ...(typeof c === 'number' ? { costBasis: c } : {}),
      ...(warnings.length ? { warnings } : {}),
    }, row.lines)
    if (q && p && typeof cents === 'number') {
      const total = checkTotal(q, p, cents)
      // Bonds are quoted per 100 of face value.
      if (total === 'match' || (security.kind === 'bond' && total === 'per-hundred')) draft.verified = true
      else {
        draft.failed = true
        check({ kind: 'quantity-price', expected: product(q, p), actual: cents, box: boxOf(row.lines[0]), message: `Value of ${security.name} against quantity times price.` })
      }
    }
    kept.push({ draft, value: typeof cents === 'number' ? cents : undefined })
  }
  const printed = s.totals.filter((t) => t.role === 'holdings')
  const target = printed.find((t) => t.cents === value) ?? printed.at(-1)
  const expected = target?.cents ?? closing
  if (expected === undefined || !complete) return
  const agrees = check({ kind: 'holdings-total', expected, actual: value, ...(target ? { box: boxOf(target.line) } : {}), message: 'Holdings against their printed total.' })
  if (!balances.some((b) => b.draft.verified) && agrees && expected === closing) for (const b of balances) if (b.role === 'closing') b.draft.verified = true
  if (agrees) for (const k of kept) if (!k.draft.failed) k.draft.verified = true
}

/** Confidence of each item, from what the statement's own totals proved. */
const finishBook = (b: Book) => {
  const { batch, pageReview, period, s, drafts, add, source, reject } = b
  if (s.vested) {
    if (!period.to) reject({ lines: [s.vested.line] }, 'The vested amount has no date.')
    else {
      add('retirement', batch.retirement, {
        ...source([s.vested.line]), asOf: period.to,
        ...(s.vested.cents === undefined ? {} : { vestedBalance: s.vested.cents }), ...(s.vested.ratio === undefined ? {} : { vestedRatio: s.vested.ratio }),
      }, [s.vested.line])
    }
  }

  for (const d of drafts) {
    const ocr = d.lines.some((l) => l.ocr)
    const warned = (d.item.warnings?.length ?? 0) > 0
    d.item.confidence = ocr ? (d.failed ? 0.25 : d.verified && !warned ? 0.7 : 0.4) : d.failed ? 0.4 : d.verified ? (warned ? 0.75 : 0.95) : warned ? 0.5 : 0.6
    pageReview.get(d.lines[0].page)?.items.push({
      kind: d.kind, index: d.index, text: d.lines.map((l) => l.text).join('\n'), boxes: d.lines.map(boxOf), confidence: d.item.confidence, ocr,
    })
  }
}

/** Asset class lines such as "Equities 9,000.00" repeat the value of the holdings above or below them. */
function isSubtotal(style: Style, row: Row, all: Row[]): boolean {
  const cents = (r: Row) => { const t = r.values.get('balance'); return (t && parseColumnMoney(t.text, style.mark)) ?? null }
  const units = (r: Row) => { const t = r.values.get('quantity'); return t !== undefined && parseNumber(t.text, style.mark) !== null }
  const at = all.indexOf(row)
  const target = cents(row)
  if (!target) return false
  for (const step of [-1, 1]) {
    let sum = 0
    for (let n = 1; n <= 50; n++) {
      const other = all[at + step * n]
      const value = other && other.table === row.table ? cents(other) : null
      if (value === null) break
      sum += value
      // Two funds can share a value, so one neighbour is only evidence when it is a full holding.
      if (sum === target && (n > 1 || units(other))) return true
    }
  }
  return false
}

function amountOf(style: Style, r: Row): Cents | undefined {
  const t = r.values.get('debit') ?? r.values.get('credit') ?? r.values.get('amount')
  return t?.money?.cents ?? (t ? parseColumnMoney(t.text, style.mark) ?? undefined : undefined)
}

/** Signed from the account's point of view, or undefined when the page does not say. */
function directed(style: Style, r: Row, styles: ReturnType<typeof signStyles>, own: StatementKind): Cents | undefined {
  const cents = amountOf(style, r)
  if (cents === undefined) return undefined
  const sign = (r.values.get('debit') ?? r.values.get('credit') ?? r.values.get('amount'))?.money?.sign
  if (sign === 'CR') return abs(cents)
  if (sign === 'DR') return -abs(cents)
  const way = r.values.has('debit') ? -1 : r.values.has('credit') ? 1 : r.section?.sign
  if (way) {
    if (sign !== '-') return way * abs(cents)
    // A minus is only decoration when every line of the group carries one; otherwise it marks a reversal.
    const column: Role = r.values.has('debit') ? 'debit' : r.values.has('credit') ? 'credit' : 'amount'
    const allNegative = !styles.get(r.section)!.positive.has(column)
    const reversal = own === 'card' && column === 'amount' && way === -1 ? true : !allNegative
    return reversal && !(way === 1 && own === 'card') ? -way * abs(cents) : way * abs(cents)
  }
  if (own === 'card') return -cents || 0
  if (sign) return cents
  return styles.get(r.section)!.minus ? cents : undefined
}

/** How each section prints its amounts: columns with a positive one, and whether any carries a minus sign. */
function signStyles(style: Style, rows: Row[]) {
  const styles = new Map<Section | null, { positive: Set<Role>; minus: boolean }>()
  for (const r of rows) {
    const group = styles.get(r.section) ?? { positive: new Set<Role>(), minus: false }
    styles.set(r.section, group)
    if ((amountOf(style, r) ?? 0) > 0) for (const c of ['debit', 'credit', 'amount'] as const) if (r.values.has(c)) group.positive.add(c)
    if (r.values.get('amount')?.money?.sign === '-') group.minus = true
  }
  return styles
}

function securityOf(row: Row): SourceSecurity | undefined {
  const printed = clean(row.desc.join(' '))
  const inName = /\(([A-Z]{1,5}(?:\.[A-Z])?)\)/.exec(printed)
  const cusip = /\bCUSIP:? ?([0-9A-Z]{9})\b/.exec(printed)?.[1] ?? (row.symbol && isCusip(row.symbol) ? row.symbol : undefined)
  const symbol = row.symbol && row.symbol !== cusip && /^[A-Z][A-Z0-9.]{0,9}$/.test(row.symbol) ? row.symbol : inName?.[1]
  const name = clean(printed.replace(ACTION, '').replace(inName?.[0] ?? '', '').replace(/\bCUSIP:? ?[0-9A-Z]{9}\b/, '')) || symbol
  if (!name) return undefined
  const type = securityKind(name)
  return { name, ...(symbol ? { symbol } : {}), ...(cusip ? { cusip } : {}), ...(type ? { kind: type } : {}) }
}

const LABEL: Record<StatementKind, string> = { bank: 'Bank account', card: 'Credit card', brokerage: 'Brokerage account', retirement: 'Retirement account', unknown: 'Account' }

/**
 * The shared reading of an action, with the direction of transfers and cash movements left to the statement's columns and headings.
 * The security's own name is ignored, so "YOU BOUGHT ... DIVIDEND ... FUND" is a purchase.
 */
const actionOf = (text: string, context: ActionContext): { kind: ActivityKind | 'transfer'; review?: string } | undefined => {
  const r = readAction(text, context)
  if (!r) return undefined
  if (r.kind === 'transfer-in' || r.kind === 'transfer-out' || r.kind === 'cash' || (r.kind === 'other' && r.review === UNCLEAR_DIRECTION)) return { kind: 'transfer' }
  return r.review ? { kind: r.kind, review: r.review } : { kind: r.kind }
}

const kindOf = (kind: StatementKind, title: string, text: string): AccountKind | undefined => {
  if (kind === 'card') return 'credit'
  if (kind !== 'bank') return 'investment'
  const of = (s: string): AccountKind | undefined => {
    const savings = /\bsavings?\b|money market/i.test(s)
    const checking = /\b(checking|chequing|current account)\b/i.test(s)
    return savings === checking ? undefined : savings ? 'savings' : 'checking'
  }
  return of(title) ?? of(text)
}

/** Quantity times price in whole cents. */
const product = (q: Decimal, p: Decimal): Cents => new Exact(q).times(p).times(100).abs().round().toNumber()
/** Shifts a decimal string two places without leaving text. */
const scale = (q: string) => {
  const [whole, part = ''] = q.replace('-', '').split('.')
  const all = whole.padStart(3, '0')
  return `${all.slice(0, -2)}.${all.slice(-2)}${part}`
}
const fact = (kind: StatementFact['kind'], label: string, line: TLine, amount?: Cents, percent?: string): StatementFact => ({
  kind, label, ...(amount === undefined ? {} : { amount }), ...(percent === undefined ? {} : { percent }), box: boxOf(line),
})

/** Running heads and feet: the same words at the same height on several pages. */
const repeatedText = (lines: TLine[], pages: number): Set<TLine> => {
  if (pages < 2) return new Set()
  const groups = new Map<string, TLine[]>()
  for (const l of lines) {
    const key = `${Math.round(l.top / 4)}|${l.text.replace(/\d+/g, '#')}`
    const same = groups.get(key)
    if (same) same.push(l)
    else groups.set(key, [l])
  }
  const out = new Set<TLine>()
  for (const g of groups.values()) {
    if (g.length < Math.max(2, pages * 0.6) || g[0].tokens.some((t) => t.kind === 'money')) continue
    for (const l of g.slice(1)) out.add(l)
  }
  return out
}

interface Run { rows: TxDraft[]; expected: Cents; difference: Cents }

/** Compares each printed balance with the one before it, in whichever order the statement lists them. */
const runningBalance = (txs: TxDraft[], opening: Cents | undefined): Run[] | null => {
  if (txs.filter((t) => t.balance !== undefined).length < 2) return null
  const attempt = (list: TxDraft[]): Run[] => balanceSteps(list.map((t) => ({ t, amount: t.tx.amount, balance: t.balance })), opening)
    .flatMap((s) => (s.expected === undefined ? [] : [{ rows: s.rows.map((x) => x.t), expected: s.at.balance!, difference: s.expected - s.at.balance! }]))
  const score = (runs: Run[]) => runs.filter((r) => r.difference === 0).length
  const down = attempt(txs)
  // Newest first: only the last printed balance of a day may be shown, so rows are walked from the bottom.
  const up = attempt([...txs].reverse())
  const best = score(up) > score(down) ? up : down
  return best.length ? best : null
}

/** Uses the change in running balance to learn a direction the statement does not print. */
const directFromBalances = (rows: { cents?: Cents; balance?: Cents; row: Row }[], opening: Cents | undefined) => {
  for (const list of [rows, [...rows].reverse()]) {
    let previous = opening
    for (const r of list) {
      if (r.cents === undefined && previous !== undefined && r.balance !== undefined) {
        const t = r.row.values.get('amount')?.money
        if (t && abs(r.balance - previous) === abs(t.cents)) r.cents = r.balance - previous
      }
      previous = r.balance ?? (previous !== undefined && r.cents !== undefined ? previous + r.cents : undefined)
    }
  }
}

/**
 * Cards print charges as plain amounts, which `directed` assumes where no heading or column gives a direction. A few print them
 * with a minus instead. The printed balances decide, and without them the wording.
 */
const settleCardSigns = (rows: { cents?: Cents; row: Row }[], opening: Cents | undefined, closing: Cents | undefined) => {
  const open = rows.filter((r) => {
    const sign = r.row.values.get('amount')?.money?.sign
    return r.cents && !r.row.section?.sign && !r.row.values.has('debit') && !r.row.values.has('credit') && sign !== 'CR' && sign !== 'DR'
  })
  if (!open.length) return
  const total = (list: typeof rows) => list.reduce((n, r) => n + (r.row.section?.pending ? 0 : r.cents ?? 0), 0)
  if (opening !== undefined && closing !== undefined) {
    const sum = total(rows)
    if (opening + sum === closing) return
    if (opening + sum - 2 * total(open) !== closing) return
  } else {
    const found = readSigns(open.map((r) => ({ amount: -r.cents!, text: r.row.desc.join(' ') })), 'credit')
    if (found.sign !== 'signed' || !found.sure || found.lead < 1.5) return
  }
  for (const r of open) r.cents = -r.cents!
}

interface WalkContext { kind: StatementKind; style: Style; repeated: Set<TLine>; unread: Map<TLine, string> }

/** Where the walk through the lines is: the account, table, group and row being read. */
interface Walker extends WalkContext {
  lines: TLine[]
  invests: boolean
  segments: Segment[]
  s: Segment
  header: Header | null
  section: Section | null
  row: Row | null
  above: TLine | null
  /** Columns of a "this period / year to date" summary. */
  spans: { x1: number; current: boolean }[]
}

const financial = (l: TLine) => l.tokens.some((t) => t.kind === 'money') || (l.tokens[0].kind === 'date' && l.tokens.length > 1 && !(l.tokens[2]?.kind === 'date' && /^(to|through|[-–—])$/i.test(l.tokens[1].text)))

const walk = (lines: TLine[], ctx: WalkContext): Segment[] => {
  const { kind, style, unread } = ctx
  const segments: Segment[] = [newSegment()]
  const w: Walker = { ...ctx, lines, invests: kind === 'brokerage' || kind === 'retirement', segments, s: segments[0], header: null, section: null, row: null, above: null, spans: [] }

  const leave = (l: TLine, reason = 'This line has an amount or date but was not understood.') => { if (financial(l) && !NOISE.test(l.text)) unread.set(l, reason) }
  const finish = () => { w.row = null }

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const previous = w.above
    w.above = l
    if (NOISE.test(l.text)) continue
    // A heading w.above a table is one cell; read it as a w.section before it can be taken for a column heading.
    const isTitle = cellsOf(l.tokens).length === 1 && sectionOf(l.text, kind) !== null
    let heading = isTitle ? null : headerAt(lines, i, kind, style.order)
    // A one-cell line over a complete heading is a caption, not part of a column name.
    if (heading && heading.lines > 1 && cellsOf(l.tokens).length === 1) {
      const below = headerAt(lines, i + 1, kind, style.order)
      if (below && below.lines <= heading.lines && below.columns.length >= heading.columns.length) heading = null
    }
    if (heading && !l.tokens.some((t) => t.kind === 'money')) {
      finish()
      w.header = heading
      i += heading.lines - 1
      if (heading.type === 'daily') w.section = { title: 'Daily balances', ignore: true }
      else if (heading.section) w.section = w.section && w.section.title.toLowerCase() === heading.section.title.toLowerCase() ? w.section : heading.section
      else if (w.section?.ignore) w.section = null
      continue
    }
    if (ctx.repeated.has(l)) continue

    const number = ACCOUNT_NUMBER.exec(l.text)
    if (number && l.tokens[0].kind !== 'date' && !l.tokens.some((t) => t.kind === 'money') && digits(number[1]).length >= 3 && !/\b(to|from|transfer|call|phone)( (your|my|the|an?))?\s*$/i.test(l.text.slice(0, number.index))) {
      const id = digits(number[1]).slice(-4)
      const title = titleNear(w, lines, i, number.index)
      if (w.s.number && digits(w.s.number).slice(-4) !== id) {
        const known = segments.find((x) => x.number && digits(x.number).slice(-4) === id)
        w.s = known ?? newSegment(number[1])
        if (!known) segments.push(w.s)
        w.header = w.section = null
        finish()
      }
      w.s.number ??= number[1]
      if (title) w.s.title ??= title
      continue
    }

    if (/year[- ]to[- ]date|\bytd\b|this year/i.test(l.text) && /this (period|month|quarter|statement)|current (period|month|quarter)|\bperiod\b|\bquarter\b/i.test(l.text) && !financial(l)) {
      finish()
      w.spans = cellsOf(l.tokens).map((c) => ({ x1: c.x1, current: !/year|ytd/i.test(c.text) && /period|month|quarter|current|statement/i.test(c.text) }))
      w.header = null
      continue
    }

    if (labelled(w, l, i)) { finish(); continue }

    const cells = cellsOf(l.tokens)
    const first = cells[0]
    if (TOTAL.test(l.text.replace(CARDHOLDER, ''))) {
      const value = l.tokens.filter((t) => t.kind === 'money')
      if (w.header?.type === 'holdings') {
        const t = assign(l.tokens.filter((x) => isNumeric(x)), w.header.columns).values.get('balance')
        const cents = t && parseColumnMoney(t.text, style.mark)
        if (typeof cents === 'number') w.s.totals.push({ section: w.section, cents, line: l, count: w.s.holdings.length, role: 'holdings' })
        else leave(l)
      } else if (/\b(20\d\d|year|ytd)\b/i.test(l.text)) w.s.facts.push(fact('summary', l.text, l, value[0]?.money!.cents))
      else if (value.length === 1) w.s.totals.push({ section: w.section ?? w.s.rows.at(-1)?.section ?? null, cents: value[0].money!.cents, line: l, count: w.s.rows.length, role: 'rows' })
      else leave(l)
      finish()
      continue
    }

    const money = l.tokens.filter((t) => t.kind === 'money')
    const wraps = w.row && l.page === w.row.lines[0].page && continues(w, w.row, l)
    if (!wraps && l.tokens[0].kind === 'word' && money.length <= 1) {
      const title = cells.filter((c) => c.tokens.some((t) => t.kind === 'word'))
      const next = sectionOf(title.length === 1 ? first.tokens.filter((t) => t.kind !== 'money').map((t) => t.text).join(' ') : '', kind)
      if (next && (!money.length || startsTable(w, i + 1))) {
        finish()
        // A repeated heading after a page break continues the same group.
        w.section = w.section && w.section.title.toLowerCase() === next.title.toLowerCase() ? w.section : next
        if (!w.header || w.header.type === 'daily' || w.header.type === 'checks' || w.header.type === 'holdings') w.header = null
        continue
      }
      if (next && money.length) { w.s.facts.push(fact('summary', next.title, l, money[0].money!.cents)); continue }
    }

    if (w.section?.ignore || w.header?.type === 'daily') continue
    if (w.header?.type === 'side-by-side') { leave(l, 'Two tables sit side by side here; this layout is not supported.'); continue }
    if (w.header?.type === 'checks' || (w.section?.kind === 'checks' && !w.header)) {
      const checks = checksOn(w, l)
      if (checks.length) { finish(); w.s.rows.push(...checks); continue }
    }
    if (w.header?.type === 'holdings') { if (holding(w, l, previous)) continue }
    else if (l.tokens[0].kind === 'date' || dateColumnHit(w, l)) {
      const started = startRow(w, l)
      if (started) { w.row = started; w.s.rows.push(w.row); continue }
    } else if (w.row && wraps) {
      extend(w, w.row, l)
      continue
    } else if (w.row && w.header && money.length && sameTable(w, w.row, l)) {
      const shared = startRow(w, l, w.row)
      if (shared) { w.row = shared; w.s.rows.push(w.row); continue }
    }
    finish()
    const amounts = l.tokens.filter((t) => t.kind === 'money')
    if (amounts.length && isSummary(cells.map((c) => c.tokens.filter((t) => t.kind === 'word').map((t) => t.text).join(' ')).filter(Boolean))) {
      w.s.facts.push(fact('summary', l.text, l))
      continue
    }
    leave(l)
  }
  for (const seg of segments) {
    seg.rows = seg.rows.filter((r) => {
      if (r.values.size) return true
      for (const l of r.lines) leave(l)
      return false
    })
  }
  const used = segments.filter((x) => x.rows.length || x.holdings.length || x.opening || x.closing || x.contributions.length || x.vested)
  // Text before the first account number belongs to that account.
  return used.length ? used : segments.slice(0, 1)
}

function startsTable(w: Walker, from: number) {
  const { lines, kind, style } = w
  for (let k = from; k < Math.min(from + 5, lines.length); k++) {
    if (lines[k].tokens[0].kind === 'date' && financial(lines[k])) return true
    const h = headerAt(lines, k, kind, style.order)
    if (h) return h.type !== 'daily'
    if (k > from && lines[k].tokens.length < 9 && sectionOf(lines[k].text, kind)) return false
    if (lines[k].tokens.some((t) => t.kind === 'money')) return false
  }
  return false
}

function titleNear(w: Walker, all: TLine[], at: number, index: number): string | undefined {
  const usable = (t: string) => /\b(checking|chequing|savings?|money market|current account|brokerage|ira|401\(?k\)?|403\(?b\)?|visa|mastercard|card|roth)\b/i.test(t) && t.length < 60 && !/number|statement|summary|\d{3}/i.test(t)
  const before = clean(all[at].text.slice(0, index).replace(/[-–—:|]+\s*$/, ''))
  if (before && usable(before)) return before
  for (let k = at - 1; k >= Math.max(0, at - 2); k--) if (all[k].page === all[at].page && usable(all[k].text)) return all[k].text
  return undefined
}

/** The money printed for a label: to its right, or directly below it. */
function valueOf(w: Walker, l: TLine, i: number, end: number): { token?: Token; line: TLine; several?: boolean } | null {
  const { lines, spans } = w
  const after = l.starts.findIndex((at) => at >= end)
  const labelCell = l.tokens[(after < 0 ? l.tokens.length : after) - 1]
  if (after >= 0) {
    let k = after
    while (k < l.tokens.length && ['word', 'date', 'number', 'blank'].includes(l.tokens[k].kind) && (l.tokens[k].kind === 'date' || l.tokens[k].cell === labelCell.cell || FILLER.test(l.tokens[k].text))) k++
    const values: Token[] = []
    while (k < l.tokens.length && ['money', 'blank', 'percent'].includes(l.tokens[k].kind)) values.push(l.tokens[k++])
    const money = values.filter((t) => t.kind === 'money' || t.kind === 'percent')
    if (money.length === 1 && (values.length === 1 || !spans.length)) return { token: money[0], line: l }
    if (values.length > 1) {
      const span = spans.find((x) => x.current)
      const nearest = span && [...values].sort((a, b) => abs(a.x1 - span.x1) - abs(b.x1 - span.x1))[0]
      return nearest ? { token: nearest.kind === 'blank' ? undefined : nearest, line: l } : { line: l, several: true }
    }
  }
  if (l.tokens.some((t) => t.kind === 'money')) return null
  const cell = cellsOf(l.tokens).find((c) => c.tokens.includes(labelCell))!
  for (let k = i + 1; k <= i + 2 && k < lines.length; k++) {
    const b = lines[k]
    if (b.page !== l.page || b.top - l.bottom > 3 * l.h) break
    if (b.tokens.some((t) => t.kind === 'word' && t.cell === 0)) break
    const hit = b.tokens.find((t) => t.kind === 'money' && t.x1 > cell.x0 - l.h && t.x0 < cell.x1 + l.h)
    if (hit) return { token: hit, line: b }
  }
  return null
}

function labelled(w: Walker, l: TLine, i: number): boolean {
  const { kind, style, unread, invests, s, header, row } = w
  let hit = false
  const inTable = header !== null && header.type !== 'holdings'
  const match = (re: RegExp, use: (v: { token?: Token; line: TLine; several?: boolean }, label: string) => void, atCell = true) => {
    const all = new RegExp(re.source, 'gi')
    for (let m = all.exec(l.joined); m; m = all.exec(l.joined)) {
      const k = l.starts.indexOf(m.index)
      const leads = k >= 0 && (k === 0 || l.tokens[k].cell !== l.tokens[k - 1].cell || l.tokens[k - 1].kind === 'date')
      if (atCell && !leads) continue
      const v = valueOf(w, l, i, m.index + m[0].length)
      if (!v) continue
      hit = true
      if (v.several) unread.set(l, 'Several amounts follow this label and the page does not say which is for this period.')
      else use(v, clean(m[0]))
      return
    }
  }
  const asBalance = (v: { token?: Token; line: TLine }) => (v.token?.money ? { cents: v.token.money.cents, sign: v.token.money.sign, line: v.line } : undefined)
  match(OPENING, (v) => { s.opening ??= asBalance(v) })
  match(CLOSING, (v) => { s.closing ??= asBalance(v) })
  match(CASH_OPENING, (v) => { s.cashOpening ??= v.token?.money?.cents })
  match(CASH_CLOSING, (v) => { if (v.token?.money) { s.cashClosing ??= v.token.money.cents; s.facts.push(fact('cash', 'Cash', v.line, v.token.money.cents)) } })
  match(CREDIT_LIMIT, (v) => { if (v.token?.money) { s.limit ??= v.token.money.cents; s.facts.push(fact('limit', 'Credit limit', v.line, v.token.money.cents)) } })
  match(AVAILABLE, (v) => { s.available ??= v.token?.money?.cents })
  if (hit) return true
  if (inTable && (l.tokens[0].kind === 'date' || row && continues(w, row, l))) return false

  match(NET_CHANGE, (v, label) => s.facts.push(fact('summary', label, v.line, v.token?.money?.cents)))
  if (hit || !invests || header?.type === 'holdings') return hit
  match(VESTED, (v) => {
    if (v.token?.money) s.vested = { ...s.vested, cents: s.vested?.cents ?? v.token.money.cents, line: s.vested?.line ?? v.line }
    else if (v.token?.kind === 'percent') s.vested = { ...s.vested, ratio: s.vested?.ratio ?? percentRatio(v.token.text, style), line: s.vested?.line ?? v.line }
  })
  if (hit) return true
  const performance = (v: { token?: Token; line: TLine }, label: string) =>
    s.facts.push(fact('performance', label, v.line, v.token?.money?.cents, v.token?.kind === 'percent' ? normal(v.token.text, style.mark).replace(/[%()]/g, '') : undefined))
  match(GAIN, (v, label) => { performance(v, label); if (v.token?.money) s.gains.push(v.token.money.cents) })
  if (!hit) match(RETURN, performance)
  if (hit || kind !== 'retirement') return hit || fees()
  match(CONTRIBUTION, (v, label) => { if (v.token?.money) s.contributions.push({ label: labelText(w, l, label), cents: v.token.money.cents, line: v.line }) })
  if (!hit) match(WITHDRAWAL, (v, label) => { if (v.token?.money) s.flows.push({ kind: 'distribution', label, cents: v.token.money.cents, line: v.line }) })
  return hit || fees()

  function fees() {
    match(FEES, (v, label) => { if (v.token?.money) s.flows.push({ kind: 'fee', label, cents: v.token.money.cents, line: v.line }) })
    return hit
  }
}

function labelText(w: Walker, l: TLine, fallback: string) {
  const c = cellsOf(l.tokens)[0]
  return c.tokens.every((t) => t.kind !== 'money') && c.text.length < 80 ? c.text.replace(/[:.…]+$/, '') : fallback
}

function sameTable(w: Walker, r: Row, l: TLine) {
  return l.page === r.lines[0].page && abs(l.tokens[0].x0 - r.descX) < 1.5 * l.h
}

/** Wrapped descriptions sit under the description, close to the line before. */
function continues(w: Walker, r: Row, l: TLine) {
  const { header } = w
  const last = r.lines.at(-1)!
  if (l.page !== last.page || r.lines.length > 5 || l.top - last.bottom > 0.9 * l.h || l.tokens[0].x0 < r.descX - l.h || l.tokens[0].kind === 'date' && l.tokens.length === 1) return false
  const aligned = l.tokens.filter((t) => t.kind === 'money' && header?.columns.some((c) => NUMERIC.has(c.role) && nearness(t, c) < 1.5 * l.h))
  return !aligned.length || !r.values.size
}

function extend(w: Walker, r: Row, l: TLine) {
  const { header } = w
  r.lines.push(l)
  let tokens = l.tokens
  if (!r.values.size) {
    const { values, rest, unclear } = pick(w, l, tokens)
    if (values.size) { r.values = values; r.unclearColumn = unclear; tokens = rest }
  }
  const symbols = header?.columns.find((c) => c.role === 'symbol')
  for (const c of cellsOf(tokens)) {
    if (symbols && !r.symbol && c.tokens.length === 1 && abs(c.x0 - symbols.x0) < l.h) r.symbol = c.text
    else r.desc.push(c.text)
  }
}

function isNumeric(t: Token) { return t.kind === 'money' || t.kind === 'number' || t.kind === 'percent' || t.kind === 'blank' }

/** Splits a line into figures that belong to number columns and everything else. */
function pick(w: Walker, l: TLine, tokens: Token[]): { values: Map<Role, Token>; rest: Token[]; unclear: boolean } {
  const { header } = w
  const numeric = header?.columns.filter((c) => NUMERIC.has(c.role)) ?? []
  const cells = cellsOf(tokens)
  const figures: Token[] = []
  for (const c of cells) {
    const pure = c.tokens.every(isNumeric)
    const last = c.tokens.at(-1)!
    if (pure && header && ['transactions', 'checks'].includes(header.type)) figures.push(...c.tokens.filter((t) => t.kind === 'money' || t.kind === 'number' && numeric.some((n) => nearness(t, n) < l.h)))
    else if (pure && header) figures.push(...c.tokens.filter((t) => numeric.some((n) => nearness(t, n) < 4 * l.h)))
    else if (pure) figures.push(...c.tokens.filter((t) => t.kind === 'money'))
    else if (last.kind === 'money' && (header ? numeric.some((n) => nearness(last, n) < 1.5 * l.h) : c === cells.at(-1))) figures.push(last)
  }
  if (header && numeric.length) {
    const { values, used, unclear } = assign(figures, numeric)
    return { values, rest: tokens.filter((t) => !used.has(t)), unclear }
  }
  const last = figures.slice(-2)
  const values = new Map<Role, Token>()
  if (last.length) values.set('amount', last[0])
  if (last.length === 2) values.set('balance', last[1])
  return { values, rest: tokens.filter((t) => !last.includes(t)), unclear: last.length === 2 }
}

function dateColumnHit(w: Walker, l: TLine) {
  const { header } = w
  const column = header?.columns.find((c) => c.role === 'date' || c.role === 'posted')
  const at = l.tokens.findIndex((t) => t.kind === 'date')
  return !!column && at > 0 && at <= 3 && abs(l.tokens[at].x0 - column.x0) < 1.5 * l.h
}

function startRow(w: Walker, l: TLine, sharing?: Row): Row | null {
  const { invests, header, section } = w
  let tokens = l.tokens
  const r: Row = {
    lines: [l], carried: !!sharing, desc: [], descX: 0, values: new Map(), section, table: header, unclearColumn: false,
    ...(sharing ? { date: sharing.date, second: sharing.second } : {}),
  }
  if (!sharing) {
    const at = tokens.findIndex((t) => t.kind === 'date')
    r.date = tokens[at].date
    let used = [tokens[at]]
    const next = tokens[at + 1]
    const roles = header?.columns.filter((c) => c.role === 'date' || c.role === 'posted' || c.role === 'settle') ?? []
    if (next?.kind === 'date' && (roles.length > 1 || sameStyle(tokens[at], next) && (!header || header.columns.some((c) => c.role === 'desc' && c.x0 >= next.x1)))) {
      const order = roles.map((c) => c.role)
      if (order[0] === 'posted' && order[1] === 'date') { r.second = { role: 'posted', date: r.date! }; r.date = next.date }
      else r.second = { role: order[1] === 'settle' || invests ? 'settle' : 'posted', date: next.date! }
      used = [tokens[at], next]
    }
    tokens = tokens.filter((t) => !used.includes(t))
  }
  if (!tokens.length) return null
  const { values, rest, unclear } = pick(w, l, tokens)
  if (sharing && !values.size) return null
  r.values = values
  r.unclearColumn = unclear && !!header
  const text = header?.columns.filter((c) => ['desc', 'type', 'symbol', 'ref', 'check'].includes(c.role)) ?? []
  for (const c of cellsOf(rest)) {
    const column = nearestText(c, text)
    if (column?.role === 'symbol' && c.tokens.length === 1) r.symbol = c.text
    else if (header?.type === 'activity' && c.tokens.every((t) => t.kind === 'money')) r.unclearColumn = true
    else if (column?.role === 'type') r.type = r.type ? `${r.type} ${c.text}` : c.text
    else if (column?.role === 'check' && /^\d{2,10}\*?$/.test(c.tokens[0].text)) { r.check = digits(c.tokens[0].text); if (c.tokens.length > 1) r.desc.push(c.tokens.slice(1).map((t) => t.text).join(' ')) }
    else r.desc.push(c.text)
  }
  r.check ??= /^check (?:no\.? ?|number |# ?)?(\d{2,10})\b/i.exec(r.desc.join(' '))?.[1]
  const desc = text.find((c) => c.role === 'desc')
  r.descX = desc ? Math.min(desc.x0, rest[0]?.x0 ?? desc.x0) : rest[0]?.x0 ?? l.x0
  if (header && desc && rest.length) {
    const inDesc = rest.find((t) => t.x0 >= desc.x0 - l.h)
    if (inDesc) r.descX = Math.min(inDesc.x0, desc.x0 + 4 * l.h)
  }
  return r
}

function sameStyle(a: Token, b: Token) { return (a.date!.a !== undefined) === (b.date!.a !== undefined) && (a.date!.year === undefined) === (b.date!.year === undefined) }

/** "1234 01/05 100.00   1236* 01/09 45.10": several checks can share a line. */
function checksOn(w: Walker, l: TLine): Row[] {
  const { header, section } = w
  const out: Row[] = []
  const tokens = l.tokens.filter((t) => t.kind !== 'blank' && !/^[*^#]+$/.test(t.text))
  for (let k = 0; k + 1 < tokens.length;) {
    const group = tokens.slice(k, k + 3)
    const date = group.find((t) => t.kind === 'date')
    const amount = group.at(-1)
    const number = group.find((t) => /^\d{2,10}[*^]?$/.test(t.text))
    if (group.length < 3 || !date || amount?.kind !== 'money' || !number) return []
    out.push({
      lines: [l], date: date.date, carried: false, desc: [], descX: l.x0, check: digits(number.text), values: new Map([['amount', amount]]),
      section: section?.kind === 'checks' ? section : CHECKS, table: header ?? CHECK_TABLE, unclearColumn: false,
    })
    k += 3
  }
  return out
}

function holding(w: Walker, l: TLine, previous: TLine | null): boolean {
  const { style, s, header, section } = w
  if (section?.pending || !header) return false
  const { values, rest, unclear } = pick(w, l, l.tokens)
  const figures = [...values.values()].filter((t) => t.kind !== 'blank')
  const last = s.holdings.at(-1)
  const name = header.columns.find((c) => c.role === 'desc') ?? header.columns[0]
  if (!figures.length) {
    // A second line of a long name.
    const tail = last?.lines.at(-1)
    if (last && tail?.page === l.page && l.top - tail.bottom < 0.9 * l.h && last.lines.length < 4 && l.tokens[0].x0 >= last.descX - l.h && !/^(total|account|page)\b/i.test(l.text) && last.table === header) {
      last.lines.push(l)
      for (const c of cellsOf(rest)) if (!placeSymbol(w, last, c)) last.desc.push(c.text)
      return true
    }
    return false
  }
  if (!values.has('balance') && !(values.has('quantity') && values.has('price'))) return false
  const r: Row = { lines: [l], carried: false, desc: [], descX: name.x0, values, section, table: header, unclearColumn: unclear }
  for (const c of cellsOf(rest)) {
    // A figure with no column of its own must not end up in the name.
    if (c.tokens.every((t) => t.kind === 'money')) r.unclearColumn = true
    else if (!placeSymbol(w, r, c)) r.desc.push(c.text)
  }
  if (rest.length) r.descX = rest[0].x0
  if (!r.desc.length && !r.symbol && previous && previous.page === l.page && l.top - previous.bottom < 0.9 * l.h && !financial(previous) && !last?.lines.includes(previous)) {
    r.desc.push(previous.text)
    r.lines.unshift(previous)
  }
  const label = r.desc.join(' ')
  const cents = values.get('balance') && parseColumnMoney(values.get('balance')!.text, style.mark)
  if (/^(cash|core (account|position)|sweep|cash (and|&) (cash )?(investments?|equivalents?|sweep))\b/i.test(label) && !r.symbol && typeof cents === 'number' && values.get('quantity')?.kind !== 'number' && values.get('quantity')?.kind !== 'money') {
    s.cashHeld += cents
    s.facts.push(fact('cash', label, l, cents))
    return true
  }
  if (/\btotals?$/i.test(label) && typeof cents === 'number' && !values.has('quantity')) {
    s.totals.push({ section, cents, line: l, count: s.holdings.length, role: 'holdings' })
    return true
  }
  s.holdings.push(r)
  return true
}

function placeSymbol(w: Walker, r: Row, c: Cell) {
  const { header } = w
  const column = nearestText(c, header!.columns.filter((x) => !NUMERIC.has(x.role)))
  if (column?.role !== 'symbol' || r.symbol || c.tokens.length > 1) return false
  r.symbol = c.text
  return true
}

const CHECKS: Section = { title: 'Checks', sign: -1, kind: 'checks' }
const CHECK_TABLE: Header = { type: 'checks', columns: [], lines: 0 }

const percentRatio = (text: string, style: Style) => {
  const n = parseNumber(text.replace('%', ''), style.mark)
  return n === null ? undefined : scale(n).replace(/^0*(?=\d)/, '').replace(/\.?0+$/, '') || '0'
}

const nearness = (t: { x0: number; x1: number }, c: { x0: number; x1: number }) =>
  Math.min(abs(t.x1 - c.x1), abs(t.x0 - c.x0), abs((t.x0 + t.x1) / 2 - (c.x0 + c.x1) / 2))

const nearestText = (c: Cell, columns: Column[]) => [...columns].sort((a, b) => abs(a.x0 - c.x0) - abs(b.x0 - c.x0))[0] as Column | undefined

/** Matches figures to number columns, left to right, by whichever edge or centre lines up best. */
const assign = (figures: Token[], all: Column[]): { values: Map<Role, Token>; /** Includes figures of columns that are not kept. */ used: Set<Token>; unclear: boolean } => {
  const columns = all.filter((c) => NUMERIC.has(c.role))
  const values = new Map<Role, Token>()
  let unclear = false
  const taken = new Set<Column>()
  const put = (c: Column, t: Token) => { taken.add(c); if (c.role !== 'skip' && !values.has(c.role)) values.set(c.role, t) }
  if (figures.length === columns.length) { figures.forEach((t, i) => put(columns[i], t)); return { values, used: new Set(figures), unclear } }
  const pairs = figures.flatMap((t) => columns.map((c) => ({ t, c, d: nearness(t, c) }))).sort((a, b) => a.d - b.d)
  const placed = new Set<Token>()
  for (const { t, c, d } of pairs) {
    if (placed.has(t) || taken.has(c)) continue
    const rival = pairs.find((p) => p.t === t && p.c !== c && !taken.has(p.c))
    if (rival && d > 0.7 * rival.d && d > 4) unclear = true
    placed.add(t)
    put(c, t)
  }
  return { values, used: placed, unclear }
}
