import type { Account, AssetClass, Cents, ExposureDimension, Holding, ISODate, LedgerData } from '@/core/types'
import { EXPOSURE_KEYS } from '@/data/exposure-keys'
import { positions } from './investments'
import { valuesAt } from './ledger'

export type ExposureView = ExposureDimension | 'assetClass' | 'company' | 'taxTreatment' | 'account' | 'institution'

export interface ExposureOptions {
  /** 'investments' covers investment accounts; 'net-worth' adds bank cash and assets. */
  scope: 'investments' | 'net-worth'
  /** Limits the scope to these accounts. */
  accountIds?: string[]
}

export interface ExposureSlice {
  key: string
  label: string
  value: Cents
  /** Share of report.total. */
  share: number
  /** The unclassified remainder, always last. */
  unknown?: boolean
  /** Holdings or accounts that contribute, largest first. */
  sources: { id: string; label: string; value: Cents }[]
}

export interface ExposureBreakdown {
  view: ExposureView
  slices: ExposureSlice[]
  /** Value the view applies to. Credit quality and maturity cover bonds only; the others cover the total. */
  base: Cents
  /** 0 to 1, share of base that is not unknown. "Not applicable" counts as known. 0 when base is 0. */
  classified: number
}

export interface ExposureReport {
  /** Gross assets in scope. Debts are excluded, so total − debts is the net value. */
  total: Cents
  debts: Cents
  breakdowns: Record<ExposureView, ExposureBreakdown>
  /**
   * Pairs of holdings with companies in common, largest first. The share is the sum of the smaller weight of each shared company.
   * Funds usually list only their top holdings, so the real overlap can be higher.
   */
  overlaps: { a: string; b: string; share: number; companies: string[] }[]
  costs: {
    annual: Cents
    /** Value-weighted cost of the holdings whose cost is known; null when none is. */
    ratio: number | null
    /** 0 to 1, share of fund value with a known cost. Shares of a single company have no fund cost and are left out. */
    covered: number
  }
  /** Holdings with no data at all for a dimension that applies to them, largest first. */
  unclassified: { holdingId: string; missing: ExposureDimension[] }[]
}

export const NOT_APPLICABLE = 'not-applicable'
const UNKNOWN = 'unknown'

const DIMENSIONS: ExposureDimension[] = ['region', 'country', 'sector', 'industry', 'currency', 'marketCap', 'style', 'creditQuality', 'maturity']
const VIEWS: ExposureView[] = ['assetClass', ...DIMENSIONS, 'company', 'taxTreatment', 'account', 'institution']
const BOND_ONLY: ExposureView[] = ['creditQuality', 'maturity']
const LABELS = new Map(DIMENSIONS.map((d) => [d, new Map(EXPOSURE_KEYS[d].map((k) => [k.key, k.label]))]))

/** Asked for only when the holding has no weights of its own, which always win. */
const DOES_NOT_APPLY: Partial<Record<AssetClass, ExposureView[]>> = {
  bond: ['sector', 'industry', 'marketCap', 'style'],
  crypto: ['region', 'country', 'sector', 'industry', 'currency', 'marketCap', 'style', 'company'],
  cash: ['region', 'country', 'sector', 'industry', 'marketCap', 'style', 'company'],
}
const CLASS_LABEL: Record<AssetClass, string> = {
  'us-stock': 'US stocks', 'intl-stock': 'International stocks', bond: 'Bonds', crypto: 'Crypto', cash: 'Cash', 'real-estate': 'Real estate', other: 'Other',
}
const TAX_LABEL = { taxable: 'Taxable', 'tax-deferred': 'Tax-deferred', 'tax-free': 'Tax-free' }

interface Weight { key: string; label: string; weight: number }
/** Unclassified parts carry no key, so no user-entered name can be mistaken for them. */
interface Part { kind: 'known' | 'not-applicable' | 'unknown'; key: string; label: string; value: Cents }

