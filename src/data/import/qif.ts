import { AMBIGUOUS_DATES, compactDraft, detectDateOrder, detectDecimal, parseAmount, parseDate, tidy } from './shared'
import type { DateOrder, DraftSplit, DraftTransaction, ParsedImport, RowError } from './shared'

const CASH_TYPES = /^!type:\s*(bank|ccard|cash|oth\s*[al])/i

/** "Food:Dining/Class" keeps the category; "[Savings]" is a transfer. */
const readCategory = (s: string): { category?: string; transferAccount?: string } => {
  const transfer = /^\[(.+?)\]/.exec(s.trim())
  if (transfer) return { transferAccount: transfer[1].trim() }
  const category = tidy(s.split('/')[0])
  return category ? { category } : {}
}

export const parseQif = (input: string, options: { dateOrder?: DateOrder; fallbackDateOrder?: 'mdy' | 'dmy' } = {}): ParsedImport => {
  const lines = input.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const records: { line: number; fields: string[]; account: string }[] = []
  const accounts = new Set<string>()
  const skipped = new Set<string>()
  let mode: 'cash' | 'account' | 'skip' = 'cash'
  let account = ''
  let fields: string[] = []
  let startLine = 1
  const endRecord = () => {
    if (fields.length && mode === 'cash') records.push({ line: startLine, fields, account })
    if (fields.length && mode === 'account') {
      const name = fields.find((f) => f[0] === 'N')?.slice(1).trim()
      if (name) account = name
    }
    fields = []
  }
  lines.forEach((raw, i) => {
    const text = raw.trimEnd()
    if (!text.trim()) return
    if (text[0] === '!') {
      endRecord()
      if (/^!(option|clear)/i.test(text)) return
      if (/^!account/i.test(text)) mode = 'account'
      else if (CASH_TYPES.test(text)) mode = 'cash'
      else {
        mode = 'skip'
        if (/^!type:\s*invst/i.test(text)) skipped.add('Investment trades in this file are not imported. Add them under Investments.')
      }
    } else if (text[0] === '^') endRecord()
    else {
      if (!fields.length) startLine = i + 1
      fields.push(text)
    }
  })
  endRecord()

  const valuesOf = (codes: string) => records.flatMap((r) => r.fields.filter((f) => codes.includes(f[0])).map((f) => f.slice(1)))
  const detected = detectDateOrder(valuesOf('D'), options.fallbackDateOrder)
  const dateOrder = options.dateOrder ?? detected.order
  const dateOrderAmbiguous = !options.dateOrder && detected.ambiguous
  const decimal = detectDecimal(valuesOf('TU$'))
  const drafts: DraftTransaction[] = []
  const errors: RowError[] = []
  const warnings = [...skipped]

  for (const r of records) {
    const fail = (message: string) => errors.push({ line: r.line, message, raw: r.fields.join(' | ') })
    const field = (code: string) => r.fields.find((f) => f[0] === code)?.slice(1).trim() ?? ''
    const rawDate = field('D')
    const date = parseDate(rawDate, dateOrder)
    if (!date) { fail(rawDate ? `"${rawDate}" is not a valid date` : 'The date is missing'); continue }
    const rawAmount = field('T') || field('U')
    const amount = parseAmount(rawAmount, decimal)
    const payee = tidy(field('P'))
    if (/^opening balance$/i.test(payee)) {
      warnings.push('The opening balance entry was left out. Set it on the account instead.')
      continue
    }
    if (amount === null) { fail(rawAmount ? `"${rawAmount}" is not a valid amount` : 'The amount is missing'); continue }
    if (!amount) { fail('The amount is zero'); continue }

    const splits: DraftSplit[] = []
    let badSplit = false
    for (const f of r.fields) {
      const value = f.slice(1).trim()
      const last = splits[splits.length - 1]
      if (f[0] === 'S') {
        const c = readCategory(value)
        splits.push({ amount: 0, ...(c.category ? { category: c.category } : {}) })
        // One transaction cannot be part spending and part transfer.
        if (c.transferAccount) badSplit = true
      } else if (f[0] === 'E' && last) last.note = tidy(value)
      else if (f[0] === '$' && last) {
        const part = parseAmount(value, decimal)
        if (part === null) badSplit = true
        else last.amount = part
      }
    }
    if (splits.length && (badSplit || splits.reduce((s, x) => s + x.amount, 0) !== amount)) {
      warnings.push(`Line ${r.line}: the split could not be used, so "${payee || 'this transaction'}" is imported as a single amount.`)
      splits.length = 0
    }
    const memo = tidy(field('M'))
    if (r.account) accounts.add(r.account)
    drafts.push(compactDraft({
      line: r.line, date, amount, payee: payee || memo || 'Unknown payee', memo: payee ? memo : '', checkNumber: field('N'), sourceAccount: r.account,
      ...(splits.length ? { splits } : readCategory(field('L'))),
    }))
  }
  if (!drafts.length && !errors.length) warnings.push('The file contains no transactions.')
  if (dateOrderAmbiguous) warnings.push(AMBIGUOUS_DATES)
  if (accounts.size > 1) warnings.push('The file contains more than one account. Import them one at a time.')
  return { format: 'qif', drafts, errors, warnings, sourceAccounts: [...accounts], dateOrder, dateOrderAmbiguous }
}
