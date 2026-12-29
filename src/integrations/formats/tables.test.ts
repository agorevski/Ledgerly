import { describe, expect, test } from 'vitest'
import * as XLSX from 'xlsx'
import type { SourceActivity } from '../core/types'
import { readAction, readContributionSource, readSplit } from './actions'
import { ImportError } from './errors'
import { checkTotal, detectDecimalMark, parseNumber, toCents } from '../core/numbers'
import { PRESETS } from './presets'
import { inspectFile, readImport } from './read'
import { isCusip, isIsin } from './securities'
import { createTemplate } from './templates'
import type { ReadOptions } from './types'

const bytes = (s: string) => new TextEncoder().encode(s)
const file = (text: string, name = 'export.csv') => ({ name, bytes: bytes(text) })
const read = (text: string, options?: ReadOptions, name?: string) => readImport(file(text, name), options)
const inspect = (text: string, options?: ReadOptions, name?: string) => inspectFile(file(text, name), options)
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a failure') }, (e: unknown) => e as ImportError)
const brief = (a: SourceActivity) => [a.date, a.kind, a.security?.symbol, a.quantity, a.price, a.cash]

const FIDELITY = `


Run Date,Action,Symbol,Description,Type,Price ($),Quantity,Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date
01/16/2026, YOU BOUGHT VANGUARD DIVIDEND APPRECIATION ETF (VIG) (Cash), VIG, VANGUARD DIVIDEND APPRECIATION ETF,Cash,190.125,10,,,,-1901.25,3098.75,01/20/2026
01/15/2026, YOU SOLD APPLE INC (AAPL) (Cash), AAPL, APPLE INC,Cash,250.5,-4,4.95,0.02,,997.03,5000.00,01/17/2026
01/14/2026, DIVIDEND RECEIVED FIDELITY GOVERNMENT MONEY MARKET (SPAXX) (Cash), SPAXX, FIDELITY GOVERNMENT MONEY MARKET,Cash,,0.000,,,,4.12,4002.97,
01/14/2026, REINVESTMENT FIDELITY GOVERNMENT MONEY MARKET (SPAXX) (Cash), SPAXX, FIDELITY GOVERNMENT MONEY MARKET,Cash,1,4.12,,,,-4.12,3998.85,
01/13/2026, Electronic Funds Transfer Received (Cash), , No Description,Cash,,0.000,,,,500.00,3998.85,
01/12/2026, DIRECT DEPOSIT ACME PAYROLL (Cash), , No Description,Cash,,0.000,,,,2000.00,3498.85,
01/09/2026, YOU BOUGHT US TREASURY NOTE 4.25% (91282CJV4) (Cash), 91282CJV4, US TREASURY NOTE 4.25%,Cash,99.5,1000,,,1.30,-996.30,1498.85,01/12/2026
01/08/2026, SOMETHING NEW XYZ CORP (XYZ) (Cash), XYZ, XYZ CORP,Cash,,3,,,,,,


"The data and information in this spreadsheet is provided to you solely for your use and is not intended to be a recommendation."
"Brokerage services are provided by an example company, member of an example organisation, with a long notice."

Date downloaded 01/17/2026 9:15 am
`

const SCHWAB = `"Transactions  for account Individual ...123 as of 01/20/2026 10:11:12 ET"
"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"
"01/16/2026","Reinvest Shares","SCHD","SCHWAB US DIVIDEND EQUITY ETF","1.2345","$25.00","","-$30.86"
"01/16/2026","Reinvest Dividend","SCHD","SCHWAB US DIVIDEND EQUITY ETF","","","","$30.86"
"01/15/2026 as of 01/14/2026","Buy","MSFT","MICROSOFT CORP","2","$400.10","$0.05","-$800.25"
"01/13/2026","Sell","AAPL","APPLE INC","3","$250.00","","$750.00"
"01/12/2026","MoneyLink Transfer","","Tfr EXAMPLE BANK","","","","-$1,000.00"
"01/11/2026","Stock Split","NVDA","NVIDIA CORP 10 FOR 1","90","","",""
"Transactions Total","","","","","","","-$1,050.25"
`

describe('numbers', () => {
  test('US, European, accounting and currency styles are read exactly', () => {
    for (const [s, mark, out] of [
      ['1,234.56', '.', '1234.56'], ['1.234,56', ',', '1234.56'], ["1'234.50", '.', '1234.5'], ['1 234,5', ',', '1234.5'], ['12,34,567.00', '.', '1234567'], ['($5.00)', '.', '-5'], ['$(5.00)', '.', '-5'],
      ['-$5.00', '.', '-5'], ['$-5.00', '.', '-5'], ['−5', '.', '-5'], ['5.00-', '.', '-5'], ['5.00 DR', '.', '-5'], ['EUR 5', '.', '5'], ['5 €', ',', '5'], ['0.1234567890123456789', '.', '0.1234567890123456789'],
      ['.5', '.', '0.5'], ['1.5E+03', '.', '1500'], ['-0.00', '.', '0'],
      ['12,34', '.', null], ['1.2.3', '.', null], ['REF 123', '.', null], ['12abc', '.', null], ['--5', '.', null], ['1,2345', '.', null], ['', '.', null],
    ] as const) expect(parseNumber(s, mark), s).toBe(out)
    expect(toCents('1.005')).toEqual({ cents: 101, exact: false })
    expect(toCents('-90071992547409.93')).toBeNull()
  })
  test('the decimal mark is decided from evidence', () => {
    expect(detectDecimalMark(['1.234,50', '7'])).toEqual({ decimal: ',', ambiguous: false })
    expect(detectDecimalMark(['1.234', '2.500'])).toEqual({ decimal: '.', ambiguous: true })
    expect(detectDecimalMark(['1,234'], true).ambiguous).toBe(false)
    expect(detectDecimalMark(['1,234'], false).ambiguous).toBe(true)
  })
  test('totals allow only for the rounding of the printed figures', () => {
    expect(checkTotal('3', '10.00', -3000)).toBe('match')
    expect(checkTotal('3', '10.00', -3495, [495])).toBe('match')
    expect(checkTotal('10000', '99.5', -995000)).toBe('per-hundred')
    expect(checkTotal('2', '1.50', -30000)).toBe('contract')
    expect(checkTotal('3', '10.00', -3100)).toBe('mismatch')
  })
  test('security numbers need a valid check digit', () => {
    expect([isCusip('037833100'), isCusip('037833101'), isCusip('ABCDEFGHI')]).toEqual([true, false, false])
    expect([isIsin('US0378331005'), isIsin('US0378331006')]).toEqual([true, false])
  })
})

