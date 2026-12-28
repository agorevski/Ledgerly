import type { ExposureProfile } from '@/core/types'
import { profileOf, type FundFile } from './exposure-format'
import { parseFundText } from './fund-file'

export * from './exposure-keys'

/** The files in data/exposure when the app was built. data/exposure/local is never bundled. */
const FILES = Object.fromEntries(
  Object.values(import.meta.glob<string>('../../data/exposure/*.yaml', { eager: true, query: '?raw', import: 'default' }))
    .map((text) => parseFundText(text) as FundFile)
    .map((f) => [f.symbol, f]),
)
const BUILT_IN = Object.fromEntries(Object.entries(FILES).map(([symbol, f]) => [symbol, profileOf(f)]))
export const builtInFiles = (): Record<string, FundFile> => FILES
export const builtInReferences = (): Record<string, ExposureProfile> => BUILT_IN

let live: Record<string, ExposureProfile> = {}
let hidden: string[] = []
let version = 0
const listeners = new Set<() => void>()
/**
 * Files read from the local server, now or earlier. They win over the built-in ones. A hidden symbol has a private file that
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