const fold = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/** Merges repeated keys and drops invalid rows. Published weights can add up to slightly over 1, so those are scaled back to 1. */
const clean = (rows: { key: string; weight: number }[] | undefined, id: (key: string) => string, label: (key: string) => string): Weight[] => {
  const map = new Map<string, Weight>()
  for (const { key: raw, weight } of rows ?? []) {
    if (!(weight > 0) || !Number.isFinite(weight) || !raw.trim()) continue
    const key = id(raw)
    const seen = map.get(key)
    if (seen) seen.weight += weight
    else map.set(key, { key, label: label(raw.trim()), weight })
  }
  const list = [...map.values()]
  const sum = list.reduce((s, w) => s + w.weight, 0)
  return sum > 1 ? list.map((w) => ({ ...w, weight: w.weight / sum })) : list
}

const profileOf = (h: Holding) => ({
  companies: clean(h.exposure?.companies, fold, (k) => k),
  weights: Object.fromEntries(DIMENSIONS.map((d) => [d, clean(h.exposure?.weights[d], (k) => k.trim(), (k) => LABELS.get(d)!.get(k) ?? k)])) as Record<ExposureDimension, Weight[]>,
})

/** Splits a value by weight into whole cents that add up to it exactly (largest remainder). What the weights leave over is unknown. */
const split = (value: Cents, weights: Weight[]): Part[] => {
  const rest = 1 - weights.reduce((s, w) => s + w.weight, 0)
  const rows = weights.map((w) => ({ part: { kind: 'known', key: w.key, label: w.label, value: 0 } as Part, exact: value * w.weight }))
  if (rest > 1e-9) rows.push({ part: { kind: 'unknown', key: UNKNOWN, label: '', value: 0 }, exact: value * rest })
  let left = value
  for (const r of rows) left -= r.part.value = Math.floor(r.exact)
  const order = [...rows].sort((a, b) => b.exact - Math.floor(b.exact) - (a.exact - Math.floor(a.exact)))
  for (let i = 0; left > 0; i = (i + 1) % order.length, left--) order[i].part.value++
  return rows.map((r) => r.part)
}
const whole = (kind: Part['kind'], value: Cents, key: string = kind, label = ''): Part[] => [{ kind, key, label, value }]

/** One holding, or the plain value of an account: its uninvested cash, bank balance or valuation. */
interface Item {
  id: string
  label: string
  value: Cents
  account: Account
  holding?: Holding
  profile?: ReturnType<typeof profileOf>
}

const partsOf = (view: ExposureView, { value, account, holding, profile }: Item, currency: string): Part[] => {
  switch (view) {
    case 'account': return whole('known', value, account.id, account.name)
    case 'institution': {
      const name = account.institution.trim()
      if (name) return whole('known', value, name, name)
      return whole(account.kind === 'asset' || account.kind === 'cash' ? 'not-applicable' : 'unknown', value)
    }
    case 'taxTreatment': {
      if (account.kind !== 'investment') return whole('not-applicable', value)
      const t = account.taxTreatment
      return t ? whole('known', value, t, TAX_LABEL[t]) : whole('unknown', value)
    }
    case 'assetClass':
      if (holding) return whole('known', value, holding.assetClass, CLASS_LABEL[holding.assetClass])
      return account.kind === 'asset' ? whole('known', value, 'other-assets', 'Property and other assets') : whole('known', value, 'cash', CLASS_LABEL.cash)
  }
  if (!holding || !profile) {
    if (BOND_ONLY.includes(view)) return []
    return view === 'currency' ? whole('known', value, currency, LABELS.get('currency')!.get(currency) ?? currency) : whole('not-applicable', value)
  }
  const weights = view === 'company' ? profile.companies : profile.weights[view]
  if (BOND_ONLY.includes(view) && holding.assetClass !== 'bond') {
    // A mixed fund's bond part is only known through these weights, so only that part joins the base.
    return split(value, weights).filter((p) => p.kind === 'known')
  }
  if (!weights.length && DOES_NOT_APPLY[holding.assetClass]?.includes(view)) return whole('not-applicable', value)
  return split(value, weights)
}

