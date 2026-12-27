import { createECDH, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/**
 * Who may use the service, and proof that this is the service. The other half is src/integrations/providers/plaid/client.ts.
 * Loopback ports have no owner: any program can hold this one while the service is stopped. So nothing secret is ever sent.
 *
 * Pairing: P-256 ECDH, authenticated in both directions with HMAC under the code from the terminal. The code has 120 random
 * bits, so what a false service sees cannot be used to guess it. HKDF over both gives the key, which is never sent.
 * Requests: the app asks for a challenge, checks the proof, then signs that challenge with the whole request. Each challenge
 * works once. The response is signed too. Every signature names the address and origin, so none can be relayed elsewhere.
 */

const CHALLENGE_MS = 30_000
const MAX_CHALLENGES = 500
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export interface Pairing { id: string; origin: string; key: string }
export interface Signed { id: string; nonce: string; time: string; signature: string }

/** A JSON list of strings, so that no two different lists give the same bytes. */
const mac = (key: Buffer, ...parts: string[]) => createHmac('sha256', key).update(JSON.stringify(parts)).digest()
const same = (expected: Buffer, given: string) => {
  const b = Buffer.from(given, 'base64url')
  return b.length === expected.length && timingSafeEqual(b, expected)
}
const hash = (data: Buffer) => createHash('sha256').update(data).digest('base64url')
const random = () => randomBytes(32).toString('base64url')

export const newCode = () => Array.from({ length: 24 }, () => alphabet[randomInt(32)]).join('')
export const showCode = (code: string) => code.match(/.{4}/g)!.join('-')

/** Undefined when the app does not know the code, or knew it for another address or origin. */
export const acceptPairing = (code: string, address: string, origin: string, appKey: string, proof: string) => {
  const secret = Buffer.from(code)
  if (!same(mac(secret, 'ledgerly-pair-app', address, origin, appKey), proof)) return undefined
  const own = createECDH('prime256v1')
  const serviceKey = own.generateKeys('base64url')
  let shared: Buffer
  try {
    shared = own.computeSecret(Buffer.from(appKey, 'base64url'))
  } catch {
    return undefined
  }
  const id = randomBytes(9).toString('base64url')
  const transcript = [address, origin, appKey, serviceKey, id]
  const key = Buffer.from(hkdfSync('sha256', shared, mac(secret, 'ledgerly-pair-salt', ...transcript), 'ledgerly-request-key', 32))
  return {
    pairing: { id, origin, key: key.toString('base64url') } satisfies Pairing,
    reply: { id, key: serviceKey, proof: mac(secret, 'ledgerly-pair-service', ...transcript).toString('base64url') },
  }
}

export const createAuthenticator = ({ address, now }: { address: () => string; now: () => number }) => {
  const challenges = new Map<string, { id: string; time: number }>()
  const keyOf = (p: Pairing) => Buffer.from(p.key, 'base64url')

  return {
    /** Proves to the app that the service holds the key, and gives it a challenge for one request. */
    challenge: (pairing: Pairing, appNonce: string) => {
      for (const [nonce, c] of challenges) {
        if (now() - c.time <= CHALLENGE_MS && challenges.size < MAX_CHALLENGES) break
        challenges.delete(nonce)
      }
      const nonce = random()
      const time = now()
      challenges.set(nonce, { id: pairing.id, time })
      return { nonce, time: String(time), proof: mac(keyOf(pairing), 'ledgerly-service', address(), pairing.origin, pairing.id, appNonce, nonce, String(time)).toString('base64url') }
    },
    /** Returns what signs the response, or undefined when the request must be refused. */
    verify: (pairing: Pairing, signed: Signed, method: string, path: string, body: Buffer) => {
      const challenge = challenges.get(signed.nonce)
      challenges.delete(signed.nonce)
      const age = challenge ? now() - challenge.time : Infinity
      if (challenge?.id !== pairing.id || signed.time !== String(challenge.time) || Math.abs(age) > CHALLENGE_MS) return undefined
      const key = keyOf(pairing)
      if (!same(mac(key, 'ledgerly-request', address(), pairing.origin, pairing.id, signed.nonce, signed.time, method, path, hash(body)), signed.signature)) return undefined
      return (status: number, data: Buffer) => mac(key, 'ledgerly-response', signed.nonce, signed.signature, String(status), hash(data)).toString('base64url')
    },
  }
}

/** Lets a page of this service check, before it sends keys, that the service which opened it is still the one answering. */
export const pageProof = (pageToken: string, nonce: string) => mac(Buffer.from(pageToken), 'ledgerly-page', nonce).toString('base64url')
