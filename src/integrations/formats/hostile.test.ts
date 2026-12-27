import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'
import * as XLSX from 'xlsx'
import type { ImportError } from './errors'
import { readImport } from './read'

const MB = 1024 * 1024
interface Outcome { rows?: number; code?: string; ms: number; peak: number; start: number }
/** Reads the file in a process of its own with 1 GB of heap, so that a regression cannot take the machine down. */
const measure = (name: string, bytes: Uint8Array) => new Promise<Outcome>((resolve, reject) => {
  const child = spawn(process.execPath, ['--max-old-space-size=1024', fileURLToPath(new URL('./measure.mjs', import.meta.url)), name], { timeout: 60_000, killSignal: 'SIGKILL' })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stdin.on('error', () => undefined)
  child.on('error', reject)
  child.on('close', (code, signal) => { if (out) resolve(JSON.parse(out) as Outcome); else reject(new Error(`The reader died: ${code ?? signal}`)) })
  child.stdin.end(bytes)
})

const zip = (files: Record<string, string>) => {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text)
    const packed = deflateRawSync(body)
    const head = Buffer.alloc(26)
    head.writeUInt16LE(20, 0); head.writeUInt16LE(8, 4); head.writeUInt32LE(crc32(body), 10); head.writeUInt32LE(packed.length, 14); head.writeUInt32LE(body.length, 18); head.writeUInt16LE(name.length, 22)
    const offset = Buffer.alloc(14)
    offset.writeUInt32LE(at, 10)
    local.push(Buffer.from('PK\x03\x04'), head, Buffer.from(name), packed)
    central.push(Buffer.from('PK\x01\x02\x14\x00'), head, offset, Buffer.from(name))
    at += 30 + name.length + packed.length
  }
  const list = Buffer.concat(central)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(Object.keys(files).length, 4); end.writeUInt16LE(Object.keys(files).length, 6); end.writeUInt32LE(list.length, 8); end.writeUInt32LE(at, 12)
  return new Uint8Array(Buffer.concat([...local, list, Buffer.from('PK\x05\x06'), end]))
}
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006'
const cell = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`
const line = (r: number, more = '') => `<row r="${r}">${cell(`A${r}`, '2026-01-13')}${cell(`B${r}`, 'Shop')}<c r="C${r}"><v>-1.5</v></c>${more}</row>`
const book = (rows: string, { before = '', after = '', shared = '' } = {}) => zip({
  '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types">${[['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['sharedStrings', 'sharedStrings']].map(([p, t]) => `<Override PartName="/xl/${p}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`).join('')}</Types>`,
  '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `<workbook ${MAIN} xmlns:r="${OFFICE}"><sheets><sheet name="Data" sheetId="1" r:id="r1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="${OFFICE}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  'xl/worksheets/sheet1.xml': `<worksheet ${MAIN}>${before}<sheetData><row r="1">${cell('A1', 'Date')}${cell('B1', 'Description')}${cell('C1', 'Amount')}</row>${rows}</sheetData>${after}</worksheet>`,
  'xl/sharedStrings.xml': `<sst ${MAIN}>${shared}</sst>`,
})
const lines = (n: number, more: (r: number) => string = () => '') => Array.from({ length: n }, (_, i) => line(i + 2, more(i + 2))).join('')
/** The library writes no more than 256 columns, so the column of the last cell is changed afterwards. */
const wideXls = () => {
  const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: 6000 }, () => [1, ...Array<undefined>(254), 2]))
  const bytes = Buffer.from(XLSX.write({ SheetNames: ['Data'], Sheets: { Data: sheet } }, { type: 'array', bookType: 'biff8' }) as ArrayBuffer)
  const column = Buffer.from([255, 0])
  for (let i = bytes.indexOf(column); i >= 0; i = bytes.indexOf(column, i + 2)) if ((bytes[i - 6] === 0x03 || bytes[i - 6] === 0x7e) && bytes[i - 5] === 2) bytes.writeUInt16LE(5999, i)
  return new Uint8Array(bytes)
}

