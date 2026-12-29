import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import type { SourceActivity } from '../core/types'
import { ImportError } from './errors'
import { jsonSchema } from './json'
import { inspectFile, readImport } from './read'
import type { ReadOptions } from './types'

const file = (text: string, name: string) => ({ name, bytes: new TextEncoder().encode(text) })
const read = (text: string, name = 'a.ofx', options?: ReadOptions) => readImport(file(text, name), options)
const code = (p: Promise<unknown>) => p.then(() => 'no failure', (e: ImportError) => e.code)
const brief = (a: SourceActivity) => [a.kind, a.security?.symbol ?? a.security?.name, a.quantity, a.price, a.cash]

const HEAD = 'OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nSECURITY:NONE\r\nENCODING:USASCII\r\nCHARSET:1252\r\nCOMPRESSION:NONE\r\nOLDFILEUID:NONE\r\nNEWFILEUID:NONE\r\n\r\n'
const SIGNON = (org: string) => `<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20260131120000[-5:EST]<LANGUAGE>ENG<FI><ORG>${org}<FID>1001</FI><INTU.BID>1001</SONRS></SIGNONMSGSRSV1>\r\n`

const BANK = `${HEAD}${SIGNON('Example Bank')}<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>021000021<ACCTID>000123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260101<DTEND>20260131
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260114120000[0:GMT]<DTUSER>20260113<TRNAMT>-12.34<FITID>A1<NAME>CAFE &amp; BAR<MEMO></STMTTRN>
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20260115<TRNAMT>-100.00<FITID>A2<CHECKNUM>1042<MEMO>Rent</STMTTRN>
<STMTTRN><TRNTYPE>XFER<DTPOSTED>20260116<TRNAMT>-50.00<FITID>A3<NAME>To savings<BANKACCTTO><BANKID>021000021<ACCTID>000987654321<ACCTTYPE>SAVINGS</BANKACCTTO></STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260117<TRNAMT>-9.00<FITID>A4<CORRECTFITID>A0<CORRECTACTION>REPLACE<NAME>Corrected</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>2026<TRNAMT>-1.00<FITID>A5<NAME>Bad date</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260118<TRNAMT>-7.00<FITID>A1<NAME>Reused id</STMTTRN>
</BANKTRANLIST>
<BANKTRANLISTP><DTASOF>20260131<STMTTRNP><TRNTYPE>DEBIT<DTTRAN>20260131<TRNAMT>-3.00<NAME>Waiting</STMTTRNP></BANKTRANLISTP>
<LEDGERBAL><BALAMT>1500.25<DTASOF>20260131</LEDGERBAL><AVAILBAL><BALAMT>1497.25<DTASOF>20260131</AVAILBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1>
<CREDITCARDMSGSRSV1><CCSTMTTRNRS><TRNUID>2<STATUS><CODE>0<SEVERITY>INFO</STATUS><CCSTMTRS><CURDEF>USD<CCACCTFROM><ACCTID>4111000000001111</CCACCTFROM>
<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260120<TRNAMT>-20.00<FITID>C1<NAME>SHOP<CURRENCY><CURRATE>1.1<CURSYM>EUR</CURRENCY></STMTTRN></BANKTRANLIST>
<LEDGERBAL><BALAMT>-20.00<DTASOF>20260131</LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`

const SAVINGS = `${HEAD}${SIGNON('Example Bank')}<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>021000021<ACCTID>000987654321<ACCTTYPE>SAVINGS</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260101<DTEND>20260131
<STMTTRN><TRNTYPE>XFER<DTPOSTED>20260105<TRNAMT>500.00<FITID>S1<NAME>Transfer from checking<BANKACCTTO><BANKID>021000021<ACCTID>000123456789<ACCTTYPE>CHECKING</BANKACCTTO></STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260120<TRNAMT>-120.00<FITID>S2<NAME>Withdrawal</STMTTRN>
<STMTTRN><TRNTYPE>INT<DTPOSTED>20260130<TRNAMT>4.17<FITID>S3<NAME>Interest paid</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>12384.17<DTASOF>20260131</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`