describe('actions', () => {
  test('wording of several brokerages', () => {
    for (const [text, kind, context] of [
      ['Buy', 'buy'], ['YOU SOLD MERGER FUND', 'sell', { security: 'MERGER FUND' }], ['Qualified Dividend', 'dividend'], ['Long Term Cap Gain', 'dividend'], ['Credit Interest', 'interest'],
      ['Reinvest Dividend', 'dividend', { cash: 5 }], ['Reinvest Shares', 'reinvest', { cash: -5, quantity: true }], ['Journal', 'transfer-out', { cash: -5 }], ['Wire Funds Received', 'transfer-in'],
      ['ADR Mgmt Fee', 'fee'], ['Return of Capital', 'return-of-capital'], ['Spin-off', 'spin-off'], ['Merger', 'merger'], ['Reverse Split', 'split'], ['Employer Match', 'contribution'],
      ['Withdrawal', 'distribution', { retirement: true }], ['Withdrawal', 'transfer-out'], ['Foreign Tax Paid', 'other'], ['DEBIT CARD PURCHASE CAFE', 'cash'], ['Exchange In', 'buy'],
    ] as [string, string, object?][]) expect(readAction(text, context)?.kind, text).toBe(kind)
    expect(readAction('Frobnicate')).toBeUndefined()
    for (const text of ['Cancel Buy', 'Sell Short', 'Expired', 'Cash In Lieu']) expect(readAction(text)?.review, text).toBeTruthy()
  })
  test('split ratios keep their direction', () => {
    expect(readSplit('4 FOR 1 SPLIT')).toEqual({ from: '1', to: '4' })
    expect(readSplit('1-for-10 reverse split')).toEqual({ from: '10', to: '1' })
    expect(readSplit('1:4')).toBeUndefined()
  })
  test('shares of a merger came in only when the file marks shares that go out', async () => {
    const ways = async (...rows: string[]) => (await read(`Date,Action,Symbol,Description,Quantity,Price,Amount\n${rows.join('\n')}\n`)).activities.map((a) => [a.kind, a.quantity, a.direction])
    expect(await ways('01/05/2026,Merger,OLD,Old Co,-10,,', '01/05/2026,Merger,NEW,New Co,5,,')).toEqual([['merger', '10', 'out'], ['merger', '5', 'in']])
    expect(await ways('01/05/2026,Merger,NEW,New Co,5,,', '01/06/2026,Sell,ABC,Abc,3,10.00,30.00')).toEqual([['merger', '5', undefined], ['sell', '3', undefined]])
  })
  test('a running balance keeps the sign that follows from the amounts', async () => {
    const last = async (text: string, sign: 'signed' | 'inverted') => {
      const i = await inspect(text)
      return (await read(text, { mapping: { ...i.mapping!, sign, unsure: [] } })).balances.map((b) => b.balance)
    }
    const falling = 'Date,Description,Amount,Balance\n01/05/2026,Shop,10.00,90.00\n01/06/2026,Cafe,5.00,85.00\n01/07/2026,Bar,5.00,80.00\n'
    expect(await last(falling, 'inverted')).toEqual([8000])
    const owed = 'Date,Description,Amount,Balance\n01/05/2026,Shop,-10.00,110.00\n01/06/2026,Cafe,-5.00,115.00\n01/07/2026,Payment,50.00,65.00\n'
    expect(await last(owed, 'signed')).toEqual([-6500])
    expect(await last(owed.replace('-10', '10').replace('-5', '5').replace('50.00,65', '-50.00,65'), 'inverted')).toEqual([-6500])
  })
  test('contribution sources', () => {
    for (const [s, out] of [['Employee Pre-Tax', 'employee-traditional'], ['ROTH DEFERRAL', 'employee-roth'], ['Safe Harbor Match', 'employer-match'], ['Profit Sharing', 'employer-other'], ['Employee After-Tax', 'after-tax'], ['Other', undefined]] as const)
      expect(readContributionSource(s), s).toBe(out)
  })
})

