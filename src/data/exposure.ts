import FUNDS from 'virtual:fund-data'
import type { ExposureProfile } from '@/core/types'
import { profileOf, type FundFile } from './exposure-format'

export * from './exposure-keys'

/** The rows of data/exposure/*.csv when the app was built, without the local ones. See tools/exposure-server.ts. */
const FILES = Object.fromEntries(FUNDS.map((f) => [f.symbol, f]))
const BUILT_IN = Object.fromEntries(Object.entries(FILES).map(([symbol, f]) => [symbol, profileOf(f)]))
export const builtInFiles = (): Record<string, FundFile> => FILES
export const builtInReferences = (): Record<string, ExposureProfile> => BUILT_IN

let live: Record<string, ExposureProfile> = {}
let hidden: string[] = []
let version = 0
const listeners = new Set<() => void>()
/**
 * Funds read from the local server, now or earlier. They win over the built-in ones. A hidden symbol has a local row that
 * cannot be read, so its built-in namesake may be another fund and is not used.
 */
export const setLiveReferences = (profiles: Record<string, ExposureProfile>, without: string[] = []) => {
  if (JSON.stringify([profiles, without]) === JSON.stringify([live, hidden])) return
  live = profiles
  hidden = without
  version++
  listeners.forEach((fn) => fn())
}
/** For useSyncExternalStore: the version changes whenever findReference may answer differently. */
export const referencesVersion = () => version
export const subscribeReferences = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

/** A fresh copy of the published profile for a symbol, or undefined when there is none. */
export const findReference = (symbol: string): ExposureProfile | undefined => {
  const key = symbol.trim().toUpperCase()
  const found = [live, ...(hidden.includes(key) ? [] : [BUILT_IN])].find((list) => Object.hasOwn(list, key))?.[key]
  return found && structuredClone(found)
}
