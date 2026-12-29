import type { Cents } from '@/core/types'
import { compactDraft, detectDecimal, parseAmount, parseDate, tidy } from './shared'
import type { DraftTransaction, ParsedImport, RowError } from './shared'

export interface OfxImport extends ParsedImport {
  /** Closing balance per account number, when the bank states it. */
  balances: { account: string; amount: Cents; date?: string }[]
  currency?: string
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all
    const code = dec ? Number(dec) : parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

const TAG = /<(\/?)([A-Za-z][\w.]*)\s*(\/?)>([\s\S]*?)(?=<\/?[A-Za-z][\w.]*\s*\/?>|$)/g

/** Reads both OFX 1 (SGML, closing tags optional) and OFX 2 (XML) as a flat stream of tags. */
export const parseOfx = (input: string): OfxImport => {
  // CDATA is unwrapped in place, keeping its line breaks so line numbers stay right.
  const text = input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'))
  const drafts: DraftTransaction[] = []
  const errors: RowError[] = []
  const warnings: string[] = []
  const accounts = new Set<string>()
  const balances: OfxImport['balances'] = []
  const amounts = [...text.matchAll(/<TRNAMT>\s*([^<\r\n]*)/gi)].map((m) => m[1])
  const decimal = detectDecimal(amounts)

  let account = ''
  let currency: string | undefined
  let current: { line: number; from: number; fields: Record<string, string> } | null = null
  let inAccount = false
  let balance: { amount?: Cents; date?: string } | null = null
  let line = 1
  let counted = 0
  const lineAt = (index: number) => {
    for (; counted < index; counted++) if (text[counted] === '\n') line++
    return line
  }
  const finish = (to: number) => {
    if (!current) return
    const { fields: f, line: at, from } = current
    current = null
    const fail = (message: string) => void errors.push({ line: at, message, raw: text.slice(from, to).replace(/\s+/g, ' ').trim() })
    const date = parseDate((f.DTPOSTED ?? f.DTUSER ?? '').slice(0, 8), 'ymd')
    if (!date) return fail(f.DTPOSTED ? `"${f.DTPOSTED}" is not a valid date` : 'The date is missing')
    const amount = parseAmount(f.TRNAMT ?? '', decimal)
    if (amount === null) return fail(f.TRNAMT ? `"${f.TRNAMT}" is not a valid amount` : 'The amount is missing')
    if (!amount) return fail('The amount is zero')
    const memo = tidy(f.MEMO)
    const payee = tidy(f.NAME) || memo || (f.CHECKNUM ? `Check ${f.CHECKNUM}` : tidy(f.TRNTYPE)) || 'Unknown payee'
    drafts.push(compactDraft({
      line: at, date, amount, payee, memo: memo === payee ? '' : memo, fitId: f.FITID, checkNumber: f.CHECKNUM, sourceAccount: account,
    }))
  }

  for (const m of text.matchAll(TAG)) {
    const [, slash, rawName, selfClosing, rawValue] = m
    const name = rawName.toUpperCase()
    const value = decode(rawValue).trim()
    if (slash) {
      if (name === 'STMTTRN' || name === 'BANKTRANLIST') finish(m.index)
      if (/ACCTFROM$/.test(name)) inAccount = false
      if (name === 'LEDGERBAL') {
        if (balance?.amount !== undefined) balances.push({ account, amount: balance.amount, ...(balance.date ? { date: balance.date } : {}) })
        balance = null
      }
      continue
    }
    if (selfClosing) continue
    if (name === 'STMTTRN') {
      finish(m.index)
      current = { line: lineAt(m.index), from: m.index, fields: {} }
    } else if (current) current.fields[name] ??= value
    else if (/^(BANK|CC|INV)ACCTFROM$/.test(name)) inAccount = true
    else if (name === 'ACCTID' && inAccount) {
      account = value
      accounts.add(value)
    } else if (name === 'CURDEF') currency = value
    else if (name === 'LEDGERBAL') balance = {}
    else if (name === 'BALAMT' && balance) balance.amount = parseAmount(value, decimal) ?? undefined
    else if (name === 'DTASOF' && balance) balance.date = parseDate(value.slice(0, 8), 'ymd') ?? undefined
  }
  finish(text.length)

  if (!/<OFX>/i.test(text)) warnings.push('This does not look like an OFX or QFX file.')
  else if (!drafts.length && !errors.length) warnings.push('The file contains no transactions.')
  if (accounts.size > 1) warnings.push('The file contains more than one account. Import them one at a time.')
  if (/<(BUY|SELL|REINVEST)[A-Z]*>/i.test(text)) warnings.push('Investment trades in this file are not imported. Add them under Investments.')
  return {
    format: 'ofx', drafts, errors, warnings, sourceAccounts: [...accounts], dateOrder: 'ymd', dateOrderAmbiguous: false,
    balances, ...(currency ? { currency } : {}),
  }
}
