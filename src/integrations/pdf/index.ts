import { parseStatement } from './parse'
import { readPdf, type ReaderDeps } from './read'
import type { PdfImportOptions, PdfImportResult } from './types'

export * from './types'

/**
 * Reads a bank, card, brokerage or retirement statement from a PDF, on this device.
 * Throws PdfImportError when the file cannot be read; a readable file that is not a statement returns
 * `review.recognised: false` and an empty batch. No item ever has a confidence of 1, so everything is reviewed.
 */
export const importPdf = async (bytes: Uint8Array, options: PdfImportOptions = {}, deps?: ReaderDeps): Promise<PdfImportResult> => {
  const { pages, problems } = await readPdf(bytes, options, deps)
  const result = parseStatement(pages, { fileName: options.fileName })
  for (const p of problems) {
    result.batch.errors.push({ message: p.message, location: { ...(options.fileName ? { file: options.fileName } : {}), page: p.page } })
  }
  if (!result.review.recognised) {
    result.batch.warnings.push(
      result.review.pages.every((p) => p.source === 'unread') ? 'None of the pages could be read.'
        : result.review.pages.every((p) => p.source === 'blank') ? 'This PDF has no readable content.'
          : 'This PDF does not look like a bank, card, brokerage or retirement statement, so nothing was imported from it.',
    )
  }
  options.onProgress?.({ stage: 'analysing', page: pages.length, pages: pages.length, ratio: 1 })
  return result
}