describe('memory of hostile files', () => {
  test.concurrent.each<[string, string, () => Uint8Array, string]>([
    ['one cell in column 6,000 of 64,000 rows', 'a.xlsx', () => book(lines(64_000, (r) => cell(`HVT${r}`, 'x'))), 'malformed'],
    ['the same in an older workbook', 'a.xls', wideXls, 'malformed'],
    ['a link over the whole sheet', 'a.xlsx', () => book(line(2), { after: '<hyperlinks><hyperlink ref="A1:XFD1048576" location="x"/></hyperlinks>' }), 'too-large'],
    ['one long text shared by many cells', 'a.xlsx', () => book(lines(20_000, (r) => `<c r="D${r}" t="s"><v>0</v></c>`), { shared: `<si><t>${'a'.repeat(32_000)}</t></si>` }), 'too-large'],
    ['one shared text of 200 MB', 'a.xlsx', () => book(line(2), { shared: `<si><t>${'a'.repeat(200e6)}</t></si>` }), 'too-large'],
    ['3 million merged ranges', 'a.xlsx', () => book(line(2), { after: `<mergeCells>${'<mergeCell ref="A1:XFD9"/>'.repeat(3e6)}</mergeCells>` }), 'too-large'],
    ['50 MB of delimiters', 'a.csv', () => new TextEncoder().encode('Date,Description,Amount\n' + ','.repeat(50 * MB - 100)), 'too-large'],
    ['50 MB of empty OFX elements', 'a.ofx', () => new TextEncoder().encode('OFXHEADER:100\n<OFX>' + '<A>1'.repeat(12e6)), 'too-large'],
    ['47 MB of empty JSON records', 'a.json', () => new TextEncoder().encode(`{"format":"ledgerly-import","version":1,"accounts":[${'{},'.repeat(16e6)}{}]}`), 'too-large'],
  ])('%s', async (_, name, make, code) => {
    const r = await measure(name, make())
    expect(r.code).toBe(code)
    expect(r.peak).toBeLessThan(800)
  }, 90_000)
})

describe('limits of workbooks', () => {
  const failure = (bytes: Uint8Array, limits = {}) => readImport({ name: 'a.xlsx', bytes }, { limits }).then(() => 'no failure', (e: ImportError) => e.code)

  test('a sheet that only claims to be large is read, and stray empty cells far to the right are ignored', async () => {
    const b = await readImport({ name: 'a.xlsx', bytes: book(lines(2, (r) => cell(`HVT${r}`, ' ')), { before: '<dimension ref="A1:XFD1048576"/>', after: '<mergeCells><mergeCell ref="A2:XFD1048576"/></mergeCells>' }) })
    expect(b.transactions.map((t) => t.amount)).toEqual([-150, -150])
  })
  test('cells and text are limited in total', async () => {
    expect(await failure(book(lines(20)), { cells: 50 })).toBe('too-large')
    expect(await failure(book(lines(20)), { textBytes: 200 })).toBe('too-large')
    expect(await failure(book(lines(20)), { cells: 63 })).toBe('no failure')
  })
  test('rows beyond the end of any sheet and binary workbooks are refused', async () => {
    expect(await failure(book('<row r="2"><c r="A2000000000"><v>1</v></c></row>'))).toBe('malformed')
    expect(await failure(zip({ 'xl/workbook.bin': 'x' }))).toBe('unsupported')
  })
  test('a file that names an account in every row is refused', async () => {
    const text = 'Date,Description,Amount,Account Number\n' + Array.from({ length: 1001 }, (_, i) => `2026-01-13,A,-1,${10_000 + i}\n`).join('')
    await expect(readImport({ name: 'a.csv', bytes: new TextEncoder().encode(text) })).rejects.toMatchObject({ code: 'malformed' })
  })
})
