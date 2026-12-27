/** The key shared with the local service, for one address. Its bytes cannot be read back, not even by this app. */
export interface ServiceKey { id: string; url: string; key: CryptoKey }
export interface KeyStore { get(): Promise<ServiceKey | undefined>; set(value: ServiceKey): Promise<void>; clear(): Promise<void> }

const STORE = 'keys'
const SLOT = 'service'

/** Kept apart from the ledger's database, so that backups, restores and undo never touch it. All tabs share it. */
export const createKeyStore = (name = 'ledgerly-service'): KeyStore => {
  const run = <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      const open = indexedDB.open(name, 1)
      open.onupgradeneeded = () => open.result.createObjectStore(STORE)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const transaction = db.transaction(STORE, mode)
        const request = work(transaction.objectStore(STORE))
        transaction.oncomplete = () => {
          db.close()
          resolve(request.result)
        }
        transaction.onabort = () => {
          db.close()
          reject(transaction.error)
        }
      }
    })
  return {
    get: () => run<ServiceKey | undefined>('readonly', (s) => s.get(SLOT)),
    set: async (value) => void (await run('readwrite', (s) => s.put(value, SLOT))),
    clear: async () => void (await run('readwrite', (s) => s.delete(SLOT))),
  }
}
