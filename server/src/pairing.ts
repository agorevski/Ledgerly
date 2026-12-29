import { acceptPairing, createAuthenticator, newCode, showCode, type Pairing } from './auth.ts'
import { ServiceError } from './errors.ts'
import type { Log } from './log.ts'
import type { Store } from './store.ts'

const MINUTE = 60_000
const MAX_PAIRINGS = 8

export interface PairingOptions {
  store: Store
  log: Log
  port: () => number
  /** Prints a pairing code for the person at the terminal. */
  announce: (code: string) => void
  now: () => number
}

/** Each key works from one origin. It is a secret like the Plaid keys, so it is kept in the same place. */
export const createPairing = ({ store, log, port, announce, now }: PairingOptions) => {
  let pairings: Pairing[] | undefined
  const allPairings = async () => {
    if (!pairings) {
      // Not remembered, so that unlocking the credential store brings the pairings back.
      if (await store.vaultProblem()) return []
      const saved = (await store.load<Partial<Pairing>[]>('pairings')) ?? []
      // Pairings made before keys were used hold only the hash of a token. They cannot prove anything, so they have ended.
      pairings = saved.filter((p): p is Pairing => !!p.id && !!p.origin && !!p.key)
      for (const p of pairings) log.hide(p.key)
    }
    return pairings
  }
  const storePairings = async (next: Pairing[]) => {
    pairings = next
    if (!(await store.vaultProblem())) await store.save('pairings', next)
  }

  let code: { value: string; expires: number; attempts: number } | undefined
  let codeBlockedUntil = 0
  const newPairingCode = () => {
    const value = newCode()
    code = { value, expires: now() + 10 * MINUTE, attempts: 0 }
    log.hide(value)
    log.hide(showCode(value))
    announce(showCode(value))
  }
  const address = () => `127.0.0.1:${port()}`

  const pair = async (appKey: string, proof: string, origin: string) => {
    if (now() < codeBlockedUntil) throw new ServiceError('rate-limited', 'Too many wrong codes. Wait a minute, then use the new code.', { retryAfterMs: codeBlockedUntil - now() })
    if (!code || code.expires < now()) {
      newPairingCode()
      throw new ServiceError('unauthorized', 'That code has expired. A new one is shown in the service window.')
    }
    const accepted = acceptPairing(code.value, address(), origin, appKey, proof)
    if (!accepted) {
      if (++code.attempts >= 5) {
        codeBlockedUntil = now() + MINUTE
        newPairingCode()
      }
      throw new ServiceError('unauthorized', 'That code is not right. Check the service window.')
    }
    code = undefined
    log.hide(accepted.pairing.key)
    await store.exclusive(async () => storePairings([...(await allPairings()), accepted.pairing].slice(-MAX_PAIRINGS)))
    return accepted.reply
  }
  const findPairing = async (id: string, origin: string) => (await allPairings()).find((p) => p.id === id && p.origin === origin)
  const unpair = (id: string) => store.exclusive(async () => storePairings((await allPairings()).filter((p) => p.id !== id)))

  return { newPairingCode, pair, findPairing, unpair, authenticator: createAuthenticator({ address, now }) }
}
