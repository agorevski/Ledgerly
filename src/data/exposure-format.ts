import type { ExposureDimension, ExposureProfile } from '@/core/types'
import { EXPOSURE_KEYS } from './exposure-keys.ts'

/**
 * The format of data/exposure/<SYMBOL>.json and data/exposure/local/<SYMBOL>.yaml. Also run by plain Node (the checker and the local server), so this file and
 * exposure-keys.ts import nothing but types and each other.
 */
export interface FundFile {
  symbol: string
  name: string
  asOf: string
  sourceUrl: string
  /** The day the document was read. */
  fetchedOn: string
  /** When the file was last changed: a time with its zone, such as 2026-12-27T22:45:00Z. Required in local files. */
  updated_date?: string
  /** Every page or document the figures came from, including sourceUrl. Required in local files. */
  data_source?: string[]
  basis?: 'calculated' | 'similar-fund'
  note?: string
  /** Fraction a year: 0.0003 is 0.03%. */
  expenseRatio?: number
  /** Fractions of the whole holding by key. Anything short of 1 is unknown. */
  weights: Partial<Record<ExposureDimension, Record<string, number>>>
  companies?: Record<string, number>
}

export const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,39}$/
/** Listed tickers go in data/exposure and into the app. Anything else, such as a workplace plan's own code, goes in data/exposure/local. */
export const isListed = (symbol: string) => /^[A-Z]{1,5}([.-][A-Z])?$/.test(symbol)
/** Published figures are rounded, so a list may add up to a hair over 1. */
export const SLACK = 0.001

const FIELDS = ['symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'updated_date', 'data_source', 'basis', 'note', 'expenseRatio', 'weights', 'companies']
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}
/** A moment with its time zone. The day alone would not say which of two changes on one day came last. */
const isMoment = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(v) && isDay(v.slice(0, 10)) && !Number.isNaN(Date.parse(v))
const shiftDay = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\u0000-\u001f]/.test(v)
const isHttps = (v: unknown) => { try { return typeof v === 'string' && new URL(v).protocol === 'https:' } catch { return false } }

/** Everything wrong with a file, in words. Empty when it can be used. `fileName` is the name without its folder. */
export const problemsIn = (value: unknown, fileName: string, today: string): string[] => {
  if (!isObject(value)) return ['is not a list of fields']
  const extension = fileName.endsWith('.yaml') ? '.yaml' : '.json'
  const out: string[] = []
  for (const k of Object.keys(value)) if (!FIELDS.includes(k)) out.push(`has an unknown field "${k}"`)
  if (typeof value.symbol !== 'string' || !SYMBOL.test(value.symbol)) out.push('needs a symbol in capitals')
  else if (fileName !== `${value.symbol}${extension}`) out.push(`must be named ${value.symbol}${extension}`)
  if (!isText(value.name, 160)) out.push('needs a name')
  for (const k of ['asOf', 'fetchedOn'] as const) {
    if (!isDay(value[k])) out.push(`needs ${k} as YYYY-MM-DD`)
    else if ((value[k] as string) > today) out.push(`has ${k} in the future`)
  }
  if (isDay(value.asOf) && isDay(value.fetchedOn) && value.asOf > value.fetchedOn) out.push('has asOf later than fetchedOn')
  if (!isHttps(value.sourceUrl)) out.push('needs an https sourceUrl')
  const tracked = extension === '.yaml'
  if (value.updated_date !== undefined || tracked) {
    // A day of slack on both sides, because the other dates are local days without a zone.
    if (!isMoment(value.updated_date)) out.push('needs updated_date as a time with its zone, such as 2026-12-27T22:45:00Z')
    else {
      const day = new Date(value.updated_date).toISOString().slice(0, 10)
      if (day > shiftDay(today, 1)) out.push('has updated_date in the future')
      if (isDay(value.fetchedOn) && day < shiftDay(value.fetchedOn, -1)) out.push('has updated_date earlier than fetchedOn')
    }
  }
  if (value.data_source !== undefined || tracked) {
    const list = value.data_source
    if (!Array.isArray(list) || !list.length || list.length > 50) out.push('needs data_source as a list of 1 to 50 sources')
    else {
      for (const s of list as unknown[]) {
        if (!isText(s, 500)) out.push('has an empty or unusable entry in data_source')
        else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !isHttps(s)) out.push(`has a data_source that is not an https address: ${s.slice(0, 80)}`)
      }
      if (new Set(list).size !== list.length) out.push('lists a data_source twice')
      if (isHttps(value.sourceUrl) && !list.includes(value.sourceUrl)) out.push('needs its sourceUrl in data_source too')
    }
  }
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