describe('bank CSV', () => {
  test('preamble, semicolons, day-first dates, decimal commas and footers', async () => {
    const b = await read('Konto;DE00 1234\n\nDatum;Beschreibung;Betrag;Saldo;Währung\n13/01/2026;Bäckerei;-1.234,50;765,50;EUR\n14/01/2026;Lohn;2.000,00;2.765,50;EUR\nTotal;;765,50\n', {
      mapping: { version: 1, category: 'transactions', headerRow: 1, columns: { date: 0, description: 1, amount: 2, balance: 3, currency: 4 }, dateOrder: 'dmy', decimal: ',', sign: 'signed' },
    })
    expect(b.transactions.map((t) => [t.date, t.description, t.amount, t.currency, t.location?.row, t.confidence])).toEqual([['2026-01-13', 'Bäckerei', -123450, 'EUR', 4, undefined], ['2026-01-14', 'Lohn', 200000, 'EUR', 5, undefined]])
    expect(b.transactions[0].original).toEqual({ Datum: '13/01/2026', Beschreibung: 'Bäckerei', Betrag: '-1.234,50', Saldo: '765,50', 'Währung': 'EUR' })
    expect(b.balances).toMatchObject([{ date: '2026-01-14', balance: 276550, role: 'closing' }])
    expect(b.warnings.join()).toContain('"Total 765,50"')
  })
  test('encodings are detected, reported and can be overridden', async () => {
    const latin = Uint8Array.from([...'Date,Description,Amount\n2026-01-13,Caf'].map((c) => c.charCodeAt(0)).concat(0xe9, ...[...',-3.00\n'].map((c) => c.charCodeAt(0))))
    const i = await inspectFile({ name: 'a.csv', bytes: latin })
    expect([i.table?.encoding, i.table?.sample[0][1]]).toEqual(['windows-1252', 'Café'])
    expect((await inspectFile({ name: 'a.csv', bytes: latin }, { encoding: 'windows-1251' })).table?.sample[0][1]).toBe('Cafй')
    const utf16 = new Uint8Array(new Uint16Array([...'Date\tDescription\tAmount\n2026-01-13\tCafé\t-3.00\n'].map((c) => c.charCodeAt(0))).buffer)
    expect((await readImport({ name: 'a.txt', bytes: utf16 })).transactions[0]).toMatchObject({ description: 'Café', amount: -300 })
    expect((await failure(inspectFile({ name: 'a.csv', bytes: latin }, { encoding: 'klingon' }))).code).toBe('unsupported')
  })
  test('ambiguous dates lower the confidence of only the rows that could be misread', async () => {
    const text = 'Date,Description,Amount\n01/02/2026,A,-1.00\n03/03/2026,B,-2.00\n'
    const i = await inspect(text)
    expect(i.mapping?.unsure).toEqual(['date-order'])
    expect(i.ready).toBe(true)
    expect((await read(text)).transactions.map((t) => t.confidence)).toEqual([0.5, undefined])
    const confirmed = await read(text, { mapping: { ...i.mapping!, dateOrder: 'dmy', unsure: [] } })
    expect(confirmed.transactions[0]).toMatchObject({ date: '2026-02-01' })
    expect(confirmed.transactions[0].confidence).toBeUndefined()
  })
  test('a mapping that contradicts the dates is reported', async () => {
    const text = 'Date,Description,Amount\n01/02/2026,A,-1.00\n25/03/2026,B,-2.00\n'
    const i = await inspect(text)
    const b = await read(text, { mapping: { ...i.mapping!, dateOrder: 'mdy' } })
    expect(b.transactions.map((t) => t.confidence)).toEqual([0.5])
    expect(b.errors).toMatchObject([{ message: '"25/03/2026" is not a valid date', location: { row: 3 } }])
  })
  test('unclear signs are asked about and can be reversed', async () => {
    const text = 'Date,Description,Amount\n2026-01-13,A,1.00\n2026-01-14,B,2.00\n2026-01-15,C,3.00\n2026-01-16,D,4.00\n2026-01-17,Refund,-1.00\n'
    const i = await inspect(text)
    expect(i.issues.map((x) => x.code)).toContain('sign')
    expect((await read(text)).transactions[0].confidence).toBe(0.5)
    expect((await read(text, { mapping: { ...i.mapping!, sign: 'inverted', unsure: [] } })).transactions.map((t) => t.amount)).toEqual([-100, -200, -300, -400, 100])
  })
  describe('which way the amounts run', () => {
    const csv = (rows: string[], head = 'Date,Description,Amount') => `${head}\n${rows.map((r, i) => `2026-01-${String(i + 10)},${r}`).join('\n')}\n`
    const asks = async (text: string, name?: string, options?: ReadOptions) => { const i = await inspect(text, options, name); return [i.mapping!.sign, !!i.mapping!.unsure?.includes('sign')] }
    const BUYS = ['WHOLE FOODS,54.20', 'SHELL OIL,38.70', 'NETFLIX,15.49', 'CITY CINEMA,24.00']

    test('a card that lists purchases as positive is recognised by its payment and refund', async () => {
      const text = csv([...BUYS, 'ONLINE PAYMENT THANK YOU,-200.00', 'REFUND SHOE STORE,-45.00'])
      expect(await asks(text)).toEqual(['inverted', false])
      const b = await read(text)
      expect(b.transactions.map((t) => t.amount)).toEqual([-5420, -3870, -1549, -2400, 20000, 4500])
      expect(b.transactions[0].confidence).toBeUndefined()
      expect(b.warnings.join()).toContain('purchases are read as money out')
    })
    test('it is asked when purchases are positive and little else is said', async () => {
      expect((await asks(csv(BUYS)))[1]).toBe(true)
      expect((await asks(csv(BUYS), 'credit_card_january.csv'))[1]).toBe(true)
      expect((await asks(csv([...BUYS, 'JOHN SMITH,-200.00'])))[1]).toBe(true)
      expect((await asks(csv(['WHOLE FOODS,54.20'])))[1]).toBe(true)
    })
    test('bank accounts are not asked about', async () => {
      for (const rows of [
        ['ACME PAYROLL,2000.00', 'RENT,-1500.00', 'CAFE,-4.50', 'WHOLE FOODS,-60.00'], ['CAFE,-4.50'], ['Pay,20.00', 'CAFE,-4.50'], ['INTEREST PAID,0.25'],
        ['DEPOSIT,100.00', 'INTEREST PAID,0.25', 'TRANSFER FROM CHECKING,500.00'], ['DEPOSIT,100.00', 'MOBILE DEPOSIT,40.00', 'J DOE,25.00', 'CHECK 101,-60.00'],
        ['CHASE CREDIT CRD AUTOPAY,-300.00', 'ACME PAYROLL,2000.00', 'GUSTO PAYROLL,-900.00', 'GUSTO PAYROLL,-900.00', 'CAFE,-3.00', 'SHOP,-9.00'],
      ]) expect(await asks(csv(rows)), rows.join()).toEqual(['signed', false])
    })
    test('running balances count, and a positive one on a card is what is owed', async () => {
      const head = 'Date,Description,Amount,Balance'
      expect(await asks(csv(['A,50.00,950.00', 'B,20.00,930.00', 'C,-30.00,960.00'], head), 'my-checking.csv')).toEqual(['inverted', false])
      expect(await asks(csv(['A,50.00,1050.00', 'B,20.00,1070.00', 'C,30.00,1100.00'], head), 'my-savings.csv')).toEqual(['signed', false])
      expect(await asks(csv(['A,50.00,150.00', 'B,20.00,170.00', 'C,30.00,200.00'], head), 'Visa_Jan.csv')).toEqual(['inverted', false])
    })
    test('a saved layout is not trusted against the file', async () => {
      const text = csv(['CAFE,-4.50', 'SHOP,-9.00', 'ACME PAYROLL,2000.00'])
      const i = await inspect(text)
      const template = createTemplate({ id: 't', name: 'Checking', now: 1, headers: i.table!.headers, signature: i.signature!, mapping: i.mapping! })
      const options = { templates: [template] }
      expect(await asks(text, undefined, options)).toEqual(['signed', false])
      expect(await asks(csv([...BUYS, 'PAYMENT THANK YOU,-200.00', 'REFUND,-45.00']), undefined, options)).toEqual(['signed', true])
      const card = { templates: [{ ...template, mapping: { ...(template.mapping as object), mapping: { ...i.mapping!, sign: 'inverted' } } }] }
      expect((await asks(text, undefined, card))[1]).toBe(true)
      expect(await asks(csv(BUYS), undefined, card)).toEqual(['inverted', false])
    })
    test('an answer is kept, and a column chosen by hand is judged as well', async () => {
      const m = (await inspect(csv(BUYS))).mapping!
      expect(await asks(csv(BUYS), undefined, { mapping: { ...m, sign: 'signed', unsure: [] } })).toEqual(['signed', false])
      const odd = csv([...BUYS, 'PAYMENT THANK YOU,-200.00', 'REFUND,-45.00'], 'Quand,Quoi,Combien')
      const unread = (await inspect(odd)).mapping!
      expect(await asks(odd, undefined, { mapping: { ...unread, unsure: ['sign'] } })).toEqual(['inverted', false])
    })
  })
  test('debit and credit columns, type words and both-filled rows', async () => {
    const pair = await read('Date,Description,Debit,Credit\n2026-01-13,Shop,12.00,\n2026-01-14,Pay,,50.00\n2026-01-15,Undo,-3.00,\n2026-01-16,Odd,1.00,4.00\n2026-01-17,None,,\n')
    expect(pair.transactions.map((t) => [t.amount, t.confidence])).toEqual([[-1200, undefined], [5000, undefined], [300, undefined], [300, 0.5]])
    expect(pair.errors).toMatchObject([{ message: 'The amount is missing', location: { row: 6 } }])
    const words = await read('Date,Description,Amount,Transaction Type\n2026-01-13,Shop,12.00,Debit\n2026-01-14,Pay,50.00,Credit\n2026-01-15,Odd,7.00,Adjustment\n')
    expect(words.transactions.map((t) => [t.amount, t.confidence])).toEqual([[-1200, undefined], [5000, undefined], [700, 0.4]])
  })
  test('files without a header ask first and come with a suggestion', async () => {
    const text = '"01/15/2026","-12.50","*","","CORNER STORE"\n"01/16/2026","-3.00","*","","CAFE"\n"01/17/2026","20.00","*","","REFUND"\n'
    const e = await failure(read(text))
    expect(e.code).toBe('needs-mapping')
    expect(e.inspection?.mapping).toMatchObject({ headerRow: -1, columns: { date: 0, amount: 1, description: 4 } })
    expect((await read(text, { mapping: { ...e.inspection!.mapping!, unsure: [] } })).transactions.map((t) => [t.date, t.amount, t.description])).toEqual([['2026-01-15', -1250, 'CORNER STORE'], ['2026-01-16', -300, 'CAFE'], ['2026-01-17', 2000, 'REFUND']])
  })
  test('unknown column titles need the user', async () => {
    const e = await failure(read('Quand,Quoi,Combien\n2026-01-15,Pain,-1.00\n'))
    expect([e.code, e.inspection?.mapping?.headerRow]).toEqual(['needs-mapping', 0])
  })
  test('malformed rows are reported and the rest kept', async () => {
    const b = await read('Date,Description,Amount\n2026-02-30,A,-1.00\n2026-01-02,B,abc\n2026-01-02,C,"-1,23"\n2026-01-02,D,-2.00\n2026-01-03\n2026-01-04,E,0.00\n2026-01-05,"F,-1.00\n')
    expect(b.transactions.map((t) => t.description)).toEqual(['D'])
    expect(b.errors.map((e) => e.location?.row)).toEqual([2, 3, 4, 6, 7, 8, 8])
  })
  test('a payee or fund called "Total" is not mistaken for a sum', async () => {
    const bank = await read('Date,Description,Amount\n2026-13-45,TOTAL WINE,-1.00\n,Total,-1.00\n')
    expect([bank.errors.length, bank.warnings.filter((w) => w.startsWith('Left out')).length]).toEqual([1, 1])
    const funds = await read('Symbol,Name,Quantity,Market Value\nVTSAX,Total Stock Market,,\n', { asOf: '2026-01-31' })
    expect(funds.errors).toMatchObject([{ message: 'The quantity and the value are missing' }])
  })
  test('text that looks like a formula or markup stays text', async () => {
    const b = await read('Date,Description,Amount,__proto__\n2026-01-13,"=HYPERLINK(""http://x"",""y"")",-1.00,x\n2026-01-14,<img src=x onerror=alert(1)>,-2.00,y\n')
    expect(b.transactions.map((t) => t.description)).toEqual(['=HYPERLINK("http://x","y")', '<img src=x onerror=alert(1)>'])
    expect(Object.getPrototypeOf(b.transactions[0].original)).toBe(Object.prototype)
  })
  test('several accounts and currencies in one file', async () => {
    const b = await read('Date,Account Number,Description,Amount,Currency\n2026-01-13,000111,A,-1.00,USD\n2026-01-13,000222,B,-2.00,EUR\n')
    expect(b.accounts.map((a) => [a.externalId, a.mask, a.currency])).toEqual([['file:000111', '0111', 'USD'], ['file:000222', '0222', 'EUR']])
    expect(b.warnings.join()).toContain('USD, EUR')
  })
  test('balance history', async () => {
    const b = await read('Date,Balance\n2026-01-31,"$1,000.00"\n2026-02-28,"$1,100.50"\n')
    expect(b.balances.map((x) => [x.date, x.balance, x.role])).toEqual([['2026-01-31', 100000, 'closing'], ['2026-02-28', 110050, 'closing']])
  })
})

