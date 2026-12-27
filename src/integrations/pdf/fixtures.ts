/* Synthetic statements for tests. Every name, number and amount is invented. Not imported by the app. */

export interface Put { x: number; y: number; text: string; size?: number; right?: boolean; mono?: boolean }
export type Sheet = Put[]

const WIDTHS: Record<string, number> = { ' ': 278, '.': 278, ',': 278, '-': 333, '(': 333, ')': 333, '/': 278, $: 556, '%': 889, i: 222, l: 222, t: 278, r: 333, f: 278, I: 278, m: 833, w: 722, W: 944, M: 833 }
const widthOf = (s: string, size: number, mono?: boolean) =>
  [...s].reduce((n, c) => n + (mono ? 600 : WIDTHS[c] ?? (/[A-Z]/.test(c) ? 680 : /\d/.test(c) ? 556 : 530)), 0) * size / 1000

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)

/** `encrypt` maps an object's stream; `trailer` and `extra` add what encryption needs. */
const assemble = (objects: (string | { dict: string; data: Uint8Array })[], trailer = '', encrypt = (_: number, d: Uint8Array) => d): Uint8Array => {
  const parts: Uint8Array[] = [latin1('%PDF-1.4\n')]
  let at = parts[0].length
  const offsets: number[] = []
  const push = (b: Uint8Array) => { parts.push(b); at += b.length }
  objects.forEach((o, i) => {
    offsets.push(at)
    if (typeof o === 'string') return push(latin1(`${i + 1} 0 obj\n${o}\nendobj\n`))
    const data = encrypt(i + 1, o.data)
    push(latin1(`${i + 1} 0 obj\n<< ${o.dict} /Length ${data.length} >>\nstream\n`))
    push(data)
    push(latin1('\nendstream\nendobj\n'))
  })
  const start = at
  push(latin1(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${start}\n%%EOF\n`))
  const out = new Uint8Array(at)
  parts.reduce((n, p) => (out.set(p, n), n + p.length), 0)
  return out
}

const draw = (sheet: Sheet, mode = 0) => sheet.map(({ x, y, text, size = 9, right, mono }) =>
  `BT ${mode} Tr /${mono ? 'F2' : 'F1'} ${size} Tf ${(right ? x - widthOf(text, size, mono) : x).toFixed(2)} ${(792 - y).toFixed(2)} Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`).join('\n')

const pdfObjects = (sheets: Sheet[], catalog = '') => {
  const objects: (string | { dict: string; data: Uint8Array })[] = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    `<< /Type /Pages /Count ${sheets.length} /Kids [${sheets.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ]
  sheets.forEach((sheet, i) => {
    const body = draw(sheet)
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      { dict: '', data: latin1(body) },
    )
  })
  return objects
}

export const makePdf = (sheets: Sheet[], catalog?: string) => assemble(pdfObjects(sheets, catalog))

/** Pages holding nothing but a JPEG, as a scanner makes them. `hidden` adds the invisible text some scanners put on top. */
export const makeScan = (images: { jpeg: Uint8Array; width: number; height: number }[], hidden?: Sheet[]) => assemble([
  '<< /Type /Catalog /Pages 2 0 R >>',
  `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`,
  ...images.flatMap((im, i) => [
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /I ${5 + i * 3} 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${4 + i * 3} 0 R >>`,
    { dict: '', data: latin1(`q 612 0 0 792 0 0 cm /I Do Q ${hidden ? draw(hidden[i], 3) : ''}`) },
    { dict: `/Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, data: im.jpeg },
  ]),
])

const PAD = Uint8Array.from([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a])
const rc4 = (key: Uint8Array, data: Uint8Array) => {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i)
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]] }
  let i = 0
  let j = 0
  return data.map((b) => { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; return b ^ s[(s[i] + s[j]) & 255] })
}
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]))
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')

/** 40-bit RC4, the oldest standard handler. The caller passes MD5 so this file stays free of Node imports. */
export const makeProtectedPdf = (sheets: Sheet[], password: string, md5: (b: Uint8Array) => Uint8Array) => {
  const padded = concat(latin1(password), PAD).slice(0, 32)
  const id = latin1('ledgerly-fixture')
  const owner = rc4(md5(padded).slice(0, 5), padded)
  const key = md5(concat(padded, owner, Uint8Array.from([0xfc, 0xff, 0xff, 0xff]), id)).slice(0, 5)
  const user = rc4(key, PAD)
  const trailer = `/Encrypt << /Filter /Standard /V 1 /R 2 /O <${hex(owner)}> /U <${hex(user)}> /P -4 >> /ID [<${hex(id)}> <${hex(id)}>]`
  return assemble(pdfObjects(sheets), trailer, (n, d) => rc4(md5(concat(key, Uint8Array.from([n & 255, (n >> 8) & 255, 0, 0, 0]))).slice(0, 10), d))
}

