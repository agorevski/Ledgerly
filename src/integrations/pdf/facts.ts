import { addDays, diffDays } from '@/core/dates'
import type { ActivityKind, ContributionSource, Institution } from '@/core/types'
import type { Line } from './layout'
import { tokenise, type Style, type TLine, type Token } from './tokens'
import type { StatementKind } from './types'
import { readDate, resolveDate, type DayOrder, type Period, type PrintedDate } from './values'

/* What the statement says about itself: kind, institution, period, number style. */

const SIGNALS: Record<Exclude<StatementKind, 'unknown'>, [RegExp, number][]> = {
  card: [
    [/minimum (payment|amount) due/i, 3], [/credit (limit|line)/i, 2], [/payment due date/i, 2], [/credit card/i, 1],
    [/new balance/i, 1], [/cash advance/i, 1], [/\b(visa|mastercard|american express|discover)\b/i, 1], [/purchases/i, 1], [/annual percentage rate/i, 1],
  ],
  bank: [
    [/\b(checking|chequing|savings|current account|money market account)\b/i, 2], [/(beginning|opening|ending|closing) balance/i, 1],
    [/\bwithdrawals?\b/i, 1], [/\bdeposits?\b/i, 1], [/checks? paid/i, 2], [/overdraft|direct deposit|member fdic|sort code/i, 1], [/paid (in|out)|money (in|out)/i, 2],
  ],
  brokerage: [
    [/brokerage|investment account|securities account/i, 3], [/\b(holdings|positions)\b/i, 2], [/cost basis/i, 2], [/market value/i, 1],
    [/securities (bought|sold|purchased)/i, 2], [/\bsipc\b/i, 1], [/\bdividends?\b/i, 1], [/\b(quantity|shares)\b/i, 1],
    [/portfolio/i, 1], [/\b(symbol|ticker|cusip)\b/i, 1],
  ],
  retirement: [
    [/40[13] ?\([akb]\)|\b457\b|retirement (plan|savings|account)|pension plan/i, 4], [/\bvest(ed|ing)\b/i, 2], [/employer|company match/i, 2],
    [/contributions?/i, 1], [/\b(roth |traditional |rollover |sep |simple )?ira\b/i, 3], [/participant/i, 2], [/deferral|pre-?tax/i, 1],
  ],
}

/** A stated account number and period make weaker wording enough. */
export const classify = (text: string, anchored: boolean): StatementKind => {
  const scores = (Object.keys(SIGNALS) as (keyof typeof SIGNALS)[])
    .map((kind) => ({ kind, score: SIGNALS[kind].reduce((n, [re, w]) => n + (re.test(text) ? w : 0), 0) }))
    .sort((a, b) => b.score - a.score)
  return scores[0].score >= (anchored ? 2 : 3) ? scores[0].kind : 'unknown'
}

const INSTITUTIONS: [RegExp, string, Institution['kind']][] = [
  [/netbenefits/i, 'Fidelity NetBenefits', 'retirement'], [/fidelity/i, 'Fidelity', 'brokerage'], [/schwab/i, 'Charles Schwab', 'brokerage'],
  [/vanguard/i, 'Vanguard', 'brokerage'], [/merrill/i, 'Merrill Lynch', 'brokerage'], [/e\*trade/i, 'E*TRADE', 'brokerage'],
  [/morgan stanley/i, 'Morgan Stanley', 'brokerage'], [/\bchase\b/i, 'JPMorgan Chase', 'bank'], [/bank of america/i, 'Bank of America', 'bank'],
  [/wells fargo/i, 'Wells Fargo', 'bank'], [/citi(bank|\b)/i, 'Citibank', 'bank'], [/american express/i, 'American Express', 'card'],
  [/\bdiscover\b/i, 'Discover', 'card'], [/capital one/i, 'Capital One', 'bank'], [/\bempower\b/i, 'Empower', 'retirement'],
  [/u\.?s\.? bank\b/i, 'U.S. Bank', 'bank'], [/\bpnc\b/i, 'PNC', 'bank'], [/\bally bank\b/i, 'Ally Bank', 'bank'],
]
/** Looks only at the letterhead: further down, names belong to payees and funds. */
export const findInstitution = (lines: Line[], pageHeight: number) => {
  const head = lines.filter((l) => l.page === lines[0]?.page && l.top < pageHeight * 0.2)
  for (const l of head) {
    const hit = INSTITUTIONS.find(([re]) => re.test(l.text))
    if (hit) return { name: hit[1], kind: hit[2] }
  }
  return undefined
}

