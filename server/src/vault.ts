import { randomBytes } from 'node:crypto'
import { ServiceError } from './errors.ts'

/** Secrets live here and nowhere else. */
export interface Vault {
  /** Undefined when it works, otherwise a reason to show the user. */
  problem(): Promise<string | undefined>
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

const stores: Partial<Record<NodeJS.Platform, string>> = {
  linux: 'a Secret Service keyring such as GNOME Keyring or KWallet', darwin: 'the macOS Keychain', win32: 'Windows Credential Manager',
}

const attempt = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work()
  } catch {
    // The native message can quote the entry, so it is not passed on.
    throw new ServiceError('not-configured', 'The operating system credential store could not be used. Unlock it and try again.')
  }
}

export const createKeyringVault = (service = 'Ledgerly', platform: NodeJS.Platform = process.platform): Vault => {
  const entry = async (key: string) => {
    const { AsyncEntry } = await import('@napi-rs/keyring')
    // Pinned on Linux: the default silently falls back to the kernel keyring, which is in memory only.
    return new AsyncEntry(service, key, platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined)
  }
  return {
    async problem() {
      const store = stores[platform]
      const advice = 'Ledgerly will not save Plaid keys anywhere else, so Plaid stays off. Everything else in the app keeps working.'
      if (!store) return `This operating system has no supported credential store. ${advice}`
      const key = `check:${randomBytes(6).toString('hex')}`
      const value = randomBytes(12).toString('hex')
      try {
        const e = await entry(key)
        await e.setPassword(value)
        const read = await e.getPassword()
        await e.deletePassword()
        if (read === value) return undefined
      } catch {
        // Reported below.
      }
      return `Ledgerly could not use ${store}. Install or unlock it, then restart this service. ${advice}`
    },
    get: (key) => attempt(async () => (await (await entry(key)).getPassword()) ?? undefined),
    set: (key, value) => attempt(async () => (await entry(key)).setPassword(value)),
    delete: (key) => attempt(async () => void (await (await entry(key)).deletePassword())),
  }
}