/** A row: strings at fixed columns. A leading ">" right-aligns at that x. */
const rows = (y: number, step: number, columns: string[], data: string[][], size?: number): Sheet =>
  data.flatMap((cells, i) => cells.flatMap((text, k) => {
    if (!text) return []
    const right = columns[k].startsWith('>')
    return [{ x: Number(columns[k].replace('>', '')), y: y + i * step, text, right, size }]
  }))

/** Sections set the sign, descriptions wrap, the table runs over two pages and the period crosses a year. */
export const checking = (closing = '$2,911.28'): Sheet[] => {
  const head = (page: number): Sheet => [
    { x: 40, y: 40, text: 'Example Valley Bank', size: 14 },
    { x: 400, y: 40, text: 'December 20, 2024 through January 17, 2025' },
    { x: 400, y: 54, text: 'Account Number: 000000123456789' },
    { x: 500, y: 770, text: `Page ${page} of 2` },
  ]
  const t = ['40', '100', '>560']
  return [
    [
      ...head(1),
      { x: 40, y: 90, text: 'CHECKING SUMMARY', size: 12 },
      ...rows(110, 14, ['40', '>560'], [
        ['Beginning Balance', '$1,500.00'], ['Deposits and Additions', '2,350.25'], ['ATM & Debit Card Withdrawals', '-138.97'],
        ['Electronic Withdrawals', '-800.00'], ['Ending Balance', closing],
      ]),
      { x: 40, y: 200, text: 'DEPOSITS AND ADDITIONS', size: 12 },
      ...rows(218, 14, t, [['DATE', 'DESCRIPTION', 'AMOUNT'], ['12/27', 'Northwind Payroll PPD ID: 9111111101', '$1,175.00'], ['01/10', 'Northwind Payroll PPD ID: 9111111101', '1,175.00'], ['01/17', 'Interest Payment', '0.25']]),
      { x: 40, y: 276, text: 'Total Deposits and Additions' }, { x: 560, y: 276, text: '$2,350.25', right: true },
      { x: 40, y: 310, text: 'ATM & DEBIT CARD WITHDRAWALS', size: 12 },
      ...rows(328, 14, t, [['DATE', 'DESCRIPTION', 'AMOUNT'], ['12/30', 'Card Purchase 12/28 Corner Grocer Store 0412', '$54.20']]),
      { x: 100, y: 353, text: 'Springfield IL Card 1111' },
    ],
    [
      ...head(2),
      { x: 40, y: 90, text: 'ATM & DEBIT CARD WITHDRAWALS (continued)', size: 12 },
      ...rows(108, 14, t, [['DATE', 'DESCRIPTION', 'AMOUNT'], ['01/03', 'Card Purchase 01/02 Blue Door Books', '84.77']]),
      { x: 40, y: 136, text: 'Total ATM & Debit Card Withdrawals' }, { x: 560, y: 136, text: '$138.97', right: true },
      { x: 40, y: 170, text: 'ELECTRONIC WITHDRAWALS', size: 12 },
      ...rows(188, 14, t, [['DATE', 'DESCRIPTION', 'AMOUNT'], ['01/02', 'Oakwood Property Rent', '$800.00']]),
      { x: 40, y: 216, text: 'Total Electronic Withdrawals' }, { x: 560, y: 216, text: '$800.00', right: true },
      { x: 40, y: 260, text: 'Overdraft protection was charged 3 times at $12.00 each on a linked line.' },
    ],
  ]
}