const breakdown = (view: ExposureView, items: Item[], total: Cents, currency: string): ExposureBreakdown => {
  const slices = new Map<string, ExposureSlice & { kind: Part['kind'] }>()
  let base = 0
  let unknown = 0
  for (const item of items) {
    for (const p of partsOf(view, item, currency)) {
      if (!p.value) continue
      base += p.value
      if (p.kind === 'unknown') unknown += p.value
      const id = `${p.kind}:${p.key}`
      let slice = slices.get(id)
      if (!slice) {
        const label = p.kind === 'known' ? p.label : p.kind === 'not-applicable' ? 'Not applicable' : view === 'company' ? 'Companies not listed' : 'Unclassified'
        slices.set(id, (slice = { kind: p.kind, key: p.key, label, value: 0, share: 0, sources: [], ...(p.kind === 'unknown' ? { unknown: true } : {}) }))
      }
      slice.value += p.value
      slice.sources.push({ id: item.id, label: item.label, value: p.value })
    }
  }
  const rank = { known: 0, 'not-applicable': 1, unknown: 2 }
  return {
    view, base, classified: base ? (base - unknown) / base : 0,
    slices: [...slices.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || b.value - a.value)
      .map(({ kind: _, ...s }) => ({ ...s, share: s.value / total, sources: s.sources.sort((a, b) => b.value - a.value) })),
  }
}

const overlapsOf = (items: Item[]): ExposureReport['overlaps'] => {
  const out: ExposureReport['overlaps'] = []
  items.forEach((a, i) => {
    for (const b of items.slice(i + 1)) {
      const other = new Map(b.profile!.companies.map((c) => [c.key, c.weight]))
      const shared = a.profile!.companies.flatMap((c) => (other.has(c.key) ? [{ label: c.label, weight: Math.min(c.weight, other.get(c.key)!) }] : []))
        .sort((x, y) => y.weight - x.weight)
      if (shared.length) out.push({ a: a.id, b: b.id, share: Math.min(1, shared.reduce((s, c) => s + c.weight, 0)), companies: shared.map((c) => c.label) })
    }
  })
  return out.sort((x, y) => y.share - x.share)
}

const costsOf = (items: Item[]): ExposureReport['costs'] => {
  let annual = 0
  let known = 0
  let funds = 0
  for (const { value, holding, profile } of items) {
    const rate = holding!.exposure?.expenseRatio
    if (rate === undefined) {
      const single = profile!.companies.length === 1 && profile!.companies[0].weight > 0.999
      if (!single) funds += value
      continue
    }
    annual += value * rate
    known += value
    funds += value
  }
  return { annual: Math.round(annual), ratio: known ? annual / known : null, covered: funds ? known / funds : 0 }
}

/** What the money is really exposed to, looking through funds to the companies, places and currencies they hold. */
export const exposure = (data: LedgerData, today: ISODate, options: ExposureOptions): ExposureReport => {
  const values = valuesAt(data, [today])[0]
  const held = positions(data, today)
  const items: Item[] = []
  let debts = 0
  data.accounts.forEach((account, i) => {
    if (options.scope === 'investments' && account.kind !== 'investment') return
    if (options.accountIds && !options.accountIds.includes(account.id)) return
    let rest = values[i]
    // An asset's valuation replaces everything else in it.
    if (account.kind !== 'asset') for (const p of held) if (p.holding.accountId === account.id && p.value > 0) {
      items.push({ id: p.holding.id, label: p.holding.symbol || p.holding.name, value: p.value, account, holding: p.holding, profile: profileOf(p.holding) })
      rest -= p.value
    }
    if (rest > 0) items.push({ id: account.id, label: account.name, value: rest, account })
    else debts -= rest
  })
  const total = items.reduce((s, x) => s + x.value, 0)
  const holdings = items.filter((x) => x.holding).sort((a, b) => b.value - a.value)
  return {
    total, debts: debts || 0,
    breakdowns: Object.fromEntries(VIEWS.map((v) => [v, breakdown(v, items, total, data.settings.currency)])) as Record<ExposureView, ExposureBreakdown>,
    overlaps: overlapsOf(holdings),
    costs: costsOf(holdings),
    unclassified: holdings.flatMap(({ id, holding, profile }) => {
      const missing = DIMENSIONS.filter((d) => !profile!.weights[d].length
        && (BOND_ONLY.includes(d) ? holding!.assetClass === 'bond' : !DOES_NOT_APPLY[holding!.assetClass]?.includes(d)))
      return missing.length ? [{ holdingId: id, missing }] : []
    }),
  }
}
