import type { Connection, SyncRun } from '@/core/types'
import { ProviderError, supports, type SourceBatch } from '@/integrations/core'
import type { Locks, Progress, SyncOptions, SyncResult } from './types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const period = { daily: 24 * HOUR, 'twice-daily': 12 * HOUR }
/** Undoing updates again and again while one is running is not worth more tries than this. */
const RESTARTS = 3
const retryable = new Set(['network', 'rate-limited', 'not-ready'])

const cancelled = () => new ProviderError('cancelled', 'Cancelled.')
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(cancelled())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })

const asError = (e: unknown, signal: AbortSignal) =>
  signal.aborted ? cancelled() : e instanceof ProviderError ? e : new ProviderError('unknown', 'The source failed unexpectedly.')

/** Exponential growth with jitter, so several connections or tabs do not retry together. Never earlier than the source asked. */
export const backoff = (attempt: number, random: () => number, retryAfterMs = 0) => {
  const step = Math.min(5 * MINUTE, 2000 * 2 ** (attempt - 1))
  return Math.round(retryAfterMs + step / 2 + (random() * step) / 2)
}

/** When a connection should next run by itself, or undefined if it should not. */
export const nextRunAt = (c: Connection): number | undefined => {
  if (c.schedule === 'manual' || c.status === 'needs-login' || c.status === 'disconnected') return undefined
  const due = c.lastSyncAt === undefined ? c.createdAt : c.lastSyncAt + period[c.schedule]
  return c.lastError ? Math.max(due, c.lastError.at + HOUR) : due
}

