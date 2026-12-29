export interface Deadline {
  ms: number
  signal?: AbortSignal
  timedOut: () => Error
  cancelled: () => Error
}

/**
 * Runs `start`, which settles through the callbacks it is given and may return a cleanup, against a time limit and the caller's
 * signal. Whatever happens first wins, and the timer, the listener and the cleanup are released exactly once. `start` runs even when
 * the signal has already fired, so that a promise it waits on is still handled.
 */
export const withDeadline = <T>(
  start: (resolve: (value: T) => void, reject: (error: unknown) => void) => (() => void) | void,
  { ms, signal, timedOut, cancelled }: Deadline,
): Promise<T> => new Promise<T>((resolve, reject) => {
  let done = false
  let cleanup: (() => void) | void
  const finish = (settle: () => void) => {
    if (done) return
    done = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    cleanup?.()
    settle()
  }
  const cancel = () => finish(() => reject(cancelled()))
  const timer = setTimeout(() => finish(() => reject(timedOut())), ms)
  signal?.addEventListener('abort', cancel)
  if (signal?.aborted) cancel()
  const release = start((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)))
  if (done) release?.()
  else cleanup = release
})

/** Posts `message` to a fresh worker and ends it once `onMessage` settles, time runs out, the caller cancels or the worker crashes. */
export const runWorker = <T, Reply>(
  worker: Worker, message: unknown, onMessage: (reply: Reply, resolve: (value: T) => void, reject: (error: unknown) => void) => void,
  deadline: Deadline & { crashed: () => Error },
): Promise<T> => withDeadline<T>((resolve, reject) => {
  worker.onmessage = (e: MessageEvent<Reply>) => onMessage(e.data, resolve, reject)
  worker.onerror = (e) => {
    e.preventDefault?.()
    reject(deadline.crashed())
  }
  worker.postMessage(message)
  return () => worker.terminate()
}, deadline)