const sec = (id: string, type = 'CUSIP') => `<SECID><UNIQUEID>${id}</UNIQUEID><UNIQUEIDTYPE>${type}</UNIQUEIDTYPE></SECID>`
const tran = (id: string, day = '20260113', extra = '') => `<INVTRAN><FITID>${id}</FITID><DTTRADE>${day}160000.000[-5:EST]</DTTRADE>${extra}</INVTRAN>`
const INVESTMENT = `<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>
<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><FI><ORG>Fidelity Investments</ORG><FID>7776</FID></FI></SONRS></SIGNONMSGSRSV1>
<INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS><DTASOF>20260131</DTASOF><CURDEF>USD</CURDEF><INVACCTFROM><BROKERID>fidelity.com</BROKERID><ACCTID>X12345678</ACCTID></INVACCTFROM>
<INVTRANLIST><DTSTART>20260101</DTSTART><DTEND>20260131</DTEND>
<BUYSTOCK><INVBUY>${tran('1', '20260113', '<DTSETTLE>20260115</DTSETTLE><MEMO>YOU BOUGHT</MEMO>')}${sec('037833100')}<UNITS>10.5</UNITS><UNITPRICE>250.00</UNITPRICE><COMMISSION>4.95</COMMISSION><FEES>0.05</FEES><TOTAL>-2630.00</TOTAL><SUBACCTSEC>CASH</SUBACCTSEC><SUBACCTFUND>CASH</SUBACCTFUND></INVBUY><BUYTYPE>BUY</BUYTYPE></BUYSTOCK>
<SELLSTOCK><INVSELL>${tran('2')}${sec('037833100')}<UNITS>-2</UNITS><UNITPRICE>251.00</UNITPRICE><TOTAL>502.00</TOTAL></INVSELL><SELLTYPE>SELL</SELLTYPE></SELLSTOCK>
<INCOME>${tran('3')}${sec('037833100')}<INCOMETYPE>DIV</INCOMETYPE><TOTAL>2.10</TOTAL></INCOME>
<REINVEST>${tran('4')}${sec('922908769')}<INCOMETYPE>DIV</INCOMETYPE><TOTAL>-30.00</TOTAL><UNITS>0.1</UNITS><UNITPRICE>300.00</UNITPRICE></REINVEST>
<SPLIT>${tran('5')}${sec('037833100')}<OLDUNITS>10</OLDUNITS><NEWUNITS>40</NEWUNITS><NUMERATOR>4</NUMERATOR><DENOMINATOR>1</DENOMINATOR></SPLIT>
<TRANSFER>${tran('6')}${sec('922908769')}<UNITS>5</UNITS><TFERACTION>IN</TFERACTION><POSTYPE>LONG</POSTYPE></TRANSFER>
<BUYDEBT><INVBUY>${tran('7')}${sec('91282CJV4')}<UNITS>1000</UNITS><UNITPRICE>99.5</UNITPRICE><TOTAL>-996.30</TOTAL></INVBUY><ACCRDINT>1.30</ACCRDINT></BUYDEBT>
<RETOFCAP>${tran('8')}${sec('922908769')}<TOTAL>1.00</TOTAL></RETOFCAP>
<INVBANKTRAN><STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20260112</DTPOSTED><TRNAMT>500.00</TRNAMT><FITID>9</FITID><NAME>DEPOSIT</NAME></STMTTRN><SUBACCTFUND>CASH</SUBACCTFUND></INVBANKTRAN>
<INVBANKTRAN><STMTTRN><TRNTYPE>INT</TRNTYPE><DTPOSTED>20260112</DTPOSTED><TRNAMT>0.50</TRNAMT><FITID>10</FITID><NAME>INTEREST</NAME></STMTTRN></INVBANKTRAN>
<SELLOTHER><INVSELL>${tran('11')}${sec('UNLISTED1', 'OTHER')}<UNITS>-1</UNITS><UNITPRICE>10</UNITPRICE><TOTAL>50.00</TOTAL></INVSELL></SELLOTHER>
</INVTRANLIST>
<INVPOSLIST><POSSTOCK><INVPOS>${sec('037833100')}<HELDINACCT>CASH</HELDINACCT><POSTYPE>LONG</POSTYPE><UNITS>38.5</UNITS><UNITPRICE>62.50</UNITPRICE><MKTVAL>2406.25</MKTVAL><DTPRICEASOF>20260130</DTPRICEASOF></INVPOS></POSSTOCK>
<POSDEBT><INVPOS>${sec('91282CJV4')}<POSTYPE>LONG</POSTYPE><UNITS>1000</UNITS><UNITPRICE>99.8</UNITPRICE><MKTVAL>998.00</MKTVAL><DTPRICEASOF>20260130</DTPRICEASOF></INVPOS></POSDEBT></INVPOSLIST>
<INVBAL><AVAILCASH>123.45</AVAILCASH><MARGINBALANCE>0</MARGINBALANCE><SHORTBALANCE>0</SHORTBALANCE></INVBAL></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1>
<SECLISTMSGSRSV1><SECLIST><STOCKINFO><SECINFO>${sec('037833100')}<SECNAME>APPLE INC</SECNAME><TICKER>AAPL</TICKER></SECINFO><ASSETCLASS>LARGESTOCK</ASSETCLASS></STOCKINFO>
<MFINFO><SECINFO>${sec('922908769')}<SECNAME>TOTAL MARKET ETF</SECNAME><TICKER>VTI</TICKER></SECINFO></MFINFO><DEBTINFO><SECINFO>${sec('91282CJV4')}<SECNAME>US TREASURY NOTE</SECNAME></SECINFO></DEBTINFO></SECLIST></SECLISTMSGSRSV1></OFX>`