describe('presets', () => {
  test('none claims to be verified, and only four have evidence', () => {
    expect(PRESETS.every((p) => p.verified === false)).toBe(true)
    expect(PRESETS.filter((p) => p.evidence === 'community').map((p) => p.id)).toEqual(['fidelity', 'schwab', 'chase', 'capital-one'])
    expect(PRESETS.filter((p) => p.evidence === 'none').every((p) => !p.layouts.length)).toBe(true)
  })
  test('Fidelity activity with cash and investment rows mixed', async () => {
    const i = await inspect(FIDELITY)
    expect([i.preset?.id, i.institution?.value.name, i.category?.value, i.ready, i.table?.unknownActions.length]).toEqual(['fidelity', 'Fidelity', 'activity', true, 1])
    const b = await read(FIDELITY)
    expect(b.errors).toEqual([])
    expect(b.activities.map(brief)).toEqual([
      ['2026-01-16', 'buy', 'VIG', '10', '190.125', -190125], ['2026-01-15', 'sell', 'AAPL', '4', '250.5', 99703], ['2026-01-14', 'dividend', 'SPAXX', undefined, undefined, 412],
      ['2026-01-14', 'reinvest', 'SPAXX', '4.12', '1', -412], ['2026-01-13', 'transfer-in', undefined, undefined, undefined, 50000],
      ['2026-01-09', 'buy', undefined, '1000', '0.995', -99630], ['2026-01-08', 'other', 'XYZ', '3', undefined, undefined],
    ])
    expect(b.activities.map((a) => a.confidence)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, 0.5])
    expect(b.activities[1]).toMatchObject({ fee: 497, settlementDate: '2026-01-17' })
    expect(b.activities[5].security).toMatchObject({ cusip: '91282CJV4' })
    expect(b.transactions).toMatchObject([{ date: '2026-01-12', amount: 200000, description: 'DIRECT DEPOSIT ACME PAYROLL (Cash)' }])
    expect(b.warnings.join()).toContain('Left out 3 lines')
  })
  test('cash that an investment file states after each row', async () => {
    const HEAD = 'Run Date,Action,Symbol,Description,Type,Price ($),Quantity,Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date\n'
    const L = {
      in: '12/02/2026,ELECTRONIC FUNDS TRANSFER RECEIVED (Cash),,No Description,Cash,,0.000,,,,5000.00,5000.00,', buy: '12/03/2026,YOU BOUGHT EXAMPLE INDEX ETF (EXMP) (Cash),EXMP,EXAMPLE INDEX ETF,Cash,100.25,20,,,,-2005.00,2995.00,12/04/2026',
      div: '12/18/2026,DIVIDEND RECEIVED EXAMPLE INDEX ETF (EXMP) (Cash),EXMP,EXAMPLE INDEX ETF,Cash,,0.000,,,,12.34,3007.34,', sell: '12/18/2026,YOU SOLD EXAMPLE INDEX ETF (EXMP) (Cash),EXMP,EXAMPLE INDEX ETF,Cash,110.00,-5,,0.02,,549.98,3557.32,12/22/2026',
    }
    const cash = async (...rows: string[]) => { const b = await read(HEAD + rows.join('\n')); return [b.holdings.map((h) => [h.date, h.security.kind, h.value]), /cash balances/.test(b.warnings.join())] }
    const known = [[['2026-12-18', 'cash', 355732]], false]
    expect(await cash(L.in, L.buy, L.div, L.sell)).toEqual(known)
    expect(await cash(L.sell, L.div, L.buy, L.in)).toEqual(known)
    // Newest day first, but each day from its first row to its last.
    expect(await cash(L.div, L.sell, L.buy, L.in)).toEqual(known)
    // A row without a balance still counts towards the next one.
    expect(await cash(L.in, L.buy, L.div.replace('3007.34', ''), L.sell)).toEqual(known)
    // The last day has rows after its last balance, so only the day before is known.
    expect(await cash(L.in, L.buy, L.div, L.sell.replace('3557.32', ''))).toEqual([[['2026-12-03', 'cash', 299500]], false])
    expect(await cash(L.in, L.buy, L.div.replace('3007.34', '3007.35'), L.sell)).toEqual([[], true])
    expect(await cash(L.in, L.div, L.sell)).toEqual([[], true])
    // Two rows of one day that fit in either order say nothing about which balance came last.
    const day = (amount: string, balance: string) => `12/02/2026,ELECTRONIC FUNDS TRANSFER (Cash),,No Description,Cash,,0.000,,,,${amount},${balance},`
    expect(await cash(day('5.00', '5.00'), day('-5.00', '0.00'))).toEqual([[], true])
    expect(await cash(L.in)).toEqual([[], false])
  })
  test('Schwab with a line above and a total below', async () => {
    const b = await read(SCHWAB)
    expect(b.errors).toEqual([])
    expect(b.accounts).toMatchObject([{ externalId: 'schwab:123', mask: '123', kind: 'investment', institution: { name: 'Charles Schwab' } }])
    expect(b.activities.map(brief)).toEqual([
      ['2026-01-16', 'reinvest', 'SCHD', '1.2345', '25', -3086], ['2026-01-16', 'dividend', 'SCHD', undefined, undefined, 3086], ['2026-01-15', 'buy', 'MSFT', '2', '400.1', -80025],
      ['2026-01-13', 'sell', 'AAPL', '3', '250', 75000], ['2026-01-12', 'transfer-out', undefined, undefined, undefined, -100000], ['2026-01-11', 'split', 'NVDA', '90', undefined, undefined],
    ])
    expect(b.activities[5].ratio).toBe('10')
    expect(b.activities.every((a) => a.confidence === undefined)).toBe(true)
  })
  test('Chase and Capital One cards', async () => {
    const chase = await read('Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n01/13/2026,01/14/2026,CAFE,Food & Drink,Sale,-4.50,\n01/15/2026,01/15/2026,Payment Thank You,,Payment,100.00,\n', {}, 'Chase1234_Activity.CSV')
    expect(chase.accounts).toMatchObject([{ externalId: 'chase:1234', kind: 'credit', mask: '1234' }])
    expect(chase.transactions).toMatchObject([{ date: '2026-01-14', authorizedDate: '2026-01-13', amount: -450, category: 'Food & Drink' }, { date: '2026-01-15', amount: 10000 }])
    const capital = await read('Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n2026-01-13,2026-01-14,9876,CAFE,Dining,4.50,\n2026-01-15,2026-01-16,9876,PAYMENT,Payment/Credit,,100.00\n')
    expect(capital.accounts).toMatchObject([{ externalId: 'capital-one:9876', kind: 'credit' }])
    expect(capital.transactions.map((t) => t.amount)).toEqual([-450, 10000])
  })
})

