import type { Connection, SyncRun } from '@/core/types'
import type { IntegrationProvider, SourceBatch } from '@/integrations/core'

export type Trigger = SyncRun['trigger']

export interface StoreInput {
  connection: Connection
  batch: SourceBatch
  run: SyncRun
  /**
   * Changes for the connection, including the new checkpoint. They must be written in the same database transaction
   * as the batch. If the batch cannot be saved, neither may these.
   */
  patch: Partial<Connection>
}

export type SyncResult =
  | { outcome: 'succeeded'; run: SyncRun; warnings: string[] }
  | { outcome: 'failed'; run: SyncRun }
  /** Another tab or call is already updating this connection, or did so a moment ago. Nothing was done. */
  | { outcome: 'busy' | 'skipped' }

export interface Progress {
  connectionId: string
  phase: 'fetching' | 'waiting' | 'saving' | 'done'
  attempt: number
  /** When the next attempt starts, while waiting. */
  retryAt?: number
}

/** The part of the Web Locks API that is used. */
export interface Locks {
  request<T>(name: string, options: { ifAvailable: true }, work: (lock: unknown) => Promise<T>): Promise<T>
}

export interface SyncOptions {
  getProvider(id: string): Promise<IntegrationProvider>
  /** Always the latest saved version, because another tab may have moved the checkpoint. */
  getConnection(id: string): Promise<Connection | undefined>
  listConnections(): Promise<Connection[]>
  /**
   * Must refuse, with an error whose `code` is 'stale-checkpoint', when the connection no longer has the checkpoint of
   * `input.connection`. The data is then fetched again from where the connection is now.
   */
  store(input: StoreInput): Promise<{ batchId?: string }>
  /** Records a failure on the connection. Must not touch its checkpoint. */
  updateConnection(id: string, patch: Partial<Connection>): Promise<void>
  /** Adds or replaces one entry of the sync history. */
  saveRun(run: SyncRun): Promise<void>
  /** Runs still marked as running for a connection, left behind when a tab was closed. */
  unfinishedRuns?(connectionId: string): Promise<SyncRun[]>
  onProgress?(progress: Progress): void
  /** Defaults to navigator.locks. Pass null to go without, which protects this tab only. */
  locks?: Locks | null
  maxAttempts?: number
  /** The longest pause inside one run. Longer waits end the run, and the schedule picks it up later. */
  maxWaitMs?: number
  checkEveryMs?: number
  now?: () => number
  random?: () => number
  newId?: () => string
}
