import { describe, expect, test } from 'vitest'
import { configureMoney } from '@/core/money'
import type { Account, Category, Transaction } from '@/core/types'
import { transactionsToCsv } from '../export'
import { analyzeCsv, csvToDrafts, decodeFile, parseCsv, parseCsvImport, parseImportFile, parseOfx, parseQif, prepareImport, toTransactions } from './index'
import { detectDateOrder, parseAmount, parseDate } from './shared'

const account = (id: string, name: string): Account => ({ id, name, kind: 'checking', institution: '', color: '', openingBalance: 0, openingDate: '2025-01-01', archived: false, order: 0 })
const category = (id: string, kind: Category['kind'] = 'expense'): Category => ({ id, name: id[0].toUpperCase() + id.slice(1), kind, icon: '', color: '' })
const tx = (t: Partial<Transaction>): Transaction => ({ id: 'x', date: '2026-01-05', type: 'expense', amount: 550, accountId: 'a', payee: 'Cafe', tags: [], status: 'cleared', createdAt: 0, ...t })
const ledger = (transactions: Transaction[] = []) => ({
  accounts: [account('a', 'Checking'), account('b', 'Savings')],
  categories: [category('dining'), category('groceries'), category('salary', 'income')],
  rules: [] as { id: string; match: string; categoryId: string }[],
  transactions,
})
let n = 0
const convert = (rows: ReturnType<typeof prepareImport>, data = ledger()) =>
  toTransactions(rows, { accountId: 'a', categories: data.categories, now: 1000, createId: () => `new-${n++}` })

describe('values', () => {
  test('dates', () => {
    for (const [s, order, out] of [
      ['01/02/2026', 'mdy', '2026-01-02'], ['01/02/2026', 'dmy', '2026-02-01'], ['2026-01-02T10:00:00Z', 'mdy', '2026-01-02'], ['1/2/26 14:05', 'mdy', '2026-01-02'],
      ["1/ 2'26", 'mdy', '2026-01-02'], ['20260102', 'ymd', '2026-01-02'], ['12 Jan 2026', 'mdy', '2026-01-12'], ['Jan 12, 2026', 'dmy', '2026-01-12'],
      ['02/29/2024', 'mdy', '2024-02-29'], ['02/29/2026', 'mdy', null], ['13/13/2026', 'mdy', null], ['soon', 'mdy', null],
    ] as const) expect(parseDate(s, order), s).toBe(out)
  })
  test('date order', () => {
    expect(detectDateOrder(['01/02/2026', '13/02/2026'])).toEqual({ order: 'dmy', ambiguous: false })
    expect(detectDateOrder(['01/02/2026', '02/13/2026'])).toEqual({ order: 'mdy', ambiguous: false })
    expect(detectDateOrder(['01/02/2026'], 'dmy')).toEqual({ order: 'dmy', ambiguous: true })
    expect(detectDateOrder(['03/03/2026']).ambiguous).toBe(false)
    expect(detectDateOrder(['2026-01-02'])).toEqual({ order: 'ymd', ambiguous: false })
    expect(detectDateOrder(['13/01/2026', '01/13/2026']).ambiguous).toBe(true)
  })
  test('amounts', () => {
    for (const [s, decimal, out] of [
      ['1,234.56', '.', 123456], ['-$5.00', '.', -500], ['$-5.00', '.', -500], ['(5.00)', '.', -500], ['($5.00)', '.', -500], ['+5', '.', 500], ['5.00 DR', '.', -500], ['5.00 CR', '.', 500],
      ['USD 5.00', '.', 500], ['.50', '.', 50], ['1.234,56', ',', 123456], ['1.234', ',', 123400], ['12 €', ',', 1200], ['5.00-', '.', -500], ['Ref 123', '.', null], ['1.2.3', '.', null], ['', '.', null],
    ] as const) expect(parseAmount(s, decimal), s).toBe(out)
  })
})

test('the file decides the number format, whatever the ledger locale', () => {
  configureMoney('EUR', 'de-DE')
  try {
    expect(parseAmount('1,234', '.')).toBe(123400)
    expect(parseAmount('-12.345,60', ',')).toBe(-1234560)
    expect(parseAmount('12.50', '.')).toBe(1250)
    expect(parseAmount('1.234', '.')).toBe(123)
  } finally { configureMoney('USD', 'en-US') }
})