describe('investments and retirement', () => {
  test('holdings with cash, unknown cost, totals and a printed date', async () => {
    const text = 'Positions as of 01/31/2026\nAccount Number,Symbol,Description,Quantity,Last Price,Current Value,Cost Basis Total\nZ1234,AAPL,APPLE INC,10.5,$250.00,"$2,625.00","$1,000.00"\nZ1234,SPAXX**,MONEY MARKET,,,$50.25,\nZ1234,VTI,TOTAL MARKET,1,$300.00,$300.00,--\nZ1234,BAD,BAD ROW,n1,$1.00,$1.00,\nAccount Total,,,,,"$2,975.25",\n'
    const b = await read(text)
    expect(b.holdings.map((h) => [h.date, h.security.symbol, h.quantity, h.price, h.value, h.costBasis])).toEqual([
      ['2026-01-31', 'AAPL', '10.5', '250', 262500, 100000], ['2026-01-31', 'SPAXX', undefined, undefined, 5025, undefined], ['2026-01-31', 'VTI', '1', '300', 30000, undefined],
    ])
    expect(b.errors).toMatchObject([{ message: '"n1" is not a valid quantity' }])
  })
  test('positions with only a value keep the quantity unknown', async () => {
    const b = await read('Fund,Market Value\nTARGET 2055,"$1,000.00"\nPending Activity,$5.00\n', { asOf: '2026-01-31' })
    expect(b.holdings.map((h) => ['quantity' in h, h.value, h.confidence])).toEqual([[false, 100000, undefined], [false, 500, 0.5]])
    expect(b.holdings[0].warnings).toEqual(['The file gives a value but no quantity.'])
  })
  test('holdings without a date ask for one instead of using today', async () => {
    const text = 'Symbol,Quantity,Market Value\nAAPL,1,250.00\n'
    const e = await failure(read(text))
    expect(e.inspection?.issues.map((i) => i.code)).toContain('as-of')
    expect((await read(text, { asOf: '2026-01-31' })).holdings).toMatchObject([{ date: '2026-01-31', quantity: '1' }])
  })
  test('a total that does not add up goes to review', async () => {
    const b = await read('Trade Date,Action,Symbol,Quantity,Price,Amount\n2026-01-13,Buy,AAPL,10,100.00,-1100.00\n2026-01-13,Buy,AAPL,10,100.00,1000.00\n2026-01-14,Sell,AAPL,,,50.00\n')
    expect(b.activities.map((a) => a.confidence)).toEqual([0.7, 0.5, 0.5])
  })
  test('unsigned amounts take their direction from the action', async () => {
    const i = await inspect('Trade Date,Action,Symbol,Quantity,Price,Amount\n2026-01-13,Buy,AAPL,1,100.00,100.00\n2026-01-14,Sell,AAPL,1,100.00,100.00\n')
    expect(i.mapping?.sign).toBe('by-action')
    const b = await read('Trade Date,Action,Symbol,Quantity,Price,Amount\n2026-01-13,Buy,AAPL,1,100.00,100.00\n2026-01-14,Sell,AAPL,1,100.00,100.00\n')
    expect(b.activities.map((a) => [a.cash, a.confidence])).toEqual([[-10000, undefined], [10000, undefined]])
  })
  test('a user can name an unknown action', async () => {
    const text = 'Trade Date,Action,Symbol,Quantity,Price,Amount\n2026-01-13,Kauf,AAPL,1,100.00,-100.00\n'
    const i = await inspect(text)
    expect(i.table?.unknownActions).toEqual(['Kauf'])
    expect((await read(text, { mapping: { ...i.mapping!, actions: { kauf: 'buy' } } })).activities[0]).toMatchObject({ kind: 'buy', cash: -10000 })
  })
  test('401(k) contributions by source, with fund units', async () => {
    const b = await read('Date,Transaction Type,Fund,Source,Units,Price,Amount\n01/15/2026,Contribution,TARGET 2055,Employee Pre-Tax,10,25.00,250.00\n01/15/2026,Contribution,TARGET 2055,Employer Match,5,25.00,125.00\n01/15/2026,Recordkeeping Fee,TARGET 2055,Employee Pre-Tax,,,-2.50\n')
    expect(b.activities.map((a) => [a.kind, a.contribution, a.quantity, a.cash, a.costBasis])).toEqual([
      ['contribution', 'employee-traditional', '10', 0, 25000], ['contribution', 'employer-match', '5', 0, 12500], ['fee', 'employee-traditional', undefined, -250, undefined],
    ])
  })
  test('one column per contribution source, and vesting', async () => {
    const wide = await read('Pay Date,Employee Pre-Tax,Roth,Employer Match\n01/15/2026,"$500.00",$100.00,$250.00\n01/31/2026,$500.00,$0.00,x\n')
    expect(wide.activities.map((a) => [a.date, a.contribution, a.cash])).toEqual([['2026-01-15', 'employee-traditional', 50000], ['2026-01-15', 'employee-roth', 10000], ['2026-01-15', 'employer-match', 25000], ['2026-01-31', 'employee-traditional', 50000]])
    expect(wide.errors).toHaveLength(1)
    const vested = await read('As of Date,Account Name,Vested Balance,Vested %\n01/31/2026,Acme 401(k),"$8,000.00",80%\n')
    expect(vested.retirement).toMatchObject([{ asOf: '2026-01-31', vestedBalance: 800000, vestedRatio: '0.8' }])
  })
  test('plan tables: balances per source, match formula and vesting schedule', async () => {
    const sources = await read('Source Name,Balance,Vested Balance\nEmployee Pre-Tax,"$2,000.00","$2,000.00"\nEmployer Match,$500.00,$100.00\nEmployer Match,$125.00,$25.00\nForfeiture,$1.00,$0.00\n', { asOf: '2026-01-31' })
    expect(sources.retirement).toMatchObject([{ vestedBalance: 212500, sources: [{ source: 'employee-traditional', balance: 200000 }, { source: 'employer-match', balance: 62500 }], confidence: 0.8 }])
    const schedule = await read('Years of Service,Vested %,Match Formula\n3,100%,50% up to 6%\n2,40%,50% up to 6%\n', { asOf: '2026-01-31' })
    expect(schedule.retirement).toMatchObject([{ vestingSchedule: [{ years: 2, ratio: '0.4' }, { years: 3, ratio: '1' }], matchFormula: '50% up to 6%' }])
    expect(schedule.retirement[0].vestedRatio).toBeUndefined()
    const wide = await read('Pay Date,Employee Pre-Tax,Employer Match,Vested Balance\n2026-01-15,500.00,250.00,900.00\n')
    expect([wide.activities.length, wide.retirement[0].vestedBalance, wide.retirement[0].sources]).toEqual([2, 90000, undefined])
  })
  test('currency, contract size and capital gains are taken only where stated', async () => {
    const b = await read('Trade Date,Action,Symbol,Description,Quantity,Price,Multiplier,Amount,Currency\n2026-01-13,Buy to Open,AAPL260116C250,CALL,2,1.50,100,-300.00,USD\n2026-01-14,Buy to Open,AAPL260116C250,CALL,2,1.50,,-300.00,USD\n2026-01-15,Long Term Cap Gain,VTI,FUND,,,,5.00,USD\n2026-01-15,Capital Gain Distribution,VTI,FUND,,,,5.00,CAD\n2026-01-16,Dividend,CGF,CAPITAL GAIN FUND,,,,5.00,USD\n')
    expect(b.activities.map((a) => [a.kind, a.currency, a.multiplier, a.capitalGain])).toEqual([
      ['buy', 'USD', '100', undefined], ['buy', 'USD', undefined, undefined], ['dividend', 'USD', undefined, 'long'], ['dividend', 'CAD', undefined, 'unspecified'], ['dividend', 'USD', undefined, undefined],
    ])
    expect(b.activities.map((a) => a.warnings?.length ?? 0)).toEqual([0, 1, 0, 0, 0])
    expect(b.warnings.join()).toContain('USD, CAD')
  })
  test('stacked tables are listed and read one at a time', async () => {
    const text = 'Account Number,Investment Name,Symbol,Shares,Share Price,Total Value\n123456,FUND A,VTSAX,10,100.00,1000.00\n\nAccount Number,Trade Date,Transaction Type,Investment Name,Symbol,Shares,Share Price,Net Amount\n123456,01/13/2026,Buy,FUND A,VTSAX,2,100.00,-200.00\n123456,01/14/2026,Buy,FUND A,VTSAX,1,100.00,-100.00\n'
    const i = await inspect(text)
    expect(i.table?.sections.map((s) => [s.line, s.rows])).toEqual([[1, 1], [4, 2]])
    expect(i.issues.map((x) => x.code)).toContain('more-tables')
    expect((await read(text)).activities).toHaveLength(2)
    expect((await read(text, { section: 0, asOf: '2026-01-14' })).holdings).toHaveLength(1)
  })
})