export const createSyncEngine = (options: SyncOptions) => {
  const { maxAttempts = 5, maxWaitMs = 5 * MINUTE, checkEveryMs = 5 * MINUTE, now = Date.now, random = Math.random, newId = () => crypto.randomUUID() } = options
  const locks: Locks | null = options.locks !== undefined ? options.locks : ((globalThis.navigator?.locks as unknown as Locks | undefined) ?? null)
  const active = new Map<string, AbortController>()
  /** Times given by a source that asked for a longer pause than one run allows. */
  const notBefore = new Map<string, number>()
  const report = (p: Progress) => options.onProgress?.(p)

  const fetchBatch = async (connection: Connection, run: SyncRun, refresh: boolean, signal: AbortSignal): Promise<SourceBatch> => {
    const provider = await options.getProvider(connection.providerId)
    if (!provider.synchronize) throw new ProviderError('unsupported', `${provider.name} cannot synchronise.`)
    const warnings: string[] = []
    const beginAttempt = () => {
      run.attempts++
      report({ connectionId: connection.id, phase: 'fetching', attempt: run.attempts })
      if (signal.aborted) throw cancelled()
    }
    beginAttempt()
    // Refresh can cost money even when its reply never arrives. Retry only the read.
    if (refresh) {
      const unsupported = 'This connection cannot ask the institution for newer data. The latest available data was used.'
      if (!supports(provider, 'refresh')) warnings.push(unsupported)
      else {
        try {
          await provider.requestRefresh!({ connection, signal })
        } catch (e) {
          const error = asError(e, signal)
          if (error.retryAfterMs) notBefore.set(connection.id, now() + error.retryAfterMs)
          if (error.code === 'network' || error.code === 'service-unavailable' || error.code === 'unknown')
            throw new ProviderError('unknown', `${error.message} The institution may have accepted the refresh. Ledgerly did not retry it because another request may cost money.`)
          if (error.code !== 'unsupported') throw error
          warnings.push(unsupported)
        }
        if (signal.aborted) throw cancelled()
      }
    }
    for (;;) {
      try {
        const batch = await provider.synchronize({ connection, signal })
        if (signal.aborted) throw cancelled()
        return warnings.length ? { ...batch, warnings: [...warnings, ...batch.warnings] } : batch
      } catch (e) {
        const error = asError(e, signal)
        if (!retryable.has(error.code)) throw error
        const wait = backoff(run.attempts, random, error.retryAfterMs)
        if (run.attempts >= maxAttempts || wait > maxWaitMs) {
          if (error.retryAfterMs) notBefore.set(connection.id, now() + error.retryAfterMs)
          throw error
        }
        report({ connectionId: connection.id, phase: 'waiting', attempt: run.attempts, retryAt: now() + wait })
        await pause(wait, signal)
        beginAttempt()
      }
    }
  }

  const runLocked = async (id: string, trigger: 'manual' | 'scheduled', refresh: boolean, signal: AbortSignal): Promise<SyncResult> => {
    // Only the lock holder can be running, so older entries belong to tabs that were closed. Without locks that is not known.
    if (locks) {
      for (const old of (await options.unfinishedRuns?.(id)) ?? [])
        await options.saveRun({ ...old, status: 'failed', finishedAt: now(), error: { code: 'cancelled', message: 'Interrupted before it finished.' } })
    }
    let connection = await options.getConnection(id)
    if (!connection || connection.status === 'disconnected') return { outcome: 'skipped' }
    // Checked again inside the lock: another tab may have just finished the same scheduled run.
    if (trigger === 'scheduled' && !isDue(connection)) return { outcome: 'skipped' }

    const run: SyncRun = {
      id: newId(), connectionId: id, startedAt: now(), trigger: connection.checkpoint === undefined ? 'initial' : trigger, status: 'running', attempts: 0,
    }
    await options.saveRun({ ...run })
    let error: ProviderError
    try {
      let batch: SourceBatch
      let batchId: string | undefined
      for (let restarts = 0; ; restarts++) {
        batch = await fetchBatch(connection, run, refresh && !restarts, signal)
        report({ connectionId: id, phase: 'saving', attempt: run.attempts })
        const patch: Partial<Connection> = { status: 'connected', lastSyncAt: now(), lastError: undefined }
        if (batch.checkpoint !== undefined) patch.checkpoint = batch.checkpoint
        try {
          batchId = (await options.store({ connection, batch, run: { ...run }, patch })).batchId
          break
        } catch (e) {
          if ((e as { code?: unknown } | null)?.code !== 'stale-checkpoint' || restarts >= RESTARTS)
            throw new ProviderError('unknown', 'The new data could not be saved. Nothing was changed, and the next synchronisation will fetch it again.')
        }
        // The checkpoint moved while the data was on its way, so the data may start too late.
        const latest = await options.getConnection(id)
        if (!latest || latest.status === 'disconnected') throw cancelled()
        connection = latest
      }
      notBefore.delete(id)
      const done: SyncRun = { ...run, status: 'succeeded', finishedAt: now(), batchId }
      // The data is safely stored, so a history entry that cannot be written must not turn this into a failure.
      await options.saveRun(done).catch(() => undefined)
      return { outcome: 'succeeded', run: done, warnings: batch.warnings }
    } catch (e) {
      error = asError(e, signal)
    }
    const at = now()
    const failed: SyncRun = { ...run, status: 'failed', finishedAt: at, error: { code: error.code, message: error.message } }
    // The caller gets the failure either way; history that cannot be written must not replace it with another error.
    await options.saveRun(failed).catch(() => undefined)
    // Cancelling is the user's choice, not a fault of the connection.
    if (error.code !== 'cancelled')
      await options.updateConnection(id, {
        status: error.code === 'needs-login' ? 'needs-login' : 'error', lastError: { code: error.code, message: error.message, at },
      }).catch(() => undefined)
    return { outcome: 'failed', run: failed }
  }

  const isDue = (c: Connection) => {
    const at = nextRunAt(c)
    return at !== undefined && now() >= Math.max(at, notBefore.get(c.id) ?? 0)
  }

  /** `refresh` asks the institution for newer data first, which some providers charge for. */
  const start = async (id: string, trigger: 'manual' | 'scheduled', { refresh = false, signal }: { refresh?: boolean; signal?: AbortSignal }): Promise<SyncResult> => {
    if (active.has(id)) return { outcome: 'busy' }
    const controller = new AbortController()
    active.set(id, controller)
    const abort = () => controller.abort()
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const work = () => runLocked(id, trigger, refresh, controller.signal)
      return locks ? await locks.request<SyncResult>(`ledgerly-sync:${id}`, { ifAvailable: true }, async (lock) => (lock ? work() : { outcome: 'busy' })) : await work()
    } finally {
      signal?.removeEventListener('abort', abort)
      active.delete(id)
      report({ connectionId: id, phase: 'done', attempt: 0 })
    }
  }

  let timer: ReturnType<typeof setInterval> | undefined
  let checking = false
  /** Runs whatever is due, one connection at a time. */
  const runDue = async () => {
    if (checking || globalThis.navigator?.onLine === false) return
    checking = true
    try {
      for (const c of await options.listConnections()) {
        const provider = isDue(c) ? await options.getProvider(c.providerId).catch(() => undefined) : undefined
        if (provider?.synchronize) await start(c.id, 'scheduled', {})
      }
    } catch {
      // A database problem here is shown by the app itself. The next check tries again.
    } finally {
      checking = false
    }
  }
  const check = () => void runDue()
  const onVisible = () => {
    if (document.visibilityState === 'visible') check()
  }

  return {
    sync: (id: string, o: { refresh?: boolean; signal?: AbortSignal } = {}) => start(id, 'manual', o),
    cancel: (id: string) => active.get(id)?.abort(),
    isRunning: (id: string) => active.has(id),
    runDue,
    /** Schedules run only while the app is open. Returns a function that stops them and cancels running work. */
    startSchedule: () => {
      clearInterval(timer)
      timer = setInterval(check, checkEveryMs)
      globalThis.addEventListener?.('online', check)
      globalThis.document?.addEventListener('visibilitychange', onVisible)
      check()
      return () => {
        clearInterval(timer)
        globalThis.removeEventListener?.('online', check)
        globalThis.document?.removeEventListener('visibilitychange', onVisible)
        for (const c of active.values()) c.abort()
      }
    },
  }
}
export type SyncEngine = ReturnType<typeof createSyncEngine>
