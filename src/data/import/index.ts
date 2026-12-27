import { parseCsvImport } from './csv'
import type { CsvMapping } from './csv'
import { parseOfx } from './ofx'
import { detectFormat } from './prepare'
import { parseQif } from './qif'
import type { DateOrder, ParsedImport } from './shared'

export { analyzeCsv, csvToDrafts, detectDelimiter, parseCsv, parseCsvImport } from './csv'
export type { CsvAnalysis, CsvMapping, CsvTable } from './csv'
export { parseOfx } from './ofx'
export type { OfxImport } from './ofx'
export { parseQif } from './qif'
export { assignImportIds, createCategorizer, detectFormat, findDuplicates, normalizePayee, prepareImport, toTransactions } from './prepare'
export type { CategoryMatch, CategorySource, ConvertOptions, DuplicateResult, ImportRow } from './prepare'
export type { DateOrder, DraftSplit, DraftTransaction, ImportFormat, ParsedImport, RowError } from './shared'

/** Bank files are often UTF-16 or Windows-1252 rather than UTF-8. */
export const decodeFile = (bytes: ArrayBuffer | Uint8Array): string => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    return new TextDecoder('windows-1252').decode(b)
  }
}

export interface ParseOptions {
  csvMapping?: CsvMapping
  /** Overrides detection for QIF. For CSV, set it on the mapping. */
  dateOrder?: DateOrder
  /** Used when the file does not settle it, for example from the user's locale. */
  fallbackDateOrder?: 'mdy' | 'dmy'
}

/** Detects the format from the content, then the file name. Never throws for bad rows. */
export const parseImportFile = (name: string, text: string, options: ParseOptions = {}): ParsedImport => {
  const format = detectFormat(name, text)
  if (format === 'ofx') return parseOfx(text)
  if (format === 'qif') return parseQif(text, options)
  return parseCsvImport(text, { mapping: options.csvMapping, fallbackDateOrder: options.fallbackDateOrder })
}
