import { createData } from './data.ts'
import type { Log } from './log.ts'
import { createPairing } from './pairing.ts'
import { createSessions } from './sessions.ts'
import { createStore } from './store.ts'
import type { Vault } from './vault.ts'

export type { PublicConnection } from './contract.ts'
export type { LinkSession, PageSession } from './sessions.ts'
export type { Country } from './store.ts'

export interface ServiceOptions {
  vault: Vault
  log: Log
  port: () => number
  /** Prints a pairing code for the person at the terminal. */
  announce: (code: string) => void
  /** Tests only. Not reachable from the command line or environment, so keys cannot be redirected to another host. */
  plaidBaseUrl?: string
  now?: () => number
  restartDelayMs?: number
}

/** Everything the HTTP layer can ask for: pairing (pairing.ts), what is stored (store.ts), pages and links (sessions.ts) and data (data.ts). */
export const createService = ({ vault, log, port, announce, plaidBaseUrl, now = Date.now, restartDelayMs }: ServiceOptions) => {
  const store = createStore({ vault, log, port, now, plaidBaseUrl })
  return {
    ...createPairing({ store, log, port, announce, now }),
    ...createSessions({ store, log, now }),
    ...createData({ store, now, restartDelayMs }),
    status: store.status, setup: store.setup, forgetKeys: store.forgetKeys, publicSettings: store.publicSettings, validate: store.validate,
    vaultProblem: store.vaultProblem,
    connections: async () => (await store.connections()).map(({ institutionId: _, ...c }) => c),
  }
}
export type Service = ReturnType<typeof createService>
