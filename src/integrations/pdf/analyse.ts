import { runWorker } from '../core/deadline'
import { ImportError } from '../core/errors'
import type { PageText } from './layout'
import type { PdfImportResult } from './types'

/** Runs `parseStatement` in a worker, because hostile text can keep it busy for a long time. */
export const analyse = async (pages: PageText[], fileName: string | undefined, { ms, signal, createWorker }: { ms: number; signal?: AbortSignal; createWorker?: () => Worker }): Promise<PdfImportResult> => {
  const cancelled = () => new ImportError('cancelled', 'Reading the PDF was cancelled.')
  if (signal?.aborted) throw cancelled()
  if (!createWorker) return (await import('./parse')).parseStatement(pages, { fileName })
  return runWorker<PdfImportResult, PdfImportResult>(createWorker(), [pages, { fileName }], (result, resolve) => resolve(result), {
    ms, signal, cancelled,
    timedOut: () => new ImportError('timeout', 'Working out what the lines mean took too long. Download a single statement and try again.'),
    crashed: () => new ImportError('corrupt', 'The statement reader stopped unexpectedly. Reload the page and try again.'),
  })
}