describe('CSV', () => {
  test('quotes, embedded newlines, BOM and line numbers', () => {
    const t = parseCsv('\uFEFFDate,Note\r\n1,"a ""b"", c\r\nnext"\r\n\r\n2,z')
    expect(t.rows).toEqual([['Date', 'Note'], ['1', 'a "b", c\r\nnext'], ['2', 'z']])
    expect(t.lines).toEqual([1, 2, 5])
  })
  test('preamble, semicolons, day-first dates and decimal commas', () => {
    const r = parseCsvImport('Account;1234\n\nDate;Description;Amount\n13/01/2026;Bäckerei;-1.234,50\n02/01/2026;Lohn;2.000,00\n')
    expect(r.dateOrderAmbiguous).toBe(false)
    expect(r.drafts.map((d) => [d.date, d.payee, d.amount, d.line])).toEqual([['2026-01-13', 'Bäckerei', -123450, 4], ['2026-01-02', 'Lohn', 200000, 5]])
  })
  test('separate debit and credit columns, in either sign convention', () => {
    const plain = parseCsvImport('Date,Description,Debit,Credit,Balance\n2026-01-02,Shop,12.00,,88.00\n2026-01-03,Pay,,50.00,138.00\n2026-01-04,Reversal,-3.00,,141\n2026-01-05,Zero,0.00,7.00,148\n')
    expect(plain.drafts.map((d) => d.amount)).toEqual([-1200, 5000, 300, 700])
    expect(parseCsvImport('Date,Description,Debit,Credit\n2026-01-02,Shop,-12.00,\n').drafts[0].amount).toBe(-1200)
  })
  test('unsigned amounts use the type column', () => {
    const r = parseCsvImport('Date,Description,Amount,Transaction Type\n2026-01-02,Shop,12.00,debit\n2026-01-03,Pay,50.00,credit\n')
    expect(r.drafts.map((d) => d.amount)).toEqual([-1200, 5000])
  })
  test('suggests reversing card exports and applies it on request', () => {
    const text = 'Date,Description,Amount\n2026-01-02,A,1.00\n2026-01-03,B,2.00\n2026-01-04,C,3.00\n2026-01-05,Payment,-6.00\n'
    const a = analyzeCsv(text)
    expect(a.suggestInvert).toBe(true)
    expect(csvToDrafts(a.table, { ...a.mapping, invert: true }).drafts.map((d) => d.amount)).toEqual([-100, -200, -300, 600])
  })
  test('works without a header', () => {
    const r = parseCsvImport('01/15/2026,-12.50,*,,Corner Store\n01/16/2026,-3.00,*,,Cafe\n')
    expect(r.drafts.map((d) => [d.date, d.amount, d.payee])).toEqual([['2026-01-15', -1250, 'Corner Store'], ['2026-01-16', -300, 'Cafe']])
  })
  test('bad rows are reported and the rest kept', () => {
    const r = parseCsvImport('Date,Payee,Amount\n2026-02-30,A,1.00\n2026-01-02,B,abc\n2026-01-02,C,-2.00\n2026-01-02,D,0\n,E,1\n')
    expect(r.drafts.map((d) => d.payee)).toEqual(['C'])
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 5, 6])
    expect(r.errors[1].message).toContain('"abc"')
  })
  test('flags ambiguous dates, unknown columns and empty files', () => {
    expect(parseCsvImport('Date,Payee,Amount\n01/02/2026,A,1.00\n')).toMatchObject({ dateOrderAmbiguous: true, dateOrder: 'mdy' })
    expect(parseCsvImport('foo,bar\nx,y\n')).toMatchObject({ drafts: [], errors: [] })
    expect(parseCsvImport('').warnings).toEqual(['The file is empty.'])
  })
})

