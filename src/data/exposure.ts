import FUNDS from 'virtual:fund-data'
import type { ExposureDimension, ExposureProfile } from '@/core/types'
import { profileOf, type FundFile } from './exposure-format'

export * from './exposure-keys'

/** The rows of data/exposure/*.csv when the app was built, without the local ones. See tools/exposure-server.ts. */
const FILES: Record<string, FundFile> = {}
for (const file of FUNDS) FILES[file.symbol] = file
export const builtInFiles = (): Record<string, FundFile> => FILES
const profiles = new WeakMap<FundFile, ExposureProfile>()
const profile = (file: FundFile) => {
  let value = profiles.get(file)
  if (!value) {
    value = profileOf(file)
    profiles.set(file, value)
  }
  return value
}
export const builtInReferences = (): Record<string, ExposureProfile> => {
  const all: Record<string, ExposureProfile> = {}
  for (const symbol in FILES) all[symbol] = profile(FILES[symbol])
  return all
}

const sameRows = (a?: Record<string, number>, b?: Record<string, number>) => {
  if (a === b) return true
  if (!a || !b) return Object.keys(a ?? b ?? {}).length === 0
  const keys = Object.keys(a)
  const other = Object.keys(b)
  if (keys.length !== other.length || keys.some((k) => a[k] !== b[k])) return false
  // profileOf sorts by weight, preserving input order for ties.
  if (keys.every((k, i) => k === other[i])) return true
  keys.sort((x, y) => a[y] - a[x])
  other.sort((x, y) => b[y] - b[x])
  return keys.every((k, i) => k === other[i])
}

/** Compare only fields that reach profileOf, without expanding either file into a profile. */
export const sameFigures = (a: FundFile, b: FundFile) => {
  if (a === b) return true
  if (a.asOf !== b.asOf || a.sourceUrl !== b.sourceUrl || a.expenseRatio !== b.expenseRatio ||
    a.basis !== b.basis || a.note !== b.note || !sameRows(a.companies, b.companies)) return false
  for (const key in a.weights) {
    const d = key as ExposureDimension
    if (!sameRows(a.weights[d], b.weights[d])) return false
  }
  for (const key in b.weights) {
    const d = key as ExposureDimension
    if (!a.weights[d] && !sameRows(undefined, b.weights[d])) return false
  }
  return true
}

let live: Record<string, FundFile> = {}
let hidden: string[] = []
let version = 0
const listeners = new Set<() => void>()
/**
 * Funds read from the local server, now or earlier. They win over the built-in ones. A hidden symbol has a local row that
 * cannot be read, so its built-in namesake may be another fund and is not used.
 */
export const setLiveReferences = (files: Record<string, FundFile>, without: string[] = []) => {
  let changed = hidden.length !== without.length || hidden.some((s, i) => s !== without[i])
  for (const symbol in files) {
    const file = files[symbol]
    const previous = live[symbol]
    if (!previous || !sameFigures(file, previous)) changed = true
    else {
      const cached = profiles.get(previous)
      if (cached) profiles.set(file, cached)
    }
  }
  if (!changed) {
    for (const symbol in live) {
      if (!Object.hasOwn(files, symbol)) { changed = true; break }
    }
  }
  live = files
  hidden = without
  if (!changed) return
  version++
  listeners.forEach((fn) => fn())
}
/** For useSyncExternalStore: the version changes whenever findReference may answer differently. */
export const referencesVersion = () => version
export const subscribeReferences = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

/** A fresh copy of the published profile for a symbol, or undefined when there is none. */
export const findReference = (symbol: string): ExposureProfile | undefined => {
  const key = symbol.trim().toUpperCase()
  const file = Object.hasOwn(live, key) ? live[key] : !hidden.includes(key) && Object.hasOwn(FILES, key) ? FILES[key] : undefined
  return file && structuredClone(profile(file))
}
