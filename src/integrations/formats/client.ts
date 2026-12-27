import { ImportError, LIMITS, throwIfAborted } from './errors'
import type { Job, Reply, Request } from './protocol'
import type { ImportFile, Progress } from './read'
import type { FileBatch, Inspection, ReadOptions } from './types'

export interface JobOptions {
  signal?: AbortSignal
  onProgress?: Progress
  /** Replaced in tests. */
  createWorker?: () => Worker
}

const defaultWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'import' })

const start = async (job: Job, file: ImportFile, options: ReadOptions, { signal, onProgress, createWorker }: JobOptions): Promise<Inspection | FileBatch> => {
  throwIfAborted(signal)
  const request: Request = { job, file: { name: file.name, bytes: file.bytes }, options }
  if (!createWorker && typeof Worker === 'undefined') {
    // Tests and other places without workers. Cancelling then takes effect between steps.
    const { run } = await import('./protocol')
    return new Promise((resolve, reject) => {
      void run(request, (r) => {
        if (r.type === 'progress') onProgress?.(r.step)
        else if (r.type === 'done') resolve(r.result)
        else reject(new ImportError(r.code, r.message, r.inspection))
      }, signal)
    })
  }
  const worker = (createWorker ?? defaultWorker)()
  return new Promise<Inspection | FileBatch>((resolve, reject) => {
    const limit = options.limits?.milliseconds ?? LIMITS.milliseconds
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      worker.terminate()
      settle()
    }
    const cancel = () => finish(() => reject(new ImportError('cancelled', 'The import was cancelled.')))
    const timer = setTimeout(() => finish(() => reject(new ImportError('timeout', 'The file took too long to read. Export a shorter date range and try again.'))), limit)
    signal?.addEventListener('abort', cancel)
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const r = e.data
      if (r.type === 'progress') onProgress?.(r.step)
      else if (r.type === 'done') finish(() => resolve(r.result))
      else finish(() => reject(new ImportError(r.code, r.message, r.inspection)))
    }
    worker.onerror = (e) => {
      e.preventDefault?.()
      finish(() => reject(new ImportError('malformed', 'The file reader stopped unexpectedly. Reload the page and try again.')))
    }
    worker.postMessage(request)
  })
}

/** Runs `inspectFile` in a worker. */
export const inspectInWorker = (file: ImportFile, options: ReadOptions = {}, job: JobOptions = {}) => start('inspect', file, options, job) as Promise<Inspection>
/** Runs `readImport` in a worker. */
export const readInWorker = (file: ImportFile, options: ReadOptions = {}, job: JobOptions = {}) => start('read', file, options, job) as Promise<FileBatch>