/** Stacked headings, separate columns for each direction, a running balance and checks listed twice. */
export const columns: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Savings & Trust', size: 14 },
  { x: 40, y: 60, text: 'Statement period: 03/01/2025 - 03/31/2025' },
  { x: 40, y: 74, text: 'Checking account number: 555000222' },
  { x: 340, y: 100, text: 'Check' }, { x: 440, y: 100, text: 'Deposits/', right: true }, { x: 510, y: 100, text: 'Withdrawals/', right: true }, { x: 575, y: 100, text: 'Ending daily', right: true },
  { x: 40, y: 111, text: 'Date' }, { x: 340, y: 111, text: 'Number' }, { x: 90, y: 111, text: 'Description' }, { x: 440, y: 111, text: 'Additions', right: true }, { x: 510, y: 111, text: 'Subtractions', right: true }, { x: 575, y: 111, text: 'balance', right: true },
  ...rows(126, 14, ['40', '90', '340', '>440', '>510', '>575'], [
    ['3/1', 'Beginning balance on 3/1', '', '', '', '1,000.00'],
    ['3/3', 'Refund Harbor Utilities', '', '20.00', '', ''],
    ['3/3', 'Purchase Tea Room 7', '', '', '12.50', '1,007.50'],
    ['3/10', 'Check', '1021', '', '100.00', '907.50'],
    ['3/28', 'Payroll Fabrikam', '', '500.00', '', '1,407.50'],
    ['', 'Ending balance on 3/31', '', '', '', '1,407.50'],
  ]),
  { x: 40, y: 240, text: 'Checks paid', size: 12 },
  ...rows(256, 14, ['40', '100', '>220', '300', '360', '>480'], [['Number', 'Date', 'Amount', 'Number', 'Date', 'Amount'], ['1021', '3/10', '100.00', '', '', '']]),
]]

/** Two dates per line, charges printed as plain amounts, credits with a minus, a refund among purchases. */
export const card: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Rewards Credit Card', size: 14 },
  { x: 40, y: 58, text: 'Account number ending in 4321' },
  { x: 340, y: 58, text: 'Opening/Closing Date 12/16/24 - 01/15/25' },
  ...rows(90, 14, ['40', '>250', '340', '>560'], [
    ['Previous Balance', '$500.00', 'Payment Due Date', '02/10/25'], ['Payment, Credits', '-$515.00', 'Minimum Payment Due', '$35.00'],
    ['Purchases', '+$140.10', 'Credit Limit', '$10,000.00'], ['New Balance', '$125.10', 'Available Credit', '$9,874.90'],
  ]),
  ...rows(180, 14, ['40', '100', '160', '>560'], [['Trans Date', 'Post Date', 'Description', 'Amount'], ['', '', '', '']]),
  { x: 40, y: 198, text: 'PAYMENTS AND OTHER CREDITS', size: 10 },
  ...rows(212, 14, ['40', '100', '160', '>560'], [['01/02', '01/03', 'Payment Thank You', '-500.00']]),
  { x: 40, y: 234, text: 'PURCHASES', size: 10 },
  ...rows(248, 14, ['40', '100', '160', '>560'], [
    ['12/29', '12/30', 'Lantern Bistro Portland OR', '40.10'], ['01/05', '01/06', 'Trail Outfitters', '100.00'], ['01/08', '01/09', 'Trail Outfitters return', '-15.00'],
  ]),
]]

/** Stacked holdings headings, long names, unknown cost basis, activity with quantities, and a cash check. */
export const brokerage: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Investments Brokerage Statement', size: 14 },
  { x: 40, y: 58, text: 'Account number: Z12-345678' },
  { x: 340, y: 58, text: 'March 1, 2025 - March 31, 2025' },
  ...rows(84, 14, ['40', '>300'], [['Beginning account value', '$24,000.00'], ['Ending account value', '$25,250.75'], ['Beginning cash balance', '$2,000.00'], ['Ending cash balance', '$1,130.50']]),
  { x: 40, y: 160, text: 'Holdings', size: 12 },
  { x: 330, y: 176, text: 'Price', right: true }, { x: 410, y: 176, text: 'Market', right: true }, { x: 490, y: 176, text: 'Cost', right: true }, { x: 565, y: 176, text: 'Unrealized', right: true },
  { x: 40, y: 187, text: 'Symbol' }, { x: 90, y: 187, text: 'Description' }, { x: 265, y: 187, text: 'Quantity', right: true }, { x: 330, y: 187, text: 'per share', right: true }, { x: 410, y: 187, text: 'value', right: true }, { x: 490, y: 187, text: 'basis', right: true }, { x: 565, y: 187, text: 'gain/loss', right: true },
  ...rows(202, 14, ['40', '90', '>265', '>330', '>410', '>490', '>565'], [
    ['EXTM', 'Example Total Market 500', '100.1234', '200.5000', '$20,074.74', '$15,000.00', '$5,074.74'],
  ]),
  { x: 90, y: 212, text: 'Index Fund Admiral Shares' },
  ...rows(230, 14, ['40', '90', '>265', '>330', '>410', '>490', '>565'], [
    ['ACME', 'Acme Widgets Inc', '30', '134.8503', '$4,045.51', 'N/A', 'N/A'], ['', 'Cash', '', '', '$1,130.50', '', ''], ['', 'Total holdings', '', '', '$25,250.75', '', ''],
  ]),
  { x: 40, y: 300, text: 'Account activity', size: 12 },
  ...rows(316, 14, ['40', '100', '190', '340', '>420', '>490', '>565'], [
    ['Date', 'Transaction', 'Description', 'Symbol', 'Quantity', 'Price', 'Amount'],
    ['03/04', 'Bought', 'Acme Widgets Inc', 'ACME', '10', '$130.00', '-$1,300.00'],
    ['03/14', 'Dividend', 'Example Total Market', 'EXTM', '', '', '80.50'],
    ['03/20', 'Sold', 'Beta Mining Co', 'BETA', '-5', '70.00', '350.00'],
  ]),
]]

