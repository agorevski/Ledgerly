import { ImportError } from './errors'
import type { ImportErrorCode } from './errors'
import { inspectFile, readImport } from './read'
import type { ImportFile, Progress } from './read'
import type { FileBatch, Inspection, ReadOptions } from './types'

export type Job = 'inspect' | 'read'
export interface Request { job: Job; file: ImportFile; options: ReadOptions }
export type Reply =
  | { type: 'progress'; step: Parameters<Progress>[0] }
  | { type: 'done'; result: Inspection | FileBatch }
  | { type: 'failed'; code: ImportErrorCode; message: string; inspection?: Inspection }

export const failure = (e: unknown): Extract<Reply, { type: 'failed' }> => e instanceof ImportError
  ? { type: 'failed', code: e.code, message: e.message, ...(e.inspection ? { inspection: e.inspection } : {}) }
  : { type: 'failed', code: 'malformed', message: 'The file could not be read. It may be damaged.' }

export const run = async ({ job, file, options }: Request, reply: (r: Reply) => void, signal?: AbortSignal) => {
  const progress: Progress = (step) => reply({ type: 'progress', step })
  try {
    reply({ type: 'done', result: await (job === 'inspect' ? inspectFile : readImport)(file, options, signal, progress) })
  } catch (e) {
    reply(failure(e))
  }
}
