import type { Capability, IntegrationProvider, SourceBatch } from '../../core/types'
import { inspectInWorker, readInWorker } from '../../formats'
import type { ImportFile, Inspection, JobOptions, ReadOptions } from '../../formats'
import type { PdfImportOptions } from '../../pdf/types'

export interface ManualReadOptions extends JobOptions {
  read?: ReadOptions
  pdf?: Pick<PdfImportOptions, 'password' | 'onProgress' | 'ocr' | 'limits'>
}

export interface ManualImportProvider extends IntegrationProvider {
  /** What a file is, how sure that is, and the proposed column mapping. Run this before `readFile`. */
  inspect(file: ImportFile, options?: ManualReadOptions): Promise<Inspection>
  /** For a PDF, `batch.review` holds the reader's PdfReview. */
  readFile(file: ImportFile, options?: unknown): Promise<SourceBatch>
}

const capabilities: ReadonlySet<Capability> = new Set<Capability>(['files', 'accounts', 'transactions', 'pending', 'balances', 'holdings', 'securities', 'activities', 'history', 'retirement'])

/** Files chosen by the user. Needs no account, credentials or connection, so it is always ready. */
export const createManualProvider = (): ManualImportProvider => ({
  id: 'manual',
  name: 'File import',
  capabilities,
  status: async () => ({ state: 'ready' }),
  inspect: (file, { read, pdf: _pdf, ...job } = {}) => inspectInWorker(file, read, job),
  readFile: async (file, options) => {
    const { read, pdf, ...job } = (options ?? {}) as ManualReadOptions
    // The statement reader starts its own workers, so it runs from the page.
    if (new TextDecoder('latin1').decode(file.bytes.subarray(0, 1024)).includes('%PDF-')) {
      const { importPdf } = await import('../../pdf')
      const { batch, review } = await importPdf(file.bytes, { ...pdf, fileName: file.name, ...(job.signal ? { signal: job.signal } : {}) })
      return { ...batch, review }
    }
    return readInWorker(file, read, job)
  },
})

export default createManualProvider