const PLAN = `${HEAD}${SIGNON('Example Plan')}<INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS><DTASOF>20260131<CURDEF>USD<INVACCTFROM><BROKERID>plan.example<ACCTID>P-77</INVACCTFROM>
<INVTRANLIST><DTSTART>20260101<DTEND>20260131
<BUYMF><INVBUY><INVTRAN><FITID>1<DTTRADE>20260115</INVTRAN><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><UNITS>10<UNITPRICE>25<TOTAL>-250<INV401KSOURCE>PRETAX<DTPAYROLL>20260115</INVBUY><BUYTYPE>BUY</BUYMF>
<BUYMF><INVBUY><INVTRAN><FITID>2<DTTRADE>20260115</INVTRAN><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><UNITS>5<UNITPRICE>25<TOTAL>-125<INV401KSOURCE>MATCH<DTPAYROLL>20260115</INVBUY><BUYTYPE>BUY</BUYMF>
<BUYMF><INVBUY><INVTRAN><FITID>3<DTTRADE>20260120</INVTRAN><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><UNITS>1<UNITPRICE>25<TOTAL>-25<INV401KSOURCE>PRETAX</INVBUY><BUYTYPE>BUY</BUYMF></INVTRANLIST>
<INVPOSLIST><POSMF><INVPOS><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><POSTYPE>LONG<UNITS>100<UNITPRICE>25<MKTVAL>2500<DTPRICEASOF>20260131<INV401KSOURCE>PRETAX</INVPOS></POSMF>
<POSMF><INVPOS><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><POSTYPE>LONG<UNITS>50.5<UNITPRICE>25<MKTVAL>1262.5<DTPRICEASOF>20260131<INV401KSOURCE>MATCH</INVPOS></POSMF></INVPOSLIST>
<INV401K><EMPLOYERNAME>Acme<MATCHPCT>50<VESTINFO><VESTDATE>20250101<VESTPCT>60</VESTINFO><VESTINFO><VESTDATE>20270101<VESTPCT>80</VESTINFO></INV401K><INV401KBAL><PRETAX>2500<MATCH>1262.5<TOTAL>3762.5</INV401KBAL></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1>
<SECLISTMSGSRSV1><SECLIST><MFINFO><SECINFO><SECID><UNIQUEID>TD55<UNIQUEIDTYPE>PLAN</SECID><SECNAME>TARGET 2055</SECINFO></MFINFO></SECLIST></SECLISTMSGSRSV1></OFX>`

