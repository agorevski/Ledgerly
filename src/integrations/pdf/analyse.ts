import type { PageText } from './layout'
import { PdfImportError, type PdfImportResult } from './types'

/** Runs `parseStatement` in a worker, because hostile text can keep it busy for a long time. */
export const analyse = async (pages: PageText[], fileName: string | undefined, { ms, signal, createWorker }: { ms: number; signal?: AbortSignal; createWorker?: () => Worker }): Promise<PdfImportResult> => {
  const cancelled = () => new PdfImportError('cancelled', 'Reading the PDF was cancelled.')
  if (signal?.aborted) throw cancelled()
  if (!createWorker) return (await import('./parse')).parseStatement(pages, { fileName })
  const worker = createWorker()
  return new Promise<PdfImportResult>((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      worker.terminate()
      settle()
    }
    const cancel = () => finish(() => reject(cancelled()))
    const timer = setTimeout(() => finish(() => reject(new PdfImportError('timeout', 'Working out what the lines mean took too long. Download a single statement and try again.'))), ms)
    signal?.addEventListener('abort', cancel)
    worker.onmessage = (e: MessageEvent<PdfImportResult>) => finish(() => resolve(e.data))
    worker.onerror = (e) => {
      e.preventDefault?.()
      finish(() => reject(new PdfImportError('corrupt', 'The statement reader stopped unexpectedly. Reload the page and try again.')))
    }
    worker.postMessage([pages, { fileName }])
  })
}
