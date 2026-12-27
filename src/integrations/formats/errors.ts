import type { Inspection } from './types'

export type ImportErrorCode =
  | 'empty' | 'too-large' | 'too-many-rows' | 'timeout' | 'cancelled' | 'unsupported' | 'encrypted' | 'malformed' | 'needs-mapping'

/** A problem with the whole file. Problems with single rows go to `SourceBatch.errors` instead. */
export class ImportError extends Error {
  override readonly name = 'ImportError'
  /** `inspection` comes with 'needs-mapping' and holds everything the mapping screen needs. */
  constructor(readonly code: ImportErrorCode, message: string, readonly inspection?: Inspection) { super(message) }
}

export interface Limits {
  /** Text formats, in bytes. */
  textBytes: number
  /** Workbooks, in bytes, as uploaded. */
  sheetBytes: number
  /** Workbooks, in bytes, after decompression. */
  unzippedBytes: number
  rows: number
  columns: number
  /** Cells of a table, or the lines, elements or objects other formats are made of. Limits memory, which rows alone do not. */
  cells: number
  milliseconds: number
}

const MB = 1024 * 1024
export const LIMITS: Limits = {
  textBytes: 50 * MB, sheetBytes: 25 * MB, unzippedBytes: 300 * MB, rows: 250_000, columns: 300, cells: 4_000_000, milliseconds: 120_000,
}

export const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new ImportError('cancelled', 'The import was cancelled.')
}

const n = (value: number) => value.toLocaleString('en-US')
export const checkBytes = (size: number, max: number) => {
  if (!size) throw new ImportError('empty', 'The file is empty.')
  if (size > max) throw new ImportError('too-large', `The file is larger than ${n(Math.floor(max / MB) || 1)} MB. Export a shorter date range and try again.`)
}
export const checkCells = (cells: number, max: number) => {
  if (cells > max) throw new ImportError('too-large', `The file has more than ${n(max)} separate values. Export a shorter date range and try again.`)
}
export const checkRows = (rows: number, max: number) => {
  if (rows > max) throw new ImportError('too-many-rows', `The file has more than ${n(max)} rows. Export a shorter date range and try again.`)
}