describe('OFX and QFX', () => {
  test('checking and card statements in one SGML file', async () => {
    const b = await read(BANK, 'a.qfx')
    expect(b.accounts.map((a) => [a.externalId, a.name, a.kind, a.mask])).toEqual([['021000021:000123456789', 'Example Bank checking ••6789', 'checking', '6789'], ['1001:4111000000001111', 'Example Bank card ••1111', 'credit', '1111']])
    expect(b.transactions.map((t) => [t.date, t.description, t.amount, t.externalId, t.currency])).toEqual([
      ['2026-01-14', 'CAFE & BAR', -1234, 'A1', 'USD'], ['2026-01-15', 'Rent', -10000, 'A2', 'USD'], ['2026-01-16', 'To savings', -5000, 'A3', 'USD'], ['2026-01-17', 'Corrected', -900, 'A4', 'USD'],
      ['2026-01-18', 'Reused id', -700, 'A1', 'USD'], ['2026-01-31', 'Waiting', -300, undefined, 'USD'], ['2026-01-20', 'SHOP', -2000, 'C1', 'EUR'],
    ])
    expect(b.transactions[0]).toMatchObject({ authorizedDate: '2026-01-13', original: { TRNAMT: '-12.34', NAME: 'CAFE & BAR', MEMO: '' }, location: { row: 14 } })
    expect(b.transactions[1].checkNumber).toBe('1042')
    expect(b.transactions[2].transferAccount).toBe('000987654321')
    expect(b.transactions[4].confidence).toBe(0.7)
    expect(b.transactions[5].pending).toBe(true)
    expect(b.removed).toEqual(['A0'])
    expect(b.errors).toMatchObject([{ message: '"2026" is not a valid date' }])
    expect(b.balances.map((x) => [x.date, x.balance, x.available, x.role])).toEqual([['2026-01-31', 150025, 149725, 'closing'], ['2026-01-31', -2000, undefined, 'closing']])
    expect(await inspectFile(file(BANK, 'a.qfx'))).toMatchObject({ format: { value: 'qfx' }, category: { value: 'transactions' }, contains: ['transactions', 'balances'], ready: true })
  })
  test('a savings account as OFX and as QFX', async () => {
    const b = await read(SAVINGS)
    expect(b.accounts).toMatchObject([{ externalId: '021000021:000987654321', name: 'Example Bank savings ••4321', kind: 'savings', mask: '4321', currency: 'USD' }])
    expect(b.transactions.map((t) => [t.date, t.description, t.amount, t.externalId, t.confidence])).toEqual([
      ['2026-01-05', 'Transfer from checking', 50000, 'S1', undefined], ['2026-01-20', 'Withdrawal', -12000, 'S2', undefined], ['2026-01-30', 'Interest paid', 417, 'S3', undefined],
    ])
    expect(b.transactions[0].transferAccount).toBe('000123456789')
    expect(b.balances).toMatchObject([{ date: '2026-01-31', balance: 1238417, role: 'closing' }])
    expect([b.errors, b.warnings]).toEqual([[], []])
    expect((await read(SAVINGS, 'savings.qfx')).transactions).toHaveLength(3)
    expect(await inspectFile(file(SAVINGS, 'savings.qfx'))).toMatchObject({ format: { value: 'qfx' }, contains: ['transactions', 'balances'], ready: true })
  })
  test('brokerage statement with every common activity', async () => {
    const b = await read(INVESTMENT)
    expect(b.errors).toEqual([])
    expect(b.accounts).toMatchObject([{ externalId: 'fidelity.com:X12345678', kind: 'investment', institution: { name: 'Fidelity', kind: 'brokerage' } }])
    expect(b.activities.map(brief)).toEqual([
      ['buy', 'AAPL', '10.5', '250', -263000], ['sell', 'AAPL', '2', '251', 50200], ['dividend', 'AAPL', undefined, undefined, 210], ['reinvest', 'VTI', '0.1', '300', 0],
      ['split', 'AAPL', '30', undefined, undefined], ['transfer-in', 'VTI', '5', undefined, 0], ['buy', 'US TREASURY NOTE', '1000', '0.995', -99630], ['return-of-capital', 'VTI', undefined, undefined, 100],
      ['interest', undefined, undefined, undefined, 50], ['sell', 'UNLISTED1', '1', '10', 5000],
    ])
    expect(b.activities[0]).toMatchObject({ fee: 500, settlementDate: '2026-01-15', externalId: '1', description: 'YOU BOUGHT', security: { cusip: '037833100', kind: 'stock', assetClass: 'us-stock' } })
    expect([b.activities[3].costBasis, b.activities[4].ratio, b.activities[5].costBasis]).toEqual([3000, '4', undefined])
    expect(b.activities.map((a) => a.confidence).filter(Boolean)).toEqual([0.7])
    expect(b.transactions).toMatchObject([{ amount: 50000, description: 'DEPOSIT' }])
    expect(b.holdings.map((h) => [h.security.name, h.quantity, h.price, h.value, h.costBasis])).toEqual([['APPLE INC', '38.5', '62.5', 240625, undefined], ['US TREASURY NOTE', '1000', '0.998', 99800, undefined], ['Cash', undefined, undefined, 12345, undefined]])
    expect(b.securities.map((s) => [s.symbol, s.kind])).toEqual([['AAPL', 'stock'], ['VTI', 'etf'], [undefined, 'bond']])
  })
  test('401(k) sources, vesting and balances', async () => {
    const b = await read(PLAN)
    expect(b.activities.map((a) => [a.kind, a.contribution, a.quantity, a.cash, a.costBasis])).toEqual([['contribution', 'employee-traditional', '10', 0, 25000], ['contribution', 'employer-match', '5', 0, 12500], ['buy', 'employee-traditional', '1', -2500, undefined]])
    expect(b.holdings).toMatchObject([{ quantity: '150.5', value: 376250, price: '25', security: { name: 'TARGET 2055' } }])
    expect(b.retirement).toMatchObject([{ asOf: '2026-01-31', vestedRatio: '0.6' }])
    expect(b.retirement[0].vestedBalance).toBeUndefined()
    expect(b.balances).toMatchObject([{ balance: 376250, role: 'current' }])
    expect(b.retirement[0]).toMatchObject({ matchFormula: 'Employer match 50%', sources: [{ source: 'employee-traditional', balance: 250000 }, { source: 'employer-match', balance: 126250 }] })
    expect(b.retirement[0].vestingSchedule).toBeUndefined()
    expect(b.retirement[0].warnings?.join()).toContain('years of service')
    const hired = await read(PLAN.replace('<MATCHPCT>', '<DATEOFHIRE>20230101<MATCHPCT>'))
    expect(hired.retirement[0].vestingSchedule).toEqual([{ years: 2, ratio: '0.6' }, { years: 4, ratio: '0.8' }])
  })
  test('positions without units are kept, and sums stay unknown when a part is', async () => {
    const b = await read(PLAN.replace('<UNITS>50.5<UNITPRICE>25', ''))
    expect(b.holdings).toHaveLength(1)
    expect([b.holdings[0].quantity, b.holdings[0].value]).toEqual([undefined, 376250])
  })
  test('option contracts, foreign currency, capital gains and listed prices', async () => {
    const b = await read(INVESTMENT.replace('</INVTRANLIST>', `<BUYOPT><INVBUY>${tran('20')}${sec('OPT1', 'OTHER')}<UNITS>2</UNITS><UNITPRICE>1.50</UNITPRICE><TOTAL>-300.00</TOTAL></INVBUY><OPTBUYTYPE>BUYTOOPEN</OPTBUYTYPE></BUYOPT>
<INCOME>${tran('21')}${sec('922908769')}<INCOMETYPE>CGLONG</INCOMETYPE><TOTAL>7.00</TOTAL><CURRENCY><CURRATE>1.3</CURRATE><CURSYM>CAD</CURSYM></CURRENCY></INCOME></INVTRANLIST>`)
      .replace('</SECLIST>', `<OPTINFO><SECINFO>${sec('OPT1', 'OTHER')}<SECNAME>AAPL CALL</SECNAME><UNITPRICE>1.60</UNITPRICE><DTASOF>20260131</DTASOF></SECINFO><SHPERCTRCT>100</SHPERCTRCT></OPTINFO></SECLIST>`))
    expect(b.activities.slice(-2)).toMatchObject([{ kind: 'buy', multiplier: '100', currency: 'USD', cash: -30000, security: { kind: 'option' } }, { kind: 'dividend', capitalGain: 'long', currency: 'CAD', cash: 700 }])
    expect(b.activities.at(-2)!.warnings).toBeUndefined()
    expect(b.prices).toMatchObject([{ date: '2026-01-31', price: '1.6', security: { name: 'AAPL CALL' } }])
  })
  test('unclosed and truncated records keep what is readable', async () => {
    const open = await read(`${HEAD}<OFX><STMTRS><CURDEF>USD<BANKACCTFROM><ACCTID>1234</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20260113<TRNAMT>-1<FITID>1<NAME>A<STMTTRN><DTPOSTED>20260114<TRNAMT>-2<FITID>2<NAME>B</BANKTRANLIST></STMTRS></OFX>`)
    expect(open.transactions.map((t) => [t.description, t.amount])).toEqual([['A', -100], ['B', -200]])
    const cut = await read(BANK.slice(0, BANK.indexOf('<FITID>A3')))
    expect(cut.transactions.map((t) => t.externalId)).toEqual(['A1', 'A2', undefined])
    expect(cut.warnings.join()).toContain('ends early')
  })
  test('hostile and wrong content', async () => {
    expect(await code(read(`<OFX>${'<A>'.repeat(5000)}`))).toBe('malformed')
    expect(await code(read('OFXHEADER:100\n\nnothing'))).toBe('malformed')
    const started = performance.now()
    await code(read(`<OFX>${'<'.repeat(200_000)}`))
    await code(read(`<OFX><STMTRS>${'<NAME>x</'.repeat(30_000)}`))
    expect(performance.now() - started).toBeLessThan(5000)
    const b = await read('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><OFX><STATUS><CODE>2000<SEVERITY>ERROR<MESSAGE>&a; Down</STATUS></OFX>')
    expect(b.errors[0].message).toContain('&a; Down')
  })
  test('a large file', async () => {
    const rows = Array.from({ length: 50_000 }, (_, i) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260113<TRNAMT>-${i + 1}.01<FITID>${i}<NAME>Shop ${i}<MEMO></STMTTRN>`).join('\n')
    const text = `${HEAD}<OFX><STMTRS><CURDEF>USD<BANKACCTFROM><ACCTID>1234</BANKACCTFROM><BANKTRANLIST>${rows}</BANKTRANLIST></STMTRS></OFX>`
    expect((await read(text)).transactions).toHaveLength(50_000)
    expect(await code(read(text, 'a.ofx', { limits: { rows: 1000 } }))).toBe('too-many-rows')
  }, 30_000)
})

const QIF = `!Option:AutoSwitch
!Account
NChecking
TBank
^
!Type:Bank
D1/ 1'26
T1,000.00
POpening Balance
L[Checking]
^
D1/13'26
T-12.34
PCafe
LFood:Dining
^
!Account
NBrokerage
TInvst
^
!Type:Security
NApple Inc
SAAPL
TStock
^
!Type:Invst
D1/13'26
NBuy
YApple Inc
I250.00
Q10.5
T2,629.95
O4.95
^
D1/14'26
NSellX
YApple Inc
I251
Q2
T502.00
L[Checking]
$502.00
^
D1/15'26
NReinvDiv
YApple Inc
I250
Q0.1
T25.00
^
D1/16'26
NStkSplit
YApple Inc
Q40
^
D1/17'26
NShrsIn
YOther Fund
Q3
^
D1/18'26
NXOut
T100.00
L[Checking]
^
D1/18'26
NCGLong
YApple Inc
T3.00
^
D1/19'26
NMystery
T5.00
^
!Type:Prices
"AAPL",150 1/2," 1/ 5'26"
^
"AAPL",abc," 1/ 6'26"
^
`

describe('QIF', () => {
  test('bank and investment accounts, securities and prices', async () => {
    const b = await read(QIF, 'a.qif')
    expect(b.accounts.map((a) => [a.name, a.kind])).toEqual([['Checking', 'checking'], ['Brokerage', 'investment']])
    expect(b.transactions).toMatchObject([{ account: 'qif:Checking', date: '2026-01-13', amount: -1234, description: 'Cafe', category: 'Food:Dining', original: ["D1/13'26", 'T-12.34', 'PCafe', 'LFood:Dining'] }])
    expect(b.balances).toMatchObject([{ balance: 100000, role: 'opening', date: '2026-01-01' }])
    expect(b.activities.map(brief)).toEqual([
      ['buy', 'AAPL', '10.5', '250', -262995], ['sell', 'AAPL', '2', '251', 50200], ['transfer-out', undefined, undefined, undefined, -50200], ['reinvest', 'AAPL', '0.1', '250', 0],
      ['split', 'AAPL', undefined, undefined, 0], ['transfer-in', 'Other Fund', '3', undefined, 0], ['transfer-out', undefined, undefined, undefined, -10000], ['dividend', 'AAPL', undefined, undefined, 300], ['other', undefined, undefined, undefined, undefined],
    ])
    expect([b.activities[0].fee, b.activities[3].costBasis, b.activities[4].ratio, b.activities[5].costBasis]).toEqual([495, 2500, '4', undefined])
    expect(b.activities.map((a) => a.confidence)).toEqual([undefined, undefined, undefined, undefined, 0.8, undefined, undefined, undefined, 0.5])
    expect(b.activities.map((a) => a.capitalGain).filter(Boolean)).toEqual(['long'])
    expect(b.prices).toMatchObject([{ price: '150.5', date: '2026-01-05', security: { name: 'Apple Inc', symbol: 'AAPL' } }])
    expect(b.errors).toMatchObject([{ message: 'The price could not be read' }])
    expect(b.warnings).toEqual([])
  })
  test('a savings account', async () => {
    const b = await read("!Account\nNRainy Day Savings\nTBank\n^\n!Type:Bank\nD1/31'26\nT12.50\nPInterest Earned\nLInterest Income\n^\nD1/15'26\nT500.00\nPTransfer\nL[Checking]\n^\nD1/20'26\nT-120.00\nPWithdrawal\n^\n", 'savings.qif')
    expect(b.accounts).toMatchObject([{ externalId: 'qif:Rainy Day Savings', name: 'Rainy Day Savings', kind: 'savings' }])
    expect(b.transactions.map((t) => [t.date, t.amount, t.category, t.transferAccount])).toEqual([['2026-01-31', 1250, 'Interest Income', undefined], ['2026-01-15', 50000, undefined, 'Checking'], ['2026-01-20', -12000, undefined, undefined]])
    expect(b.errors).toEqual([])
  })
  test('categories, transfers, splits, bad rows and a missing final separator', async () => {
    const b = await read("!Type:Bank\nD1/15'26\nT-1,020.00\nPShop\nLFood:Groceries/Home\nMweekly\nN101\n^\nD1/16'26\nT-50.00\nPMove\nL[Savings]\n^\nD1/17'26\nT-10.00\nPMarket\nSGroceries\n$-7.00\nSDining\nElunch\n$-3.00\n^\nDbad\nT1\n^\nD1/18'26\nT0\n^\nD1/18'26\nTabc\n^\nD1/18'26\nT5.00\nMonly memo\n^\nD1/19'26\nT5.005\nPLast", 'a.qif')
    expect(b.transactions.map(({ original: _o, location: _l, account: _a, ...t }) => t)).toEqual([
      { date: '2026-01-15', amount: -102000, description: 'Shop', category: 'Food:Groceries', memo: 'weekly', checkNumber: '101' },
      { date: '2026-01-16', amount: -5000, description: 'Move', transferAccount: 'Savings' },
      { date: '2026-01-17', amount: -1000, description: 'Market', splits: [{ category: 'Groceries', amount: -700 }, { category: 'Dining', amount: -300, note: 'lunch' }] },
      { date: '2026-01-18', amount: 500, description: 'only memo' },
      { date: '2026-01-19', amount: 501, description: 'Last', warnings: ['The amount was rounded to whole cents.'] },
    ])
    expect(b.errors.map((e) => [e.location?.row, e.message])).toEqual([[23, '"bad" is not a valid date'], [26, 'The amount is zero'], [29, '"abc" is not a valid amount']])
    expect(b.warnings).toEqual(['The file does not say which account it belongs to.'])
    const split = await read('!Type:Cat\nNFood\nE\n^\n!Type:CCard\nD01/20/2026\nT-10.00\nPX\nSDining\n$-9.00\n^\n', 'b.qif')
    expect(split.transactions).toMatchObject([{ amount: -1000, description: 'X' }])
    expect(split.transactions[0].splits).toBeUndefined()
    expect(split.warnings).toEqual(['The file does not say which account it belongs to.', 'Line 6: the split could not be used, so "X" is imported as a single amount.'])
  })
  test('unclear dates go to review unless the order is given', async () => {
    const text = '!Type:Bank\nD01/02/2026\nT-1.00\nPA\n^\n'
    expect((await read(text, 'a.qif')).transactions).toMatchObject([{ date: '2026-01-02', confidence: 0.5 }])
    const given = (await read(text, 'a.qif', { dateOrder: 'dmy' })).transactions[0]
    expect([given.date, given.confidence]).toEqual(['2026-02-01', undefined])
  })
})

describe('JSON', () => {
  const doc = readFileSync(new URL('./JSON_IMPORT.md', import.meta.url), 'utf8')
  const example = /```json\n([\s\S]*?)```/.exec(doc)![1]
  test('the documented example imports without a warning', async () => {
    const b = await read(example, 'a.json')
    expect([b.errors, b.warnings]).toEqual([[], []])
    expect([b.accounts, b.transactions, b.activities, b.holdings, b.balances, b.retirement].map((x) => x.length)).toEqual([2, 1, 2, 1, 1, 1])
    expect(b.transactions[0]).toMatchObject({ account: 'checking-1', externalId: 't-1001', amount: -1234 })
    expect(b.holdings[0]).toMatchObject({ quantity: '10.5', value: 262500, security: { symbol: 'AAPL' } })
  })
  test('plan details, prices, securities and activity details', async () => {
    expect((await read(example, 'a.json')).retirement[0]).toMatchObject({ matchFormula: '50% of the first 6% of pay', vestingSchedule: [{ years: 2, ratio: '0.4' }, { years: 3, ratio: '1' }], sources: [{ source: 'employee-traditional', balance: 200000 }, { source: 'employer-match', balance: 62500 }] })
    const b = await read(JSON.stringify({
      format: 'ledgerly-import', version: 1, accounts: [{ id: 'a', name: 'A' }], securities: [{ symbol: 'VTI', securityKind: 'etf' }], prices: [{ symbol: 'VTI', date: '2026-01-30', price: '300.125' }, { symbol: 'VTI', date: '2026-01-30', price: '-1' }],
      activities: [{ account: 'a', date: '2026-01-13', kind: 'dividend', symbol: 'VTI', cash: '1.00', currency: 'CAD', securityCurrency: 'USD', capitalGain: 'short', multiplier: '100' }],
      retirement: [{ account: 'a', asOf: '2026-01-31', sources: [{ source: 'gift', balance: '1' }] }],
    }), 'a.json')
    expect(b.activities).toMatchObject([{ currency: 'CAD', capitalGain: 'short', multiplier: '100', security: { currency: 'USD' } }])
    expect([b.securities, b.prices.map((p) => p.price)]).toEqual([[{ name: 'VTI', symbol: 'VTI', kind: 'etf' }], ['300.125']])
    expect(b.errors.map((e) => e.message)).toEqual([expect.stringContaining('retirement[0].sources[0].source must be one of'), 'prices[1] needs a positive price'])
  })
  test('the documentation lists every field of the schema', () => {
    for (const list of Object.values(jsonSchema().properties)) if ('items' in list) for (const name of Object.keys((list.items as { properties: object }).properties)) expect(doc).toContain(`\`${name}\``)
  })
  test('bad records are named by path and the rest kept', async () => {
    const base = { format: 'ledgerly-import', version: 1, accounts: [{ id: 'a', name: 'A' }] }
    const b = await read(JSON.stringify({
      ...base, extra: 1, transactions: [
        { account: 'a', date: '2026-01-13', amount: -0.3, description: 'number' }, { account: 'a', date: '2026-02-30', amount: '1.00', description: 'x' },
        { account: 'b', date: '2026-01-13', amount: '1,5', description: 'x' }, null, { account: 'a', date: '2026-01-13', amount: '2.00', description: 'y', colour: 'red' },
      ], activities: [{ account: 'a', date: '2026-01-13', kind: 'gift' }], holdings: 5,
    }), 'a.json')
    expect(b.transactions.map((t) => t.amount)).toEqual([-30, 200])
    expect(b.errors.map((e) => e.message)).toEqual([
      'transactions[1].date must be a date such as 2026-01-31', 'transactions[2].amount must be a number such as "-12.34". transactions[2].account "b" is not listed in accounts', 'transactions[3] is not an object',
      expect.stringContaining('activities[0].kind must be one of'), 'holdings must be a list',
    ])
    expect(b.transactions[1].warnings?.[0]).toContain('colour')
    expect(b.warnings[0]).toContain('extra')
    expect(await code(read('{"a":', 'a.json'))).toBe('malformed')
    expect(await code(read('{"format":"ledgerly-import","version":9}', 'a.json'))).toBe('unsupported')
    expect(await code(read('{"app":"other"}', 'a.json'))).toBe('unsupported')
  })
})
