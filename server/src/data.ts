import type { PlaidClient } from 'plaid'
import { ServiceError } from './errors.ts'
import { isGone, readEverything, toServiceError } from './plaid.ts'
import { publicView, type Store, type StoredConnection } from './store.ts'

/** Reading and ending connections. One call at a time for each connection. */
export const createData = ({ store, now, restartDelayMs }: { store: Store; now: () => number; restartDelayMs?: number }) => {
  const running = new Set<string>()
  const withConnection = async <T>(id: string, signal: AbortSignal | undefined, work: (c: StoredConnection, client: PlaidClient) => Promise<T>) => {
    if (running.has(id)) throw new ServiceError('not-ready', 'This connection is already being updated.', { retryAfterMs: 5000 })
    running.add(id)
    try {
      const c = await store.stored(id)
      return await work(c, await store.clientFor(c.environment))
    } catch (e) {
      throw toServiceError(e, signal)
    } finally {
      running.delete(id)
    }
  }

  const sync = (id: string, checkpoint: string | undefined, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => {
      const { products, ...data } = await readEverything({ client, accessToken: c.accessToken, products: c.products, checkpoint, signal, now: now(), restartDelayMs })
      if (products.join() !== c.products.join()) await store.updateConnection(id, { ...c, products })
      return { ...data, connection: publicView(id, { ...c, products }) }
    })

  const accounts = (id: string, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => ({
      accounts: (await client.accounts.get({ access_token: c.accessToken }, { abortSignal: signal })).accounts,
      connection: publicView(id, c),
    }))

  const refresh = (id: string, signal?: AbortSignal) =>
    withConnection(id, signal, async (c, client) => {
      const calls = { transactions: () => client.transactions, investments: () => client.investments }
      const failures: unknown[] = []
      for (const product of c.products)
        await calls[product]().refresh({ access_token: c.accessToken }, { abortSignal: signal }).catch((e: unknown) => failures.push(e))
      if (failures.length && failures.length === c.products.length) throw failures[0]
    })

  const disconnect = (id: string) =>
    withConnection(id, undefined, async (c, client) => {
      try {
        await client.item.remove({ access_token: c.accessToken })
      } catch (e) {
        // The token is kept on any other failure, because it is the only way to end the connection and its billing.
        if (!isGone(e)) throw e
      }
      await store.removeConnection(id)
    })

  return { sync, accounts, refresh, disconnect }
}