const SGML = `OFXHEADER:100
DATA:OFXSGML

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
<BANKACCTFROM><BANKID>1<ACCTID>999<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260101
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260131233000[-5:EST]
<TRNAMT>-12.34
<FITID>A1
<NAME>Smith &amp; Sons
<MEMO>Card 1
</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260199<TRNAMT>5.00<FITID>A2<NAME>Bad date</STMTTRN>
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20260201<TRNAMT>-40.00<FITID>A3<CHECKNUM>101
<BANKACCTTO><ACCTID>555</BANKACCTTO></STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1000.50<DTASOF>20260201</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`

describe('OFX', () => {
  test('SGML without closing tags', () => {
    const r = parseOfx(SGML)
    expect(r.drafts).toEqual([
      { line: 7, date: '2026-01-31', amount: -1234, payee: 'Smith & Sons', memo: 'Card 1', fitId: 'A1', sourceAccount: '999' },
      { line: 16, date: '2026-02-01', amount: -4000, payee: 'Check 101', fitId: 'A3', checkNumber: '101', sourceAccount: '999' },
    ])
    expect(r.errors).toMatchObject([{ line: 15, message: '"20260199" is not a valid date' }])
    expect(r.balances).toEqual([{ account: '999', amount: 100050, date: '2026-02-01' }])
    expect(r.sourceAccounts).toEqual(['999'])
  })
  test('XML with CDATA and nested payee', () => {
    const r = parseImportFile('x.qfx', `<?xml version="1.0"?><?OFX OFXHEADER="200"?>
<OFX><CCSTMTRS><CCACCTFROM><ACCTID>42</ACCTID></CCACCTFROM><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260105</DTPOSTED><TRNAMT>-5.50</TRNAMT><FITID>1</FITID><PAYEE><NAME><![CDATA[A & B <Cafe>]]></NAME></PAYEE><MEMO/></STMTTRN>
</BANKTRANLIST></CCSTMTRS></OFX>`)
    expect(r).toMatchObject({ format: 'ofx', errors: [], drafts: [{ payee: 'A & B <Cafe>', amount: -550, sourceAccount: '42' }] })
  })
})

describe('QIF', () => {
  test('categories, transfers, splits and a missing final separator', () => {
    const r = parseQif("!Type:Bank\nD1/15'26\nT-1,020.00\nPShop\nLFood:Groceries/Home\nMweekly\n^\nD1/16'26\nT-50.00\nPMove\nL[Savings]\n^\nD1/17'26\nT-10.00\nPMarket\nSGroceries\n$-7.00\nSDining\nElunch\n$-3.00\n^\nDbad\nT1\n^\nD1/18'26\nT5.00\nPLast")
    expect(r.drafts).toMatchObject([
      { date: '2026-01-15', amount: -102000, category: 'Food:Groceries', memo: 'weekly' },
      { amount: -5000, transferAccount: 'Savings' },
      { amount: -1000, splits: [{ category: 'Groceries', amount: -700 }, { category: 'Dining', amount: -300, note: 'lunch' }] },
      { payee: 'Last', amount: 500 },
    ])
    expect(r.errors).toMatchObject([{ line: 22 }])
    const [, move, split] = convert(prepareImport(r.drafts, 'a', ledger()))
    expect(move).toMatchObject({ type: 'transfer', amount: 5000, accountId: 'a', toAccountId: 'b' })
    expect(split).toMatchObject({ type: 'expense', amount: 1000, splits: [{ categoryId: 'groceries', amount: 700 }, { categoryId: 'dining', amount: 300 }] })
  })
  test('skips other lists and drops splits that do not add up', () => {
    const r = parseQif('!Type:Cat\nNFood\nE\n^\n!Type:CCard\nD01/20/2026\nT-10.00\nPX\nSDining\n$-9.00\n^\n')
    expect(r.drafts).toHaveLength(1)
    expect(r.drafts[0].splits).toBeUndefined()
    expect(r.warnings[0]).toContain('split')
  })
})