/** Period and year-to-date columns, contribution sources, vesting, a fee, performance and a fund with no units. */
export const retirement: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Industries 401(k) Plan', size: 14 },
  { x: 40, y: 58, text: 'Participant statement for the quarter January 1, 2025 to March 31, 2025' },
  { x: 40, y: 72, text: 'Plan number: 998877' },
  { x: 40, y: 100, text: 'Account summary' }, { x: 420, y: 100, text: 'This period', right: true }, { x: 540, y: 100, text: 'Year to date', right: true },
  ...rows(116, 14, ['40', '>420', '>540'], [
    ['Beginning balance', '$40,000.00', '$39,000.00'], ['Employee pre-tax contributions', '1,500.00', '2,000.00'], ['Roth contributions', '300.00', '300.00'],
    ['Employer match', '750.00', '900.00'], ['Total contributions', '2,550.00', '3,200.00'], ['Administrative fees', '-12.50', '-12.50'], ['Change in market value', '-537.50', '-187.50'], ['Ending balance', '$42,000.00', '$42,000.00'],
    ['Vested balance', '$41,250.00', '$41,250.00'],
  ]),
  { x: 40, y: 260, text: 'Your personal rate of return' }, { x: 420, y: 260, text: '-1.28%', right: true },
  { x: 40, y: 300, text: 'Your investments', size: 12 },
  ...rows(316, 14, ['40', '>300', '>400', '>520'], [
    ['Fund', 'Units', 'Unit price', 'Ending balance'], ['Example Target 2050 Fund', '1,500.250', '25.1291', '$37,699.93'], ['Stable Value Option', '', '', '$4,300.07'], ['Total', '', '', '$42,000.00'],
  ]),
]]

/** Day first, one date for several lines, monospaced. */
export const british: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Building Society Current Account', size: 14 },
  { x: 40, y: 58, text: 'Statement 28 December 2024 to 27 January 2025' },
  { x: 40, y: 72, text: 'Account number 11223344   Sort code 00-00-00' },
  ...[
    'Date    Description                      Paid out      Paid in      Balance',
    '        Balance brought forward                                      100.00',
    '30 Dec  Card payment Cobble Cafe             4.50',
    '        Direct debit Marsh Water            25.50                     70.00',
    '03 Jan  Salary Tailspin                                 900.00       970.00',
    '        Balance carried forward                                      970.00',
  ].map((text, i) => ({ x: 40, y: 110 + i * 14, text, mono: true, size: 8 })),
]]

/** Two accounts in one file, and a savings account that owes nothing to the first. */
export const combined: Sheet[] = [[
  { x: 40, y: 40, text: 'Example Credit Union', size: 14 },
  { x: 40, y: 58, text: 'Statement period 05/01/2025 through 05/31/2025' },
  { x: 40, y: 90, text: 'Everyday Checking', size: 12 }, { x: 40, y: 104, text: 'Account number: xxxx1111' },
  ...rows(124, 14, ['40', '100', '>480', '>560'], [
    ['Date', 'Description', 'Amount', 'Balance'], ['', 'Beginning balance', '', '200.00'], ['05/06', 'Transfer to savings', '-50.00', '150.00'], ['05/13', 'Mobile deposit', '75.00', '225.00'], ['', 'Ending balance', '', '225.00'],
  ]),
  { x: 40, y: 220, text: 'Rainy Day Savings', size: 12 }, { x: 40, y: 234, text: 'Account number: xxxx2222' },
  ...rows(254, 14, ['40', '100', '>480', '>560'], [
    ['Date', 'Description', 'Amount', 'Balance'], ['', 'Beginning balance', '', '900.00'], ['05/06', 'Transfer from checking', '50.00', '950.00'], ['', 'Ending balance', '', '950.00'],
  ]),
]]

export const invoice: Sheet[] = [[
  { x: 40, y: 40, text: 'INVOICE 2041', size: 16 }, { x: 40, y: 60, text: 'Contoso Garden Design' },
  ...rows(100, 14, ['40', '110', '>560'], [['Date', 'Description', 'Amount'], ['05/02/2025', 'Hedge trimming', '$120.00'], ['05/09/2025', 'Lawn care', '$80.00'], ['', 'Total due', '$200.00']]),
]]

