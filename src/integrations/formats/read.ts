import { isPdf } from '../core/errors'
import { analyzeTable } from './analyze'
import { AMBIGUOUS_DATES } from './dates'
import type { TableAnalysis } from './analyze'
import { applyMapping } from './apply'
import { checkBytes, ImportError, LIMITS, throwIfAborted } from './errors'
import type { Limits } from './errors'
import { isOfx, readOfx } from './ofx'
import { institutionIn, presetById } from './presets'
import { isQif, readQif } from './qif'
import { csvTable } from './table'
import type { Table } from './table'
import { decodeText } from './text'
import type { DecodedText } from './text'
import type { DataCategory, FileBatch, FileFormat, Finding, Inspection, ReadOptions } from './types'

export interface ImportFile { name: string; bytes: Uint8Array }

type Source =
  | { format: Finding<FileFormat>; kind: 'sheet'; content: Uint8Array | string }
  | { format: Finding<FileFormat>; kind: 'text'; decoded: DecodedText }
  | { format: Finding<FileFormat>; kind: 'pdf' }

const ascii = (b: Uint8Array, n: number) => { let s = ''; for (const x of b.subarray(0, n)) s += String.fromCharCode(x); return s }

/** The content decides. File names are only used when the content fits several formats. */
export const detectFile = (file: ImportFile, options: ReadOptions, limits: Limits): Source => {
  const { bytes } = file
  const head = ascii(bytes, 8)
  const extension = file.name.toLowerCase().split('.').pop() ?? ''
  const finding = (value: FileFormat, reason: string, confidence = 1): Finding<FileFormat> => ({ value, confidence, reason })
  checkBytes(bytes.length, Math.max(limits.textBytes, limits.sheetBytes))
  if (isPdf(bytes)) return { kind: 'pdf', format: finding('pdf', 'The content is a PDF document.') }
  if (head.startsWith('PK\x03\x04')) {
    checkBytes(bytes.length, limits.sheetBytes)
    return { kind: 'sheet', content: bytes, format: finding('xlsx', 'The content is an Excel workbook.') }
  }
  if (head.startsWith('\xd0\xcf\x11\xe0')) {
    checkBytes(bytes.length, limits.sheetBytes)
    return { kind: 'sheet', content: bytes, format: finding('xls', 'The content is an older Excel workbook.') }
  }
  checkBytes(bytes.length, limits.textBytes)
  const decoded = decodeText(bytes, options.encoding)
  const start = decoded.text.slice(0, 4000)
  const text = (value: FileFormat, reason: string, confidence = 1): Source => ({ kind: 'text', decoded, format: finding(value, reason, confidence) })
  if (!decoded.text.trim()) throw new ImportError('empty', 'The file is empty.')
  if (isOfx(start)) {
    const qfx = extension === 'qfx' || /<INTU\.BID>/i.test(decoded.text.slice(0, 20_000))
    return text(qfx ? 'qfx' : 'ofx', qfx ? 'The content is OFX with Quicken details.' : 'The content is OFX.')
  }
  if (isQif(start)) return text('qif', 'The content starts with a QIF section.')
  if (/^\s*[{[]/.test(start.replace(/^\uFEFF/, '')) && (extension === 'json' || /^\s*\{\s*"/.test(start.replace(/^\uFEFF/, '')))) return text('json', 'The content is JSON.')
  // Several banks name an HTML or XML table .xls.
  if (/^\s*(<\?xml[^>]*>\s*)?(<\?mso-application[^>]*>\s*)?<Workbook\b/i.test(start.replace(/^\uFEFF/, '')) || /^\s*<(!doctype html|html|table|head|meta|body)\b/i.test(start.replace(/^\uFEFF/, ''))) {
    checkBytes(bytes.length, limits.sheetBytes)
    if (!/<(table|Workbook)\b/i.test(decoded.text)) throw new ImportError('unsupported', 'This is a web page without a table. The download may have failed or the session may have expired.')
    return { kind: 'sheet', content: decoded.text, format: finding('xls', 'The content is a table saved for Excel.', 0.9) }
  }
  if (extension === 'ofx' || extension === 'qfx' || extension === 'qif' || extension === 'xlsx' || extension === 'pdf')
    throw new ImportError('malformed', `The file is named .${extension} but its content is something else. Download it again.`)
  return text('csv', extension === 'csv' || extension === 'tsv' ? 'The content is a table of text.' : 'The content is text, so a table was assumed.', extension === 'csv' || extension === 'tsv' ? 1 : 0.7)
}

const loadTable = async (source: Exclude<Source, { kind: 'pdf' }>, options: ReadOptions, limits: Limits): Promise<Table> => {
  if (source.kind === 'text') return { ...csvTable(source.decoded.text, limits, options.delimiter), encoding: source.decoded.encoding }
  const { readSheet } = await import('./sheet')
  return readSheet(source.content, limits, options.sheet)
}

const ORDER: DataCategory[] = ['activity', 'holdings', 'transactions', 'retirement', 'balances']
const REASONS: Record<DataCategory, string> = {
  activity: 'It contains investment activity.', holdings: 'It contains positions.', transactions: 'It contains bank transactions.', retirement: 'It contains retirement plan data.', balances: 'It contains balances.',
}
const contentsOf = (b: FileBatch): DataCategory[] => ORDER.filter((c) =>
  c === 'activity' ? b.activities.length : c === 'holdings' ? b.holdings.length : c === 'transactions' ? b.transactions.length : c === 'balances' ? b.balances.length
    : b.retirement.length || b.activities.some((a) => a.contribution))

const describeTable = (source: Exclude<Source, { kind: 'pdf' }>, table: Table, a: TableAnalysis): Inspection => {
  const body = table.rows.slice(...a.range)
  const step = Math.max(1, Math.floor(body.length / 20))
  return {
    format: source.format, category: a.category, contains: [a.category.value], issues: a.issues, ready: !a.issues.some((i) => i.blocking), mapping: a.mapping, signature: a.signature,
    ...(a.institution ? { institution: a.institution } : {}), ...(a.template ? { template: { id: a.template.id, name: a.template.name } } : {}), ...(a.preset ? { preset: a.preset } : {}),
    table: {
      headers: a.headers, rowCount: body.length, preamble: a.preamble, unknownActions: a.unknownActions, section: a.section,
      sample: body.length <= 20 ? body : [...body.slice(0, 10), ...body.slice(10).filter((_, i) => i % step === 0).slice(0, 10)],
      sections: a.sections.map((s, index) => ({ index, line: table.lines[s.headerRow], title: s.titles.filter(Boolean).slice(0, 6).join(', '), rows: s.end - s.headerRow - 1 })),
      ...(table.delimiter ? { delimiter: table.delimiter } : {}), ...(table.encoding ? { encoding: table.encoding } : {}), ...(table.sheets ? { sheets: table.sheets, sheet: table.sheet } : {}),
    },
  }
}

/** Each account becomes a question to the user, so thousands mean that the wrong column was read. */
const checkAccounts = (batch: FileBatch) => {
  if (batch.accounts.length > 1000) throw new ImportError('malformed', 'The file names more than 1,000 accounts. Check which column holds the account.')
  return batch
}

const PDF_MESSAGE = 'PDF statements are read by the statement reader.'
export type Progress = (step: 'detecting' | 'reading' | 'mapping') => void

const process = async (file: ImportFile, options: ReadOptions, signal: AbortSignal | undefined, progress: Progress, apply: boolean): Promise<{ inspection: Inspection; batch?: FileBatch }> => {
  const limits = { ...LIMITS, ...options.limits }
  // Lets a cancel request in between the steps when this runs on the page.
  const pause = async (step: Parameters<Progress>[0]) => { progress(step); await new Promise((r) => setTimeout(r)); throwIfAborted(signal) }
  throwIfAborted(signal)
  await pause('detecting')
  const source = detectFile(file, options, limits)
  if (source.kind === 'pdf') {
    if (apply) throw new ImportError('unsupported', PDF_MESSAGE)
    return { inspection: { format: source.format, contains: [], issues: [], ready: true } }
  }
  await pause('reading')
  const format = source.format.value
  if (source.kind === 'text' && format !== 'csv') {
    const { text } = source.decoded
    const batch = format === 'qif' ? readQif(text, file.name, limits, options) : format === 'json' ? (await import('./json')).readJson(text, file.name, limits) : readOfx(text, file.name, limits)
    throwIfAborted(signal)
    checkAccounts(batch)
    const contains = contentsOf(batch)
    const stated = batch.accounts.find((x) => x.institution)?.institution
    const known = presetById(options.presetId)
    const named = institutionIn(stated?.name ?? '') ?? institutionIn(file.name)
    const institution: Inspection['institution'] = known && known.kind !== 'other' ? { value: { name: known.name, kind: known.kind, presetId: known.id }, confidence: 1, reason: 'You chose this institution.' }
      : stated ? { value: { ...stated, ...(named ? { presetId: named.id } : {}) }, confidence: 0.95, reason: 'The file names the institution.' }
      : named ? { value: { name: named.name, kind: named.kind, presetId: named.id }, confidence: 0.7, reason: 'The file name mentions it.' } : undefined
    const issues: Inspection['issues'] = format === 'qif' && batch.warnings.includes(AMBIGUOUS_DATES)
      ? [{ code: 'date-order', message: 'The dates could be read as month first or day first. Check the order.', blocking: false }] : []
    if (source.decoded.confidence < 1) batch.warnings.push(source.decoded.reason)
    return {
      batch, inspection: {
        format: source.format, contains, issues, ready: true, ...(contains.length ? { category: { value: contains[0], confidence: 0.95, reason: REASONS[contains[0]] } } : {}), ...(institution ? { institution } : {}),
      },
    }
  }
  const table = await loadTable(source, options, limits)
  if (source.kind === 'text' && source.decoded.confidence < 1) table.notes.push(source.decoded.reason)
  await pause('mapping')
  const analysis = analyzeTable(table, file.name, options)
  const inspection = describeTable(source, table, analysis)
  if (!apply) return { inspection }
  if (!inspection.ready) throw new ImportError('needs-mapping', inspection.issues.filter((i) => i.blocking).map((i) => i.message).join(' '), inspection)
  const found = analysis.institution?.value
  const institution = found && { id: found.presetId ?? found.name, name: found.name, kind: found.kind }
  const hint = analysis.account
  const batch = applyMapping(table, analysis.mapping, {
    file: file.name, ...(institution ? { institution } : {}), ...(analysis.accountKind ? { accountKind: analysis.accountKind } : {}),
    ...(options.account ? { account: options.account } : hint ? { account: { externalId: `${institution?.id ?? 'file'}:${hint.number}`, name: `${institution?.name ?? 'Account'} ••${hint.mask}`, mask: hint.mask } } : {}),
  })
  checkAccounts(batch)
  for (const issue of analysis.issues) if (issue.code !== 'actions') batch.warnings.push(issue.message)
  return { inspection, batch }
}

/** Says what a file is and proposes a mapping, without producing records. */
export const inspectFile = async (file: ImportFile, options: ReadOptions = {}, signal?: AbortSignal, progress: Progress = () => undefined): Promise<Inspection> =>
  (await process(file, options, signal, progress, false)).inspection

/** Throws ImportError 'needs-mapping' with an inspection when the user has to decide something first. */
export const readImport = async (file: ImportFile, options: ReadOptions = {}, signal?: AbortSignal, progress: Progress = () => undefined): Promise<FileBatch> =>
  (await process(file, options, signal, progress, true)).batch!
