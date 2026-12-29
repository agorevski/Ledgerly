import { pct } from '@/core/money'
import type { Cents, ExposureDimension, ExposureProfile, Holding, ISODate, LedgerData } from '@/core/types'
import { EXPOSURE_KEYS } from '@/data/exposure'
import { SLACK } from '@/data/exposure-format'
import { NOT_APPLICABLE, type ExposureBreakdown, type ExposureReport, type ExposureSlice, type ExposureView } from '@/engine'
import { numberText, parseNumber } from '../accounts/logic'
import { tableCsv, type Column } from '../reports/logic'

/* Rows on screen */

export type Source = ExposureSlice['sources'][number]
export interface Row {
  key: string
  label: string
  value: Cents
  /** Share of the value the breakdown applies to, so bond views add up to 100% of bonds. */
  share: number
  /** 'na' is value the question does not apply to, such as the sector of cash. */
  kind: 'known' | 'tail' | 'na' | 'unknown'
  sources: Source[]
  /** The rows grouped into "Other". */
  children?: Row[]
}
export const TAIL = '__tail'
const KEEP = 8

export const isKnown = (s: ExposureSlice) => !s.unknown && s.key !== NOT_APPLICABLE
/** Slices that answer the question, largest first. */
export const knownSlices = (b: ExposureBreakdown) => b.slices.filter((s) => isKnown(s) && s.value > 0).sort((x, y) => y.value - x.value)

const labelOf = (s: ExposureSlice, view: ExposureView) => {
  if (s.unknown) return view === 'company' ? 'Unknown, companies not listed' : 'Unknown'
  if (s.key !== NOT_APPLICABLE) return s.label
  if (view === 'taxTreatment') return 'Not an investment account'
  if (view === 'institution') return 'No institution'
  return view === 'region' || view === 'country' || view === 'company' || view === 'currency' ? 'Not applicable, such as cash' : 'Not applicable, such as bonds and cash'
}
const row = (s: ExposureSlice, b: ExposureBreakdown): Row => ({
  key: s.key, label: labelOf(s, b.view), value: s.value, share: b.base ? s.value / b.base : 0, sources: s.sources,
  kind: s.unknown ? 'unknown' : s.key === NOT_APPLICABLE ? 'na' : 'known',
})

/** Known slices largest first, then the grouped tail, then what does not apply, then the unknown remainder. */
export const rowsOf = (b: ExposureBreakdown, many: string, keep = KEEP): Row[] => {
  const all = b.slices.filter((s) => s.value > 0).map((s) => row(s, b))
  const known = all.filter((r) => r.kind === 'known').sort((x, y) => y.value - x.value)
  const rest = [...all.filter((r) => r.kind === 'na'), ...all.filter((r) => r.kind === 'unknown')]
  // One leftover row is as short as a group of one.
  if (known.length <= keep + 1) return [...known, ...rest]
  const children = known.slice(keep)
  const value = children.reduce((s, r) => s + r.value, 0)
  return [
    ...known.slice(0, keep),
    { key: TAIL, label: `Other (${children.length} smaller ${many})`, value, share: b.base ? value / b.base : 0, kind: 'tail', sources: [], children },
    ...rest,
  ]
}

/** 0.996 must not read as 100% while something is unknown. */
export const knownText = (ratio: number): string => {
  const p = ratio * 100
  if (p >= 99.95) return '100%'
  if (p > 99) return `${(Math.floor(p * 10) / 10).toFixed(1)}%`
  return p > 0 && p < 1 ? 'Under 1%' : `${Math.round(p)}%`
}

export const breakdownCsv = (b: ExposureBreakdown, label: string, total: Cents): string => {
  const rows = rowsOf(b, '', Infinity)
  const bonds = b.view === 'creditQuality' || b.view === 'maturity'
  const columns: Column<Row>[] = [
    { key: 'label', label, value: (r) => r.label },
    { key: 'value', label: 'Value', kind: 'money', value: (r) => r.value },
    ...(bonds ? [{ key: 'base', label: 'Share of bonds', kind: 'percent' as const, value: (r: Row) => r.share }] : []),
    { key: 'share', label: 'Share of total', kind: 'percent', value: (r) => (total ? r.value / total : 0) },
    { key: 'sources', label: 'Comes from', value: (r) => r.sources.map((s) => s.label).join('; ') },
  ]
  return tableCsv(columns, rows, ['Total', b.base, ...(bonds ? [b.base ? 1 : 0] : []), total ? b.base / total : 0, ''])
}