describe('duplicates', () => {
  const text = 'Date,Payee,Amount\n2026-01-05,Cafe,-5.50\n2026-01-05,Cafe,-5.50\n2026-01-06,Shop,-9.00\n'
  const drafts = parseCsvImport(text).drafts
  const statuses = (rows: ReturnType<typeof prepareImport>) => rows.map((r) => r.status)

  test('importing twice is a no-op and identical purchases are kept', () => {
    const first = convert(prepareImport(drafts, 'a', ledger()))
    expect(first).toHaveLength(3)
    const again = prepareImport(drafts, 'a', ledger(first))
    expect(statuses(again)).toEqual(['imported', 'imported', 'imported'])
    expect(convert(again)).toEqual([])
    expect(statuses(prepareImport(drafts, 'b', ledger(first)))).toEqual(['new', 'new', 'new'])
  })
  test('an overlapping later file adds only what is new', () => {
    const first = convert(prepareImport(drafts, 'a', ledger()))
    const later = parseCsvImport(`${text}2026-01-08,Cafe,-5.50\n`).drafts
    expect(statuses(prepareImport(later, 'a', ledger(first)))).toEqual(['imported', 'imported', 'imported', 'new'])
  })
  test('a hand-typed entry matches one row only', () => {
    const rows = prepareImport(drafts, 'a', ledger([tx({ id: 'hand', date: '2026-01-03', payee: 'Coffee' })]))
    expect(statuses(rows)).toEqual(['possible', 'new', 'new'])
    expect(rows[0]).toMatchObject({ duplicateOf: 'hand', selected: false })
    expect(statuses(prepareImport(drafts, 'a', ledger([tx({ date: '2025-12-20' }), tx({ id: 'y', amount: -550 })])))).toEqual(['new', 'new', 'new'])
  })
  test('the receiving side of a transfer is recognised', () => {
    const payment = parseCsvImport('Date,Payee,Amount\n2026-01-06,Payment received,100.00\n').drafts
    const rows = prepareImport(payment, 'a', ledger([tx({ type: 'transfer', amount: 10000, accountId: 'b', toAccountId: 'a' })]))
    expect(statuses(rows)).toEqual(['possible'])
  })
  test('OFX rows with repeated bank ids are both kept', () => {
    const d = parseOfx(SGML).drafts
    const first = convert(prepareImport([d[0], d[0]], 'a', ledger()))
    expect(new Set(first.map((t) => t.importId)).size).toBe(2)
  })
})

test('categories come from rules, then the file, then history', () => {
  const data = ledger([tx({ payee: 'CAFE #12', categoryId: 'dining' }), tx({ payee: 'Employer', type: 'income', categoryId: 'salary' })])
  data.rules.push({ id: '1', match: 'mart', categoryId: 'dining' }, { id: '2', match: 'Super Mart', categoryId: 'groceries' })
  const draft = (payee: string, amount: number, name?: string) => ({ line: 1, date: '2026-03-01', payee, amount, ...(name ? { category: name } : {}) })
  const rows = prepareImport([
    draft('SUPER MART 0042', -100, 'Dining'), draft('Other', -100, 'dining'), draft('Cafe #99', -100), draft('Cafe #99', 100), draft('Employer', -100), draft('Employer', 100),
  ], 'a', data)
  expect(rows.map((r) => [r.categoryId, r.categorySource])).toEqual([
    ['groceries', 'rule'], ['dining', 'file'], ['dining', 'history'], ['dining', 'history'], [undefined, undefined], ['salary', 'history'],
  ])
  const out = convert(rows, data)
  expect(out[3]).toMatchObject({ type: 'expense', amount: -100 })
  expect(out[5]).toMatchObject({ type: 'income', amount: 100 })
})

test('exported CSV reads back, with formulas neutralised', () => {
  const data = ledger([tx({ payee: '=HYPERLINK("x")', categoryId: 'dining', notes: 'two\nlines' }), tx({ payee: 'Employer', type: 'income', amount: 123456 }), tx({ payee: 'Refund', amount: -5 })])
  const csv = transactionsToCsv(data)
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  const r = parseCsvImport(csv)
  expect(r.errors).toEqual([])
  expect(r.drafts).toMatchObject([
    { payee: '=HYPERLINK("x")', amount: -550, category: 'Dining', memo: 'two lines' }, { payee: 'Employer', amount: 123456 }, { payee: 'Refund', amount: 5 },
  ])
})

test('decodes UTF-16 and Windows-1252 files', () => {
  expect(decodeFile(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toBe('A')
  expect(decodeFile(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe('Café')
})
