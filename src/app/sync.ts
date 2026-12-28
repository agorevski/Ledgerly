import { create } from 'zustand'
import { put, useLedger } from '@/core/store'
import type { Connection, SyncRun } from '@/core/types'
import type { IntegrationProvider } from '@/integrations/core'
import type { Progress, SyncEngine } from '@/integrations/sync'

/** Where the Plaid client notes its address and whether it is paired. */
export const PAIRING_KEY = 'ledgerly.plaid-service'
const AGAIN_KEY = 'ledgerly.sync-again'
const MINUTE = 60_000
/** Pauses while a source is still preparing older data. The last one repeats. */
const PAUSES = [1, 2, 5, 15, 60, 360].map((m) => m * MINUTE)

const readJson = <T>(key: string): Partial<T> => {
  try { return (JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<T> | null) ?? {} } catch { return {} }
}
/** The set-up of a provider has ended, so its connections cannot be updated. */
const INTERRUPTED = 'set-up-again'
export const isActive = (c: Connection) => c.status !== 'disconnected'

/** What this tab is synchronising now, by connection. */
export const useSyncProgress = create<Record<string, Progress | undefined>>(() => ({}))

const connectionOf = (id: string) => useLedger.getState().connections.find((c) => c.id === id)
/** Bookkeeping that cannot be undone by hand. Missing values are dropped from the row. */
export const patchConnection = async (id: string, patch: Partial<Connection>) => {
  const c = connectionOf(id)
  if (!c) return
  const next = Object.fromEntries(Object.entries({ ...c, ...patch }).filter(([, v]) => v !== undefined)) as unknown as Connection
  await useLedger.getState().commit('Update connection', [put('connections', next)], { undoable: false })
}

/* Follow-ups. Kept outside the ledger, so that they survive a reload and other tabs see them. */
type Again = Record<string, { tries: number; at: number }>
const readAgain = () => readJson<Again>(AGAIN_KEY) as Again
const changeAgain = (change: (again: Again) => void) => {
  const again = readAgain()
  change(again)
  try {
    if (Object.keys(again).length) localStorage.setItem(AGAIN_KEY, JSON.stringify(again))
    else localStorage.removeItem(AGAIN_KEY)
  } catch { /* The normal schedule still runs. */ }
}

/** Called when a provider has been set up again. */
export const clearInterrupted = async (providerId: string) => {
  for (const c of useLedger.getState().connections)
    if (c.providerId === providerId && c.lastError?.code === INTERRUPTED) await patchConnection(c.id, { status: 'connected', lastError: undefined })
}

export interface SyncRuntime {
  engine: SyncEngine
  /** Every provider that can connect to institutions. One whose code cannot be loaded is left out. */
  providers: () => Promise<IntegrationProvider[]>
  /** Runs schedules and follow-ups until the returned function is called. */
  start: () => () => void
}