/** Industries that belong to a sector, plus what is left of the sector when its industries are only partly known. */
export const withIndustries = (rows: Row[], industry: ExposureBreakdown, sectorOf: (industry: string) => string | undefined): Row[] => {
  const add = (r: Row): Row => {
    if (r.kind === 'tail') return { ...r, children: r.children!.map(add) }
    if (r.kind !== 'known') return r
    const inside = knownSlices(industry).filter((s) => sectorOf(s.key) === r.key).map((s) => row(s, industry))
    if (!inside.length) return r
    const left = r.value - inside.reduce((s, x) => s + x.value, 0)
    // Funds round each figure, so a few basis points left over are not worth a row.
    return { ...r, children: left / industry.base > 0.0005 ? [...inside, { key: 'rest', label: 'Industry unknown', value: left, share: left / industry.base, kind: 'unknown', sources: [] }] : inside }
  }
  return rows.map(add)
}

/* Plain answers */

const isDirect = (data: LedgerData, id: string) => {
  const c = data.holdings.find((h) => h.id === id)?.exposure?.companies
  return c?.length === 1 && c[0].weight > 0.999
}
/** How much of a company is owned as shares of its own, and how much sits inside funds. */
export const ownership = (sources: Source[], data: LedgerData) => {
  const direct = sources.filter((s) => isDirect(data, s.id))
  const funds = sources.filter((s) => !isDirect(data, s.id))
  const sum = (l: Source[]) => l.reduce((t, s) => t + s.value, 0)
  return { direct: sum(direct), funds: sum(funds), fundCount: funds.length }
}
export const ownershipText = (r: { value: Cents; share: number; sources: Source[] }, data: LedgerData): string => {
  const o = ownership(r.sources, data)
  const part = (v: Cents) => pct(r.value ? (r.share * v) / r.value : 0, 1)
  if (!o.funds) return 'held directly'
  const funds = o.fundCount === 1 ? 'a fund' : `${o.fundCount} funds`
  return o.direct ? `${part(o.direct)} held directly and ${part(o.funds)} through ${funds}` : `held through ${funds}`
}

export type Market = 'us' | 'developed' | 'emerging' | 'other'
const marketOf = (region: string): Market => EXPOSURE_KEYS.region.find((k) => k.key === region)?.market ?? 'other'
export const markets = (b: ExposureBreakdown): Record<Market, number> => {
  const out: Record<Market, number> = { us: 0, developed: 0, emerging: 0, other: 0 }
  for (const s of knownSlices(b)) out[marketOf(s.key)] += s.value / b.base
  return out
}

export const sectorOf = (industry: string): string | undefined => {
  const group = EXPOSURE_KEYS.industry.find((k) => k.key === industry)?.group
  return group === undefined ? undefined : EXPOSURE_KEYS.sector.find((s) => s.key === group || s.label === group)?.key
}

/** One or two sentences that answer the question behind a view. */
export const answer = (view: ExposureView, report: ExposureReport, data: LedgerData): string => {
  const b = report.breakdowns[view]
  const [first, second] = knownSlices(b).map((s) => ({ ...s, share: s.value / b.base }))
  const lost = b.slices.filter((s) => s.unknown).reduce((t, s) => t + s.value, 0) / (b.base || 1)
  const unknown = lost >= 0.0005 ? ` ${pct(lost, 1)} is unknown.` : ''
  if (!b.base) return view === 'creditQuality' || view === 'maturity' ? 'You hold no bonds that we know of.' : 'There is nothing here yet.'
  if (!first) return b.classified === 1 ? 'This does not apply to anything you hold here.' : `We do not know yet.${unknown}`
  const p = pct(first.share, 1)
  const next = second ? `, followed by ${second.label} at ${pct(second.share, 1)}` : ''
  switch (view) {
    case 'company': return `${first.label} is your largest company at ${p}${ownership(first.sources, data).direct && ownership(first.sources, data).funds ? ':' : ','} ${ownershipText(first, data)}.${unknown ? `${unknown.slice(0, -1)}, mostly because funds list only their largest holdings.` : ''}`
    case 'region': {
      const m = markets(b)
      return `${pct(m.us, 1)} is in the US, ${pct(m.developed, 1)} in other developed markets and ${pct(m.emerging, 1)} in emerging markets.${unknown}`
    }
    case 'country': return `${first.label} is your largest country at ${p}${next}.${unknown}`
    case 'sector': {
      const inside = knownSlices(report.breakdowns.industry).find((s) => sectorOf(s.key) === first.key)
      return `${first.label} is your largest sector at ${p}.${inside ? ` ${inside.label} is the largest industry inside it, at ${pct(inside.share, 1)} of everything here.` : ''}${unknown}`
    }
    case 'industry': return `${first.label} is your largest industry at ${p}${next}.${unknown}`
    case 'currency': return `${p} is in ${first.label}${next}.${unknown}`
    case 'marketCap': return `${first.label} companies are the largest group at ${p}${next.replace(/ by \w/, (c) => c.toLowerCase())}.${unknown}`
    case 'style': return `${first.label} is the largest style at ${p}${next.replace(/ by \w/, (c) => c.toLowerCase())}.${unknown}`
    case 'creditQuality': return `${p} of your bonds are ${/^[ABC]/.test(first.label) ? 'rated ' : ''}${first.label}${next}.${unknown}`
    case 'maturity': return `${p} of your bonds are repaid in ${first.label.toLowerCase()}${next.toLowerCase()}.${unknown}`
    case 'assetClass': return `Your largest asset class is ${first.label}, at ${p}${next}.${unknown}`
    case 'taxTreatment': return `${p} is ${first.label.toLowerCase()}${second ? ` and ${pct(second.share, 1)} is ${second.label.toLowerCase()}` : ''}.${unknown}`
    case 'account': return `${first.label} holds the most, at ${p}${next}.`
    case 'institution': return `${first.label} holds the most, at ${p}${next}.${unknown}`
  }
}