const JOIN = /^(through|thru|to|until|and|[-–—])$/i
const PERIOD_WORDS = /statement|period|cycle|opening|from|for the|activity|month|quarter/i

const periodOn = (line: TLine, order: DayOrder): Period | null => {
  const inMonth = /\b([a-z]{3,9})\.? (\d{1,2}) ?[-–] ?(\d{1,2}),? (\d{4})\b/i.exec(line.text)
  if (inMonth) {
    const start = readDate(`${inMonth[1]} ${inMonth[2]}, ${inMonth[4]}`)
    const end = readDate(`${inMonth[1]} ${inMonth[3]}, ${inMonth[4]}`)
    const from = start && resolveDate(start, order, {})
    const to = end && resolveDate(end, order, {})
    if (from && to && from < to) return { from, to }
  }
  for (let i = 0; i + 2 < line.tokens.length; i++) {
    const [a, j, b] = line.tokens.slice(i, i + 3)
    if (!a.date || !b.date || !JOIN.test(j.text)) continue
    const to = resolveDate(b.date, order, {})
    const from = to && resolveDate(a.date, order, { to })
    if (from && to && from < to && diffDays(from, to) <= 400) return { from, to }
  }
  return null
}

const END_LABEL = /(statement (closing |end(ing)? )?date|closing date|(quarter|month|period|year)[- ]end(ed|ing)?|as of|statement ending|date of statement)[: ]*/i

export const findPeriod = (lines: TLine[], order: DayOrder): Period => {
  const candidates = lines.filter((l) => !l.tokens.some((t) => t.kind === 'money'))
  const ranges = candidates.flatMap((l, i) => {
    const p = periodOn(l, order)
    return p ? [{ p, rank: (PERIOD_WORDS.test(l.text) || PERIOD_WORDS.test(candidates[i - 1]?.text ?? '') ? 0 : 1) + (l.page > 2 ? 2 : 0) }] : []
  }).sort((a, b) => a.rank - b.rank)
  if (ranges.length) return ranges[0].p
  for (let i = 0; i < lines.length; i++) {
    const m = END_LABEL.exec(lines[i].joined)
    if (!m) continue
    const after = lines[i].tokens.findIndex((t, k) => t.date && lines[i].starts[k] >= m.index + m[0].length - 1)
    const label = lines[i].tokens.find((_, k) => lines[i].starts[k] >= m.index)
    const below = lines[i + 1]?.tokens.find((t) => t.date && label && t.x1 > label.x0 - 10 && t.x0 < label.x1 + 80)
    const date = (after >= 0 ? lines[i].tokens[after] : below)?.date
    const to = date?.year !== undefined ? resolveDate(date, order, {}) : null
    if (to) return { to }
  }
  return {}
}

/** Reads number and date conventions from the whole document before any value is interpreted. */
export const readStyle = (lines: Line[]): { style: Style; period: Period; ambiguous: boolean } => {
  let dot = 0
  let comma = 0
  let mdy = 0
  let dmy = 0
  const printed: PrintedDate[] = []
  const years = new Set<number>()
  for (const l of lines) for (const [at, w] of l.words.entries()) {
    if (/\d\.\d{2}\D*$/.test(w.text)) dot++
    else if (/\d,\d{2}\D*$/.test(w.text)) comma++
    const y = /\b(20\d{2})\b/.exec(w.text)
    if (y) years.add(Number(y[1]))
    const d = readDate(w.text)
    // Inside a description "13-5" is a unit number, not a date, so only full dates and leading ones count.
    if (d?.a === undefined || (d.year === undefined && at > 1)) continue
    printed.push(d)
    if (d.a > 12 && d.b! <= 12) dmy++
    else if (d.b! > 12 && d.a <= 12) mdy++
  }
  const mark = comma > dot ? ',' : '.'
  const attempt = (order: DayOrder) => {
    const style: Style = { mark, order, years }
    const period = findPeriod(lines.map((l) => tokenise(l, style)), order)
    const fits = printed.filter((p) => {
      const d = resolveDate(p, order, period)
      return d && period.to && d <= addDays(period.to, 5) && d >= addDays(period.from ?? addDays(period.to, -95), -10)
    }).length
    return { style, period, fits }
  }
  if (mdy || dmy) return { ...attempt(dmy > mdy ? 'dmy' : 'mdy'), ambiguous: mdy > 0 && dmy > 0 && Math.min(mdy, dmy) * 5 > Math.max(mdy, dmy) }
  const us = attempt('mdy')
  if (!printed.some((p) => p.a !== p.b)) return { ...us, ambiguous: false }
  const world = attempt('dmy')
  if (us.fits !== world.fits) return { ...(us.fits > world.fits ? us : world), ambiguous: false }
  return { ...(lines.some((l) => /[£€]/.test(l.text)) ? world : us), ambiguous: true }
}