const createRuntime = async (): Promise<SyncRuntime> => {
  const [{ createSyncEngine }, { getProvider, providerIds, supports }, { registerPlaid }, { repairHistory, storeSync }] = await Promise.all([
    import('@/integrations/sync'), import('@/integrations/core'), import('@/integrations/providers/plaid'), import('@/integrations/pipeline'),
  ])
  registerPlaid()
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const providerOf = (id: string) => getProvider(id).catch(() => undefined)
  // A ledger restored on another computer has connections but no set-up. Nothing can be fetched for those.
  const usable = async (c: Connection) => {
    const provider = await providerOf(c.providerId)
    return !!provider && (provider.setup?.enabled() ?? true)
  }

  const engine = createSyncEngine({
    getProvider,
    getConnection: async (id) => {
      // Another tab may have moved the checkpoint or added rows since this one last read the disk.
      await useLedger.getState().load()
      return connectionOf(id)
    },
    listConnections: async () => {
      const { connections } = useLedger.getState()
      const ready = await Promise.all(connections.map(usable))
      return connections.filter((_, i) => ready[i])
    },
    store: async (input) => {
      const { batchId } = await storeSync(input)
      const { id } = input.connection
      changeAgain((again) => {
        if (!input.batch.moreExpected) delete again[id]
        else again[id] ??= { tries: 0, at: Date.now() + PAUSES[0] }
      })
      plan()
      return batchId ? { batchId } : {}
    },
    updateConnection: patchConnection,
    saveRun: (run: SyncRun) => connectionOf(run.connectionId)
      ? useLedger.getState().commit('Synchronise', [put('syncRuns', run)], { undoable: false }) : Promise.resolve(),
    unfinishedRuns: async (id) => useLedger.getState().syncRuns.filter((r) => r.connectionId === id && r.status === 'running'),
    onProgress: (p) => useSyncProgress.setState({ [p.connectionId]: p.phase === 'done' ? undefined : p }),
  })

  const runAgain = async () => {
    for (const [id, { tries, at }] of Object.entries(readAgain())) {
      if (at > Date.now()) continue
      const c = connectionOf(id)
      const wanted = c && (c.status === 'connected' || c.status === 'error') && (c.schedule !== 'manual' || tries < PAUSES.length - 1)
      // Moved on before running, so a failure waits as well and another tab does not run it too.
      changeAgain((again) => {
        if (wanted) again[id] = { tries: tries + 1, at: Date.now() + PAUSES[Math.min(tries + 1, PAUSES.length - 1)] }
        else delete again[id]
      })
      if (wanted && await usable(c)) await engine.sync(id).catch(() => undefined)
    }
    plan()
  }
  const plan = () => {
    clearTimeout(timer)
    const next = Math.min(...Object.values(readAgain()).map((a) => a.at))
    if (running && Number.isFinite(next)) timer = setTimeout(() => void runAgain(), Math.max(1000, next - Date.now()))
  }

  /** Updates stop when a set-up has ended, so the connections say why. */
  const explainInterrupted = async () => {
    for (const c of useLedger.getState().connections.filter(isActive)) {
      const message = (await providerOf(c.providerId))?.setup?.interrupted?.()
      if (message && c.lastError?.message !== message) await patchConnection(c.id, { status: 'error', lastError: { code: INTERRUPTED, message, at: Date.now() } })
    }
  }

  /** Ledgers from before the start of a history was known. Uses what is stored, and is saved by one tab only. */
  const correctHistory = async () => {
    const work = async () => {
      await useLedger.getState().load()
      const { connections } = useLedger.getState()
      const providers = await Promise.all(connections.map((c) => providerOf(c.providerId)))
      await repairHistory(connections.filter((_, i) => providers[i]?.readsAllActivity).map((c) => c.id))
    }
    await (navigator.locks ? navigator.locks.request('ledgerly-history', work) : work())
  }

  return {
    engine,
    providers: async () => (await Promise.all(providerIds().map(providerOf))).filter((p) => p !== undefined).filter((p) => supports(p, 'connect')),
    start: () => {
      running = true
      void explainInterrupted().catch(() => undefined)
      void correctHistory().catch(() => undefined)
      const stop = engine.startSchedule()
      plan()
      return () => {
        running = false
        clearTimeout(timer)
        stop()
      }
    },
  }
}

let runtime: Promise<SyncRuntime> | undefined
/** Loads the synchronisation code. Nothing is requested from anywhere until one of its functions is called. */
export const loadSync = () => (runtime ??= createRuntime().catch((e: unknown) => {
  runtime = undefined
  throw e
}))

/**
 * Called once by the shell. Without a connection it only watches the ledger for one: no code is loaded and no request is
 * made, to this computer or anywhere else.
 */
export const startSync = (): (() => void) => {
  let over = false
  let loading = false
  let stop: (() => void) | undefined
  const check = () => {
    if (over || stop || loading || !useLedger.getState().connections.some(isActive)) return
    loading = true
    loadSync().then((s) => { if (!over) stop = s.start() }, () => undefined).finally(() => { loading = false })
  }
  const unsubscribe = useLedger.subscribe(check)
  check()
  return () => {
    over = true
    unsubscribe()
    stop?.()
  }
}