/* Limits */

export type LimitView = 'company' | 'sector' | 'country'
/** Whole percentages. Null turns a limit off. */
export type Limits = Record<LimitView, number | null>
export const LIMIT_VIEWS: LimitView[] = ['company', 'sector', 'country']
export const DEFAULT_LIMITS: Limits = { company: 10, sector: 35, country: 80 }

export const readLimits = (saved: Partial<Limits> | undefined): Limits => {
  const read = (k: LimitView) => {
    const v = saved?.[k]
    return v === null || (typeof v === 'number' && v > 0 && v <= 100) ? v : DEFAULT_LIMITS[k]
  }
  return { company: read('company'), sector: read('sector'), country: read('country') }
}

export interface Breach { view: LimitView; key: string; label: string; share: number; limit: number }
/** Anything known to be over a limit, furthest over first. Unknown value could only push a share higher. */
export const breaches = (report: ExposureReport, limits: Limits): Breach[] =>
  LIMIT_VIEWS.flatMap((view) => {
    const limit = limits[view]
    if (limit === null) return []
    return report.breakdowns[view].slices.filter((s) => isKnown(s) && s.share * 100 > limit + 1e-9)
      .map((s) => ({ view, key: s.key, label: s.label, share: s.share, limit }))
  }).sort((a, b) => b.share * 100 / b.limit - a.share * 100 / a.limit)

/* Classification */

export interface WeightRow { key: string; text: string }
export type DimensionId = ExposureDimension | 'companies'
/** One part of a profile. */
export type PartId = DimensionId | 'cost'
export interface Draft {
  weights: Partial<Record<DimensionId, WeightRow[]>>
  expense: string
  asOf?: ISODate
  /** Which parts came from a similar fund. They stay marked until they are cleared or replaced, whatever else is entered. */
  similar?: { parts: PartId[]; note?: string }
}

const percent = (fraction: number, digits = 8) => numberText(Number((fraction * 100).toFixed(digits)))
export const toDraft = (p?: ExposureProfile): Draft => {
  const rows = (list?: { key: string; weight: number }[]) => list?.map((w) => ({ key: w.key, text: percent(w.weight) }))
  const weights: Draft['weights'] = {}
  for (const [k, list] of Object.entries(p?.weights ?? {})) weights[k as ExposureDimension] = rows(list)
  if (p?.companies) weights.companies = rows(p.companies)
  const draft: Draft = { weights, expense: p?.expenseRatio === undefined ? '' : percent(p.expenseRatio), asOf: p?.asOf }
  // A stored profile does not say which parts were entered since, so all of them may be the similar fund's.
  if (p?.basis === 'similar-fund') draft.similar = { parts: ([...Object.keys(weights), 'cost'] as PartId[]).filter((id) => isFilled(draft, id)), ...(p.note ? { note: p.note } : {}) }
  return draft
}

/** `replaced` are parts entered anew as a whole, rather than changed in places. A new cost always is. */
export const editDraft = (draft: Draft, patch: Partial<Draft>, replaced: PartId[] = []): Draft => {
  const next = { ...draft, ...patch }
  if (!draft.similar) return next
  const parts = draft.similar.parts.filter((id) => !replaced.includes(id) && isFilled(next, id) && !(id === 'cost' && next.expense !== draft.expense))
  return { ...next, similar: parts.length ? { ...draft.similar, parts } : undefined }
}

