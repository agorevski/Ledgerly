/* Long work runs as a generator that yields now and then, so that it can run without blocking the page. */

export interface ImportProgress { step: 'checking' | 'comparing' | 'classifying' | 'saving'; done: number; total: number }
export type Steps<T> = Generator<ImportProgress, T>

export const runSteps = <T>(steps: Generator<unknown, T>): T => {
  let s = steps.next()
  while (!s.done) s = steps.next()
  return s.value
}
/** Runs without blocking the page: gives control back about every 12 milliseconds. */
export const runResponsive = async <T>(steps: Steps<T>, o: { signal?: AbortSignal; onProgress?: (p: ImportProgress) => void } = {}): Promise<T> => {
  let started = performance.now()
  let s = steps.next()
  while (!s.done) {
    if (performance.now() - started > 12) {
      o.onProgress?.(s.value)
      await new Promise((resolve) => setTimeout(resolve))
      o.signal?.throwIfAborted()
      started = performance.now()
    }
    s = steps.next()
  }
  return s.value
}

/**
 * Tries each way in turn and keeps the first result that is `ok`, or else what the last way gives. Each way sees the
 * results of those before it. Used where a correction of the past is tried in full, then in part, then not at all.
 */
export function* withFallback<P, T>(ways: ((tried: T[]) => Generator<P, T>)[], ok: (result: T, tried: T[]) => boolean): Generator<P, { result: T; way: number }> {
  const tried: T[] = []
  for (let way = 0; ; way++) {
    const result = yield* ways[way](tried)
    if (way === ways.length - 1 || ok(result, tried)) return { result, way }
    tried.push(result)
  }
}