/* Labels */

export const OPENING = /(?:(?:beginning|opening|previous|starting|prior)(?: statement| account| ledger| total| vested| market)*(?: balance| value)|balance (?:brought )?forward|balance last statement)\b/i
export const CLOSING = /(?:(?:ending|closing|new|final)(?: statement| account| ledger| total| vested| market)*(?: balance| value)(?: total)?|balance carried forward|total (?:account|portfolio) (?:value|balance)|account (?:value|balance)(?= (?:on|as of))|balance (?:on|as of))\b/i
export const CASH_OPENING = /(?:beginning|opening)(?: core| settlement| money market)? cash(?: balance)?\b/i
export const CASH_CLOSING = /(?:ending|closing)(?: core| settlement| money market)? cash(?: balance)?\b/i
export const CREDIT_LIMIT = /(?:total )?credit (?:limit|line)\b/i
export const AVAILABLE = /(?:available credit|credit available|available balance)\b/i
export const VESTED = /(?:(?:total |your )?vested(?: account)?(?: balance| value| amount| percentage| percent)?)\b/i
export const NET_CHANGE = /(?:net change|change in account (?:value|balance))\b/i
export const GAIN = /(?:change in (?:market |investment |the )?value|(?:net )?(?:investment )?(?:gain|loss|gains|losses|earnings)(?: ?\/ ?| and | or )?(?:loss|gain|losses)?|(?:market |investment )(?:gain|appreciation|performance|results)|dividends(?: and| &)? interest|investment (?:income|return))\b/i
export const RETURN = /(?:(?:your |personal |total )*rate of return|(?:total |net |account |personal )?(?:return|performance)|realized gain|unrealized gain)\b/i
export const FEES = /(?:total )?(?:(?:administrative|admin|recordkeeping|advisory|management|plan|account|service|maintenance|investment|participant)(?: and| &)? ?)*(?:fees?|expenses)\b/i
export const CONTRIBUTION = /(?:(?:your|employee|employer|company|total|safe harbor|pre-?tax|before-?tax|after-?tax|roth|traditional|salary|elective|catch-?up|rollover|matching|profit[- ]sharing|401\(k\)|discretionary|non-?elective)[ -]*)*(?:contributions?|deferrals?|match|rollovers?|profit[- ]sharing|pre-?tax|roth|before-?tax|after-?tax)\b/i
export const WITHDRAWAL = /(?:(?:total|your|loan|hardship|in-service) )*(?:withdrawals?|distributions?|loans? (?:issued|withdrawals?))\b/i

/** Undefined when the statement does not say which tax bucket the money went to. */
export const contributionSource = (text: string): ContributionSource | undefined => {
  if (/roll-?over/i.test(text)) return 'rollover'
  if (/match/i.test(text)) return 'employer-match'
  if (/employer|company|profit|non-?elective|safe harbor|discretionary/i.test(text)) return 'employer-other'
  if (/after-?tax/i.test(text)) return 'after-tax'
  if (/roth/i.test(text)) return 'employee-roth'
  if (/pre-?tax|before-?tax|traditional/i.test(text)) return 'employee-traditional'
  return undefined
}

export const activityKind = (text: string): ActivityKind | 'transfer' | undefined => {
  if (/reinvest/i.test(text)) return 'reinvest'
  if (/\bsplit\b/i.test(text)) return 'split'
  if (/\bmerger\b/i.test(text)) return 'merger'
  if (/spin-?\s?off/i.test(text)) return 'spin-off'
  if (/return of (capital|principal)/i.test(text)) return 'return-of-capital'
  if (/contribution|deferral|\bmatch\b|rollover|profit sharing/i.test(text)) return 'contribution'
  if (/dividend|cap(ital)?\.? gain|\bdiv\b/i.test(text)) return 'dividend'
  if (/\binterest\b/i.test(text)) return 'interest'
  if (/\bfees?\b|commission|expense/i.test(text)) return 'fee'
  if (/\b(bought|buy|purchased?|exchange in)\b/i.test(text)) return 'buy'
  if (/\b(sold|sell|sale|redemption|redeemed|exchange out)\b/i.test(text)) return 'sell'
  if (/withdrawal|distribution/i.test(text)) return 'distribution'
  if (/transfer|journal|deposit|\bach\b|\bwire\b|\beft\b/i.test(text)) return 'transfer'
  return undefined
}