/** Lines written as "x|text ; >right|text". */
const sheet = (...lines: string[]): Sheet[] => [lines.flatMap((line, i) => line.split(' ; ').filter(Boolean).map((part) => {
  const [x, text] = part.split('|')
  return { x: Number(x.replace('>', '')), y: 40 + i * 13, text, right: x.startsWith('>') }
}))]

/** Column headings that name the section, a category column, footnote marks and a sum printed with "=". */
export const cardVariant = sheet(
  '40|Example Visa card ; 300|Account ending in 5555', '40|Open to Close Date: 12/16/2024 - 01/15/2025', '40|Previous Balance ; >250|$20.00', '40|New Balance ; >250|= $45.00', '',
  '40|DATE ; 100|PAYMENTS AND CREDITS ; >560|AMOUNT', '40|01/02/25* ; 100|INTERNET PAYMENT - THANK YOU ; >560|-$20.00 §', '',
  '40|TRANS. ; 440|MERCHANT', '40|DATE ; 100|PURCHASES ; 440|CATEGORY ; >560|AMOUNT', '40|12/20/24 ; 100|CITY CINEMA ; 440|Entertainment ; >560|$45.00',
  '40|Total fees charged in 2024 ; >560|$39.00',
)

/** Only the title says "credit": one column of amounts, no headings above the rows. */
export const plainCard = (title = 'Credit Card Statement', minus = 'in', balances = true) => {
  const amount = (n: string, spent: boolean) => (spent === (minus === 'out') ? `-${n}` : n)
  return sheet(
    `40|${title}`, '40|Example Card Services ; 300|Account number ending in 7788', '40|Statement period 05/01/2025 - 05/31/2025',
    ...(balances ? ['40|Previous Balance ; >300|$200.00', '40|New Balance ; >300|$96.45'] : []), '40|Minimum Payment Due ; >300|$25.00', '40|Credit Limit ; >300|$5,000.00', '',
    '40|Date ; 120|Description ; >500|Amount', `40|05/03/2025 ; 120|GREEN GROCER ; >500|${amount('54.20', true)}`, `40|05/09/2025 ; 120|CITY FUEL ; >500|${amount('42.25', true)}`,
    `40|05/15/2025 ; 120|PAYMENT THANK YOU ; >500|${amount('150.00', false)}`, `40|05/20/2025 ; 120|REFUND SHOE STORE ; >500|${amount('50.00', false)}`,
  )
}

/** Newest first, with decimal commas and dotted dates. */
export const european = sheet(
  '40|Example Bank Current Account', '40|Statement 01.03.2025 - 31.03.2025 ; 300|Account No. 99887766', '40|Opening balance ; >300|1.000,00', '40|Closing balance ; >300|2.350,50', '',
  '40|Date ; 100|Description ; >480|Amount ; >560|Balance', '40|25.03.2025 ; 100|Salary ; >480|2.100,50 ; >560|2.350,50', '40|05.03.2025 ; 100|Rent ; >480|-750,00 ; >560|250,00',
)

/** Start and end figures side by side, dated payroll contributions and a vested percentage. */
export const planDetail = (start = '12/31/2024', end = '03/31/2025') => sheet(
  '40|Example Corp 401(k) plan', '40|Statement Period: 01/01/2025 to 03/31/2025 ; 400|Participant number: 445566', '40|Beginning Balance ; >300|$10,000.00', '40|Employee Contributions ; >300|$600.00',
  '40|Employer Contributions ; >300|$300.00', '40|Change in Market Value ; >300|$100.00', '40|Ending Balance ; >300|$11,000.00', '40|Vested ; >300|97.5%', '40|Market Value of Your Account',
  '200|Shares as of ; 270|Shares as of ; 340|Price as of ; 410|Price as of ; 470|Value as of ; 545|Value as of',
  `40|Investment ; 200|${start} ; 270|${end} ; 340|${start} ; 410|${end} ; 470|${start} ; 545|${end}`,
  '40|Example Index Pool ; 200|100.000 ; 270|110.000 ; 340|$100.00 ; 410|$100.00 ; 470|$10,000.00 ; 545|$11,000.00', '40|Account Totals ; 470|$10,000.00 ; 545|$11,000.00', '',
  '40|Pay date ; 120|Source ; >300|Amount', '40|01/15/2025 ; 120|Pre-tax deferral ; >300|$600.00', '40|01/15/2025 ; 120|Company match ; >300|$300.00',
)
