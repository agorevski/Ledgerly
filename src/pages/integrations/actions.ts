import { isActive, loadSync, patchConnection } from '@/app/sync'
import { put, snapshot, useLedger } from '@/core/store'
import type { Connection, SourceAccount } from '@/core/types'
import type { SyncResult } from '@/integrations/sync'
import { getProvider, ProviderError } from '@/integrations/core'
import { applyRollback } from '@/integrations/pipeline'
import { toast } from '@/ui'
import { MANUAL, plainError } from './sources'

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const failed = (e: unknown) => void toast({ tone: 'error', message: messageOf(e) })

export const synchronise = async (c: Connection, refresh = false): Promise<SyncResult | undefined> => {
  try {
    const { engine } = await loadSync()
    const result = await engine.sync(c.id, { refresh })
    if (result.outcome === 'busy') toast({ id: `sync-${c.id}`, tone: 'info', message: `${c.name} is already being updated, here or in another tab.` })
    if (result.outcome === 'failed' && result.run.error?.code !== 'cancelled') toast({ id: `sync-${c.id}`, tone: 'error', message: `${c.name}: ${plainError(result.run.error!)}` })
    if (result.outcome === 'succeeded') {
      const batch = useLedger.getState().importBatches.find((b) => b.id === result.run.batchId)
      const parts = batch ? [[batch.counts.created, 'new'], [batch.counts.updated, 'changed'], [batch.counts.review, 'to review']].filter(([n]) => n).map(([n, t]) => `${n} ${t}`) : []
      toast({ id: `sync-${c.id}`, message: `${c.name} is up to date${parts.length ? `: ${parts.join(', ')}` : '. Nothing new.'}` })
    }
    return result
  } catch (e) {
    failed(e)
    return undefined
  }
}


/** Ends a connection at its own provider. Throws when that failed, so that nobody believes it has ended. */
export const endAtProvider = async (c: Connection) => {
  const { engine } = await loadSync()
  engine.cancel(c.id)
  const provider = await getProvider(c.providerId).catch(() => undefined)
  if (!provider?.disconnect) throw new ProviderError('unsupported', 'This version of Ledgerly cannot reach the service that this connection was made with.')
  for (let tries = 0; ; tries++) {
    try { return await provider.disconnect(c) } catch (e) {
      // A synchronisation that was just cancelled takes a moment to let go.
      if ((e as { code?: string }).code !== 'not-ready' || tries >= 5) throw e
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

/** Ends a connection in Ledgerly. Its history and links stay, but no longer decide between balances. */
export const endConnection = async (c: Connection, lastError?: Connection['lastError']) => {
  await patchConnection(c.id, { status: 'disconnected', schedule: 'manual', checkpoint: undefined, lastError })
  const accounts = useLedger.getState().accounts.filter((a) => a.primarySource === c.id)
  if (accounts.length) await useLedger.getState().commit('Disconnect', accounts.map((a) => put('accounts', { ...a, primarySource: MANUAL })), { undoable: false })
}

/** Undoes every import of a connection, newest first. Rows that were edited, reconciled or confirmed elsewhere stay. */
export const removeImported = async (connectionId: string, onProgress?: (done: number, total: number) => void) => {
  const batches = snapshot().importBatches.filter((b) => b.connectionId === connectionId && b.status !== 'rolled-back').sort((a, b) => b.createdAt - a.createdAt)
  let removed = 0
  const kept = new Set<string>()
  for (const [i, b] of batches.entries()) {
    onProgress?.(i, batches.length)
    const plan = await applyRollback(b.id)
    removed += plan.removed
    for (const item of plan.items) if (item.decision === 'keep' && (item.table === 'transactions' || item.table === 'activities')) kept.add(item.id)
  }
  // Undoing a synchronisation puts its cursor back, which a connection that has ended must not have.
  await patchConnection(connectionId, { checkpoint: undefined })
  return { removed, kept: kept.size }
}

export const unlinked = (sources: SourceAccount[], connectionId: string) => sources.filter((s) => s.connectionId === connectionId && !s.accountId)
export const liveConnections = (connections: Connection[]) => connections.filter((c) => isActive(c))