describe('templates', () => {
  const text = 'Export for you\nWhen,What,How Much,Kind\n13/01/2026,Bread,"1,00",out\n14/01/2026,Pay,"9,00",in\n'
  const save = async () => {
    const e = await failure(read(text))
    const i = e.inspection!
    return createTemplate({
      id: 't1', name: 'My bank', now: 1, headers: i.table!.headers, signature: i.signature!,
      mapping: { ...i.mapping!, category: 'transactions', headerRow: 1, columns: { date: 0, description: 1, amount: 2, type: 3 }, sign: 'type-column', decimal: ',', dateOrder: 'dmy' },
    })
  }
  test('a layout mapped once is recognised the next time', async () => {
    const templates = [JSON.parse(JSON.stringify(await save()))]
    const next = 'Export for you\nPage 1\nSomething\nWhen;What;How Much;Kind\n02/03/2026;Milk;2,50;out\n'
    const i = await inspect(next, { templates })
    expect([i.template?.name, i.ready, i.mapping?.headerRow]).toEqual(['My bank', true, 3])
    expect((await read(next, { templates })).transactions).toMatchObject([{ date: '2026-03-02', amount: -250, description: 'Milk' }])
  })
  test('moved columns are found by title', async () => {
    const b = await read('What,Kind,When,How Much\nMilk,out,02/03/2026,"2,50"\n', { templates: [await save()] })
    expect(b.transactions).toMatchObject([{ date: '2026-03-02', amount: -250 }])
  })
  test('other layouts and damaged templates are not used', async () => {
    const good = await save()
    expect((await inspect('Date,Description,Amount\n2026-01-13,A,-1\n', { templates: [good] })).template).toBeUndefined()
    const broken = [{ ...good, mapping: { titles: ['When'], mapping: { version: 1, columns: { date: -4 } } } }, { ...good, mapping: null }]
    expect((await failure(read(text, { templates: broken }))).code).toBe('needs-mapping')
  })
  test('headerless files are recognised by the shape of their columns', async () => {
    const rows = (d: string) => `"${d}","-12.50","*","","STORE"\n"${d}","-3.00","*","","CAFE"\n"${d}","-4.00","*","","SHOP"\n`
    const i = await inspect(rows('01/15/2026'))
    const template = createTemplate({ id: 't', name: 'Plain', now: 1, headers: i.table!.headers, signature: i.signature!, mapping: i.mapping! })
    expect((await inspect(rows('02/16/2026'), { templates: [template] })).template?.name).toBe('Plain')
    expect((await inspect('x,y\n1,2\n', { templates: [template] })).template).toBeUndefined()
  })
})