/** What a published file may add up to: its figures are rounded. The extra is for the arithmetic. */
const MOST = 100 * (1 + SLACK) + 1e-6
export interface Tally {
  /** Percent. */
  known: number
  unknown: number
  over: boolean
  /** Rows whose text is not a percentage from 0 to 100, and named rows left without one. */
  invalid: number[]
  duplicate: number[]
}
const used = (r: WeightRow) => r.text.trim() !== '' || r.key.trim() !== ''
export const isFilled = (d: Draft, id: PartId) => (id === 'cost' ? d.expense.trim() !== '' : !!d.weights[id]?.some(used))
export const tally = (rows: WeightRow[] = []): Tally => {
  const seen = new Set<string>()
  const invalid: number[] = []
  const duplicate: number[] = []
  let known = 0
  rows.forEach((r, i) => {
    if (!used(r)) return
    const n = parseNumber(r.text)
    if (n === null || n < 0 || n > 100 || !r.key.trim()) invalid.push(i)
    if (n !== null && n > 0) known += n
    const id = r.key.trim().toLowerCase()
    if (id && seen.has(id)) duplicate.push(i)
    seen.add(id)
  })
  known = Number(known.toFixed(6))
  return { known, unknown: Math.max(0, Number((100 - known).toFixed(6))), over: known > MOST, invalid, duplicate }
}

/** The key when one entry covers the whole holding; 'mixed' for anything else that is filled in. */
export const single = (rows: WeightRow[] = []): { key: string } | 'mixed' | null => {
  const filled = rows.filter((r) => r.key.trim() && (parseNumber(r.text) ?? 0) > 0)
  if (!filled.length) return null
  return filled.length === 1 && parseNumber(filled[0].text)! >= 99.95 ? { key: filled[0].key } : 'mixed'
}

export const expenseError = (text: string): string | null => {
  if (!text.trim()) return null
  const n = parseNumber(text)
  return n === null || n < 0 || n > 20 ? 'Enter a yearly cost between 0 and 20%.' : null
}

/** Entered or edited figures, so they carry no published source. Those of a similar fund stay marked. Null when nothing has been filled in, so the holding goes back to being unclassified. */
export const toProfile = (d: Draft): ExposureProfile | null => {
  const list = (rows: WeightRow[] = []) => {
    const l = rows.map((r) => ({ key: r.key.trim(), weight: Number(((parseNumber(r.text) ?? 0) / 100).toFixed(10)) })).filter((r) => r.key && r.weight > 0).sort((a, b) => b.weight - a.weight)
    const sum = l.reduce((s, r) => s + r.weight, 0)
    return sum > 1 ? l.map((r) => ({ ...r, weight: r.weight / sum })) : l
  }
  const weights: ExposureProfile['weights'] = {}
  for (const [k, rows] of Object.entries(d.weights)) {
    const l = list(rows)
    if (k !== 'companies' && l.length) weights[k as ExposureDimension] = l
  }
  const companies = list(d.weights.companies)
  const cost = d.expense.trim() ? parseNumber(d.expense) : null
  if (!Object.keys(weights).length && !companies.length && cost === null) return null
  const similar = d.similar?.parts.some((id) => (id === 'cost' ? cost !== null : id === 'companies' ? companies.length > 0 : !!weights[id]))
  return {
    weights, source: 'user',
    ...(companies.length ? { companies } : {}),
    ...(cost !== null ? { expenseRatio: Number((cost / 100).toFixed(10)) } : {}),
    ...(d.asOf ? { asOf: d.asOf } : {}),
    ...(similar ? { basis: 'similar-fund', ...(d.similar!.note ? { note: d.similar!.note } : {}) } : {}),
  }
}

/** A starting guess for the dialog: one company, or something that holds many. */
export const looksLikeFund = (h: Holding, hasReference: boolean): boolean => {
  const p = h.exposure
  if (p) {
    if (p.companies?.length === 1 && p.companies[0].weight > 0.999) return false
    if ((p.companies?.length ?? 0) > 1 || p.expenseRatio !== undefined || Object.values(p.weights).some((l) => l.length > 1)) return true
  }
  return hasReference || !['us-stock', 'intl-stock', 'crypto', 'cash'].includes(h.assetClass) || /\b(fund|etf|etn|index|trust|portfolio|target|market|admiral|ucits)\b/i.test(h.name)
}

export const nameOf = (h: Holding) => h.symbol || h.name
export const isSimilar = (h: Holding) => h.exposure?.basis === 'similar-fund'
export const classifyLabel = (h: Holding) => (h.exposure ? 'Re-classify' : 'Classify')

/** Other holdings of the same security, such as one fund in two accounts. */
export const twins = (h: Holding, all: Holding[]): Holding[] =>
  h.symbol.trim() ? all.filter((x) => x.id !== h.id && x.symbol.trim().toUpperCase() === h.symbol.trim().toUpperCase()) : []

