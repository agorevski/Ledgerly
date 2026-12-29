import type { Inspection } from '../formats/types'

export type ImportErrorCode =
  | 'empty' | 'too-large' | 'too-many-rows' | 'timeout' | 'cancelled' | 'unsupported' | 'encrypted' | 'malformed' | 'needs-mapping'
  | 'not-pdf' | 'corrupt' | 'password-required' | 'password-incorrect' | 'too-many-pages' | 'tools-unavailable'

/** A problem with the whole file, whatever reads it. Problems with single rows go to `SourceBatch.errors` instead. `message` is written for the user. */
export class ImportError extends Error {
  override readonly name = 'ImportError'
  /** `inspection` comes with 'needs-mapping' and holds everything the mapping screen needs. */
  constructor(readonly code: ImportErrorCode, message: string, readonly inspection?: Inspection) { super(message) }
}

/** Whether the bytes are a PDF document, whatever the file is called. */
export const isPdf = (bytes: Uint8Array) => {
  let head = ''
  for (const x of bytes.subarray(0, 1024)) head += String.fromCharCode(x)
  return head.includes('%PDF-')
}