describe('spreadsheets', () => {
  const book = (sheets: Record<string, unknown[][]>, tweak: (b: XLSX.WorkBook) => void = () => undefined, bookType: XLSX.BookType = 'xlsx') => {
    const b = XLSX.utils.book_new()
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet(rows), name)
    tweak(b)
    return { name: `book.${bookType === 'xlsx' ? 'xlsx' : 'xls'}`, bytes: new Uint8Array(XLSX.write(b, { type: 'array', bookType }) as ArrayBuffer) }
  }
  const rows = [['Date', 'Description', 'Amount'], [46035, 'Café', -12.34], [46036, 'Sum', 0.1 + 0.2]]
  const dated = (b: XLSX.WorkBook, sheet = 'Data') => { for (const c of ['A2', 'A3']) b.Sheets[sheet][c].z = 'm/d/yy' }

  test.each(['xlsx', 'biff8'] as const)('dates, exact amounts and accents in %s', async (type) => {
    const b = await readImport(book({ Data: rows }, dated, type))
    expect(b.transactions.map((t) => [t.date, t.description, t.amount, t.warnings])).toEqual([['2026-01-13', 'Café', -1234, undefined], ['2026-01-14', 'Sum', 30, undefined]])
  })
  test('cover sheets are skipped and a sheet can be chosen', async () => {
    const f = book({ Cover: [['My bank']], Data: rows, More: [['Date', 'Description', 'Amount'], ['2026-02-01', 'X', -1]] }, dated)
    const i = await inspectFile(f)
    expect([i.table?.sheets, i.table?.sheet]).toEqual([['Cover', 'Data', 'More'], 'Data'])
    expect((await readImport(f, { sheet: 'More' })).transactions.map((t) => t.date)).toEqual(['2026-02-01'])
    expect((await failure(readImport(f, { sheet: 'None' }))).code).toBe('malformed')
  })
  test('merged two-line headings', async () => {
    const f = book({ Data: [['Contribution statement'], ['Pay Date', 'Employee', '', 'Employer Match'], ['', 'Pre-Tax', 'Roth', ''], ['2026-01-15', 500, 100, 250]] }, (b) => {
      b.Sheets.Data['!merges'] = ['A1:D1', 'A2:A3', 'B2:C2', 'D2:D3'].map((r) => XLSX.utils.decode_range(r))
    })
    expect((await inspectFile(f)).table?.headers).toEqual(['Pay Date', 'Employee / Pre-Tax', 'Employee / Roth', 'Employer Match'])
    expect((await readImport(f)).activities.map((a) => [a.contribution, a.cash])).toEqual([['employee-traditional', 50000], ['employee-roth', 10000], ['employer-match', 25000]])
  })
  test('formulas are never evaluated', async () => {
    const f = book({ Data: rows }, (b) => { dated(b); b.Sheets.Data.C2 = { t: 'n', v: -5, f: '1+1' }; b.Sheets.Data.C3 = { t: 'n', f: 'WEBSERVICE("http://example.invalid")' } as XLSX.CellObject })
    const b = await readImport(f)
    expect(b.transactions.map((t) => t.amount)).toEqual([-500])
    expect(b.errors).toMatchObject([{ message: 'The amount is missing' }])
    expect(b.warnings.join()).toContain('without a saved result')
  })
  test('the 1904 date system', async () => {
    const f = book({ Data: [rows[0], [46035 - 1462, 'A', -1], [46036 - 1462, 'B', -1]] }, (b) => { dated(b); b.Workbook = { WBProps: { date1904: true } } })
    expect((await readImport(f)).transactions.map((t) => t.date)).toEqual(['2026-01-13', '2026-01-14'])
  })
  test('an HTML table named .xls', async () => {
    const b = await read('<html><body><table><tr><th>Date</th><th>Description</th><th>Amount</th></tr><tr><td>01/13/2026</td><td>A &amp; B<script>alert(1)</script></td><td>-1,234.50</td></tr></table></body></html>', {}, 'export.xls')
    expect(b.transactions).toMatchObject([{ date: '2026-01-13', amount: -123450 }])
  })
  test('zip bombs, other archives and damaged workbooks are refused', async () => {
    const f = book({ Data: [['x'.repeat(30_000)], ...Array.from({ length: 200 }, () => ['a'.repeat(30_000)])] })
    expect((await failure(readImport(f, { limits: { unzippedBytes: 100_000 } }))).code).toBe('too-large')
    expect((await failure(readImport({ name: 'a.xlsx', bytes: f.bytes.slice(0, 900) }))).code).toBe('malformed')
    const renamed = f.bytes.slice()
    const text = new TextDecoder('latin1').decode(renamed)
    for (let i = text.indexOf('xl/'); i >= 0; i = text.indexOf('xl/', i + 1)) renamed[i] = 0x71
    expect((await failure(readImport({ name: 'a.xlsx', bytes: renamed }))).code).toBe('unsupported')
  })
})