/* Sections */

export interface Section { title: string; sign?: 1 | -1; ignore?: boolean; pending?: boolean; kind?: 'checks' }

/** "PAT EXAMPLE #1234: Transactions" */
export const CARDHOLDER = /^[^#\d]{0,60}#\d{4}: /

const words = (s: string) => s.split(' ').length
/** Names of products. "Credit card" does not say that money came in, nor "deposit account". Purchases with a debit card do leave a bank account. */
const PRODUCT = /\b(?:credit (?:card|union|line|account)|(?:charge|payment|purchas(?:e|ing)) card|deposit account)s?\b/gi

/** A heading that says which way the money in the rows below it went. */
export const sectionOf = (raw: string, kind: StatementKind): Section | null => {
  const title = raw.replace(CARDHOLDER, '').replace(/\(continued\)|continued|[-–—:*]+$/gi, '').replace(/^[*•\-–—\s]+/, '').trim()
  if (!title || words(title) > 9 || !/^[a-z]/i.test(title)) return null
  const t = title.toLowerCase().replace(PRODUCT, ' ').replace(/\s+/g, ' ').trim()
  // The title of the document, not of a group of rows.
  if (!t || (/\bstatement$/.test(t) && !/\b(?:this|last|previous|your) statement$/.test(t))) return null
  if (/^(daily|ending daily|average)\b.*balance|balance summary|daily balances?$/.test(t)) return { title, ignore: true }
  if (/^pending\b/.test(t)) return { title, pending: true }
  const starts = /^(?:(?:your|new|other|total|electronic|atm|debit|credit|miscellaneous|account|online|card|standard|regular|and|&) )*?(deposits?|credits?|additions|withdrawals?|debits?|subtractions|checks?|cheques?|fees?|service (?:fees?|charges?)|payments?|purchases?|cash advances?|interest|transactions?|activity|charges|balance transfers?|money (?:in|out)|dividends?|contributions?|securities|trades?|distributions?)\b/.exec(t)
  if (!starts) return null
  const into = /\b(deposits?|credits?|additions|money in|contributions?|dividends?)\b/.test(t)
  const out = /\b(withdrawals?|debits?|subtractions|checks?|cheques?|fees?|charges?|purchases?|cash advances?|money out|balance transfers?|distributions?)\b/.test(t)
  const heading = /^(?:[a-z&/,-]+ ?)+$/.test(t.replace(/[()]/g, ''))
  if (!heading) return null
  if (into && out) return { title }
  if (/^(electronic |other )?payments?\b/.test(t) && kind !== 'card') return { title, sign: into ? undefined : -1 }
  if (/\bchecks?|cheques?\b/.test(t) && out && !into) return { title, sign: -1, kind: 'checks' }
  if (into || (kind === 'card' && /\bpayments?\b/.test(t))) return { title, sign: 1 }
  if (/^interest (charged|charges)|^interest$/.test(t)) return { title, sign: kind === 'card' ? -1 : /charge/.test(t) ? -1 : 1 }
  if (/^interest (paid|earned|credited)/.test(t)) return { title, sign: 1 }
  if (out) return { title, sign: -1 }
  return { title }
}

const SUMMARY = /^(?:(?:total|other|new|your|minimum|standard|past|current|statement|previous|all|and|&|number of|average|annual|days in|late) ?)*(?:payments?|credits?|purchases|cash advances?|balance transfers?|fees?|interest|deposits?|withdrawals?|additions|subtractions|checks|due|amount|balance|billing cycle|overdraft|rewards?|points|apy|percentage yield)\b/i
/** A line of an account summary: every text cell is a familiar label for the figure beside it. */
export const isSummary = (labels: string[]) => labels.length > 0 && labels.every((l) => words(l) <= 8 && SUMMARY.test(l))

/* Table headings */

export type Role =
  | 'date' | 'posted' | 'settle' | 'desc' | 'type' | 'symbol' | 'ref' | 'check'
  | 'debit' | 'credit' | 'amount' | 'balance' | 'quantity' | 'price' | 'cost' | 'fee' | 'skip'
export const NUMERIC: ReadonlySet<Role> = new Set(['debit', 'credit', 'amount', 'balance', 'quantity', 'price', 'cost', 'fee', 'skip'])

export const roleOf = (raw: string): Role | null => {
  let t = raw.toLowerCase()
  if (/%|percent|alloc|yield/.test(t)) return 'skip'
  if (/beginning|opening|previous|prior/.test(t) && /value|balance|units|shares|quantity/.test(t)) return 'skip'
  if (/settle/.test(t)) return 'settle'
  if (/post/.test(t)) return 'posted'
  if (/\bdate\b|^day$/.test(t)) return 'date'
  if (/\best\b|estimated|annual|accrued/.test(t)) return 'skip'
  if (/(unit|average|avg\.?|per share) .*cost|cost ?(\/|per)|gain|loss/.test(t)) return 'skip'
  if (/\bcost\b|book value/.test(t)) return 'cost'
  if (/\b(price|nav)\b|(unit|share) value/.test(t)) return 'price'
  if (/quantity|\bshares\b|\bunits\b|\bqty\b/.test(t)) return 'quantity'
  if (/symbol|ticker|cusip/.test(t)) return 'symbol'
  if (/commission|\bfees?\b/.test(t)) return 'fee'
  t = t.replace(PRODUCT, ' ').trim()
  const debit = /withdrawal|debit|subtraction|charges?\b|money out|paid out|payments? out/.test(t)
  const credit = /deposit|credit|addition|money in|paid in|receipts/.test(t)
  if (debit && credit) return 'amount'
  if (debit) return 'debit'
  if (credit) return 'credit'
  if (/\bbalance\b|\bvalue\b/.test(t)) return 'balance'
  if (/\bamount\b|^total$/.test(t)) return 'amount'
  if (/check|cheque|serial/.test(t)) return 'check'
  if (/\bref\b|reference|\bnumber\b|\bno\.?$/.test(t)) return 'ref'
  if (/\btype\b|\baction\b|^activity$|category/.test(t)) return 'type'
  if (/description|detail|payee|merchant|transactions?\b|particulars|memo|security|securities|\bfunds?\b|investments?\b|holdings?\b|\bname\b|source|options?\b|payment/.test(t)) return 'desc'
  return null
}

export interface Column { role: Role; x0: number; x1: number; text: string }
export type TableType = 'transactions' | 'activity' | 'checks' | 'holdings' | 'daily' | 'side-by-side'
export interface Header { type: TableType; columns: Column[]; lines: number; /** Two columns claim the same meaning and nothing says which is current. */ clash?: boolean; /** Some cards head the description column "Purchases" or "Payments and credits". */ section?: Section }

const typeOf = (columns: Column[], kind: StatementKind): TableType | null => {
  const count = (r: Role) => columns.filter((c) => c.role === r).length
  const has = (...roles: Role[]) => roles.some((r) => count(r) > 0)
  const invests = kind === 'brokerage' || kind === 'retirement'
  if (has('date', 'posted')) {
    if (count('date') > 1 && count('desc') > 1) return 'side-by-side'
    if (has('quantity', 'price', 'symbol') && has('amount', 'debit', 'credit', 'balance', 'quantity')) return 'activity'
    if (has('amount', 'debit', 'credit')) return has('check', 'ref') && !has('desc', 'type') ? 'checks' : invests ? 'activity' : 'transactions'
    return has('balance') ? 'daily' : null
  }
  if (has('balance') && has('quantity')) return 'holdings'
  if (invests && has('desc', 'symbol') && has('balance')) return 'holdings'
  return null
}

const close = (a: Line, b: Line) => a.page === b.page && b.top - a.bottom < 1.1 * Math.max(a.h, b.h)

/** Headings can be stacked over up to four lines; cells that overlap sideways belong to one column. */
export const headerAt = (lines: TLine[], i: number, kind: StatementKind, order: DayOrder): Header | null => {
  let best: Header | null = null
  let score = 0
  let columns: { x0: number; x1: number; text: string }[] = []
  for (let n = 0; n < 4 && i + n < lines.length; n++) {
    const line = lines[i + n]
    if (n > 0 && !close(lines[i + n - 1], line)) break
    if (line.tokens.some((t) => t.kind === 'money' || t.kind === 'percent' && /\d/.test(t.text) || t.kind === 'date' && t.date?.year === undefined || /\d{4,}/.test(t.text) && t.kind !== 'date') || line.tokens.length > 40) break
    const cells = splitHeading(line.tokens)
    if (n === 0 && !cells.some((c) => roleOf(c.text)) && cells.length < 2) return null
    columns = columns.map((c) => ({ ...c }))
    for (const c of cells) {
      const into = columns.filter((o) => Math.min(o.x1, c.x1) - Math.max(o.x0, c.x0) > 0)
      if (into.length === 1) Object.assign(into[0], { x0: Math.min(into[0].x0, c.x0), x1: Math.max(into[0].x1, c.x1), text: `${into[0].text} ${c.text}` })
      else if (!into.length) columns.push({ ...c })
    }
    const named = headingSection(columns, kind)
    const typed = columns.flatMap((c): Column[] => { const role = c === named?.column ? 'desc' : words(c.text) > 6 ? null : roleOf(c.text); return role ? [{ ...c, role }] : [] }).sort((a, b) => a.x0 - b.x0)
    if (typed.filter((c) => c.role === 'desc').length > 1) {
      const action = typed.find((c) => /^(transaction|activity)$/i.test(c.text))
      if (action) action.role = 'type'
    }
    const type = typeOf(typed, kind)
    if (type === 'activity' && typed.some((c) => c.role === 'amount') && !typed.some((c) => c.role === 'credit')) {
      for (const c of typed) if (c.role === 'debit') c.role = 'fee'
    }
    const clash = keepLatest(typed, order)
    const now = typed.length - (columns.length - typed.length) * 0.5 - (clash ? 0.5 : 0)
    if (type && now > score) { best = { type, columns: typed, lines: n + 1, ...(clash ? { clash } : {}), ...(named ? { section: named.section } : {}) }; score = now }
  }
  return best
}

const headingSection = <T extends { text: string }>(columns: T[], kind: StatementKind): { column: T; section: Section } | null => {
  const roles = columns.map((c) => roleOf(c.text))
  if (kind !== 'card' && kind !== 'bank' || roles.includes('desc') || !roles.includes('amount') || !roles.some((r) => r === 'date' || r === 'posted')) return null
  const found = columns.flatMap((column, i) => {
    const section = roles[i] === null || roles[i] === 'credit' || roles[i] === 'debit' || roles[i] === 'fee' ? sectionOf(column.text, kind) : null
    return section?.sign ? [{ column, section }] : []
  })
  return found.length === 1 ? found[0] : null
}

/** Plans print figures for the start and end of the period side by side. Only the later ones describe the closing position. */
const keepLatest = (columns: Column[], order: DayOrder): boolean => {
  let clash = false
  for (const role of ['quantity', 'price', 'balance', 'cost'] as const) {
    const same = columns.filter((c) => c.role === role)
    if (same.length < 2) continue
    const stamp = (c: Column) => {
      const parts = c.text.split(' ')
      const date = [3, 2, 1].map((n) => readDate(parts.slice(-n).join(' '))).find(Boolean)
      return (date && resolveDate(date, order, {})) ?? (/ending|closing|current/i.test(c.text) ? '~' : '')
    }
    const best = [...same].sort((a, b) => (stamp(a) < stamp(b) ? 1 : -1))
    if (stamp(best[0]) && stamp(best[0]) !== stamp(best[1])) for (const c of best.slice(1)) c.role = 'skip'
    else clash = true
  }
  return clash
}

/** Tight tables leave only a word space between headings, so a cell naming several roles is split between them. */
const splitHeading = (tokens: Token[]) => {
  const out: { x0: number; x1: number; text: string }[] = []
  let cell = -1
  for (const t of tokens) {
    const last = out.at(-1)
    const single = /^(date|description|amount|balance|quantity|price|symbol|debits?|credits?|withdrawals?|deposits?)$/i
    const [left, right] = last && t.cell === cell ? [roleOf(last.text), roleOf(t.text)] : [null, null]
    const split = last && t.cell === cell && (single.test(t.text) && single.test(last.text.split(' ').at(-1)!)
      || left !== right && NUMERIC.has(left!) && ['cost', 'price', 'quantity', 'debit', 'credit'].includes(right!))
    if (last && t.cell === cell && !split) { last.x1 = t.x1; last.text += ` ${t.text}` } else out.push({ x0: t.x0, x1: t.x1, text: t.text })
    cell = t.cell
  }
  return out
}

