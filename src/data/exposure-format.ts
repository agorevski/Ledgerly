import type { ExposureDimension, ExposureProfile } from '@/core/types'
import { EXPOSURE_KEYS } from './exposure-keys.ts'

/**
 * The format of data/exposure/<SYMBOL>.json. Also run by plain Node (the checker and the local server), so this file and
 * exposure-keys.ts import nothing but types and each other.
 */
export interface FundFile {
  symbol: string
  name: string
  asOf: string
  sourceUrl: string
  /** The day the document was read. */
  fetchedOn: string
  basis?: 'calculated' | 'similar-fund'
  note?: string
  /** Fraction a year: 0.0003 is 0.03%. */
  expenseRatio?: number
  /** Fractions of the whole holding by key. Anything short of 1 is unknown. */
  weights: Partial<Record<ExposureDimension, Record<string, number>>>
  companies?: Record<string, number>
}

export const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,39}$/
/** Listed tickers may be shared in the public repository. Anything else, such as a workplace plan's own code, stays in data/exposure/local. */
export const isListed = (symbol: string) => /^[A-Z]{1,5}([.-][A-Z])?$/.test(symbol)
/** Published figures are rounded, so a list may add up to a hair over 1. */
export const SLACK = 0.001

const FIELDS = ['symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'basis', 'note', 'expenseRatio', 'weights', 'companies']
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\u0000-\u001f]/.test(v)
const isHttps = (v: unknown) => { try { return typeof v === 'string' && new URL(v).protocol === 'https:' } catch { return false } }

/** Everything wrong with a file, in words. Empty when it can be used. `fileName` is the name without its folder. */
export const problemsIn = (value: unknown, fileName: string, today: string): string[] => {
  if (!isObject(value)) return ['is not a JSON object']
  const out: string[] = []
  for (const k of Object.keys(value)) if (!FIELDS.includes(k)) out.push(`has an unknown field "${k}"`)
  if (typeof value.symbol !== 'string' || !SYMBOL.test(value.symbol)) out.push('needs a symbol in capitals')
  else if (fileName !== `${value.symbol}.json`) out.push(`must be named ${value.symbol}.json`)
  if (!isText(value.name, 160)) out.push('needs a name')
  for (const k of ['asOf', 'fetchedOn'] as const) {
    if (!isDay(value[k])) out.push(`needs ${k} as YYYY-MM-DD`)
    else if ((value[k] as string) > today) out.push(`has ${k} in the future`)
  }
  if (isDay(value.asOf) && isDay(value.fetchedOn) && value.asOf > value.fetchedOn) out.push('has asOf later than fetchedOn')
  if (!isHttps(value.sourceUrl)) out.push('needs an https sourceUrl')
  if (value.basis !== undefined && value.basis !== 'calculated' && value.basis !== 'similar-fund') out.push('has an unknown basis')
  if (value.note !== undefined && !isText(value.note, 300)) out.push('has a note that is empty or longer than 300 characters')
  if (value.basis !== undefined && value.note === undefined) out.push('needs a note that explains its basis')
  if (value.expenseRatio !== undefined && !(typeof value.expenseRatio === 'number' && value.expenseRatio >= 0 && value.expenseRatio <= 0.2)) out.push('needs expenseRatio as a fraction from 0 to 0.2')

  const list = (rows: unknown, label: string, known?: Set<string>) => {
    if (!isObject(rows)) { out.push(`has ${label} that is not an object`); return }
    let sum = 0
    const seen = new Set<string>()
    for (const [key, w] of Object.entries(rows)) {
      if (known ? !known.has(key) : !isText(key, 80)) out.push(`has an unknown ${label} "${key}"`)
      if (seen.has(key.trim().toLowerCase())) out.push(`lists ${label} "${key}" twice`)
      seen.add(key.trim().toLowerCase())
      if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || w > 1) out.push(`needs ${label} "${key}" as a fraction above 0 and up to 1`)
      else sum += w
    }
    if (sum > 1 + SLACK) out.push(`has ${label} adding up to ${Number((sum * 100).toFixed(2))}%`)
  }
  if (!isObject(value.weights)) out.push('needs weights')
  else {
    for (const [d, rows] of Object.entries(value.weights)) {
      if (!Object.hasOwn(EXPOSURE_KEYS, d)) out.push(`has an unknown breakdown "${d}"`)
      else list(rows, d, new Set(EXPOSURE_KEYS[d as ExposureDimension].map((k) => k.key)))
    }
  }
  if (value.companies !== undefined) list(value.companies, 'companies')
  return out
}

/** Only for a file without problems. */
export const profileOf = (f: FundFile): ExposureProfile => {
  const rows = (r: Record<string, number>) => Object.entries(r).map(([key, weight]) => ({ key, weight })).sort((a, b) => b.weight - a.weight)
  const weights: ExposureProfile['weights'] = {}
  for (const [d, r] of Object.entries(f.weights)) if (Object.keys(r).length) weights[d as ExposureDimension] = rows(r)
  return {
    source: 'reference', asOf: f.asOf, sourceUrl: f.sourceUrl, weights,
    ...(f.companies && Object.keys(f.companies).length ? { companies: rows(f.companies) } : {}),
    ...(f.expenseRatio !== undefined ? { expenseRatio: f.expenseRatio } : {}),
    ...(f.basis ? { basis: f.basis } : {}), ...(f.note ? { note: f.note } : {}),
  }
}