describe('limits', () => {
  test('a large file is read completely and quickly', async () => {
    const lines = ['Date,Description,Amount,Balance']
    let balance = 0
    for (let i = 0; i < 100_000; i++) { const cents = i % 7 ? -(i % 5000) - 1 : 500_000; balance += cents; lines.push(`2026-01-${String((i % 28) + 1).padStart(2, '0')},"Shop, ${i}",${(cents / 100).toFixed(2)},${(balance / 100).toFixed(2)}`) }
    const started = performance.now()
    const b = await read(lines.join('\n'))
    expect(b.transactions).toHaveLength(100_000)
    expect(b.balances).toMatchObject([{ balance }])
    expect(performance.now() - started).toBeLessThan(15_000)
  }, 30_000)
  test('size, rows, columns, empty and wrong files', async () => {
    const small = 'Date,Description,Amount\n2026-01-13,A,-1\n2026-01-13,A,-1\n'
    expect((await failure(read(small, { limits: { rows: 2 } }))).code).toBe('too-many-rows')
    expect((await failure(read(small, { limits: { textBytes: 10, sheetBytes: 10 } }))).code).toBe('too-large')
    expect((await failure(read('a,'.repeat(400)))).code).toBe('malformed')
    for (const s of ['', '  \n ']) expect((await failure(read(s))).code).toBe('empty')
    expect((await failure(readImport({ name: 'a.csv', bytes: new Uint8Array([1, 0, 0, 2, 0, 0, 0, 9]) }))).code).toBe('unsupported')
    expect((await failure(read('<!doctype html><title>Sign in</title>', {}, 'statement.csv'))).code).toBe('unsupported')
    expect((await failure(read('hello', {}, 'a.qfx'))).code).toBe('malformed')
  })
})
