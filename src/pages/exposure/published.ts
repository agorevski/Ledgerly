import { addMonths } from '@/core/dates'
import type { ExposureProfile, Holding, ISODate, LedgerData } from '@/core/types'
import { SYMBOL } from '@/data/exposure-format'
import type { Answer, FileProblem, LaunchSymbol } from '@/data/exposure-live'
import { positions } from '@/engine'
import { nameOf, isFilled, toDraft, type Draft, type PartId } from './logic'
import { DIMENSIONS } from './views'

type Find = (symbol: string) => ExposureProfile | undefined

export const andList = (names: string[], none = '') => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? none)
const PART_LABELS = new Map<PartId, string>([...DIMENSIONS.map((d) => [d.id, d.label.toLowerCase()] as const), ['companies', 'companies'], ['cost', 'cost']])
const PARTS = [...PART_LABELS.keys()]
export const partNames = (parts: PartId[]) => parts.map((p) => PART_LABELS.get(p)!)
/** The parts a profile says something about, in the order of the dialog. */
export const covers = (p: ExposureProfile): PartId[] =>
  PARTS.filter((id) => (id === 'cost' ? p.expenseRatio !== undefined : !!(id === 'companies' ? p.companies : p.weights[id])?.length))

const canonical = (p: ExposureProfile) => {
  const rows = (list: { key: string; weight: number }[] = []) => list.map((r) => [r.key, r.weight] as const).sort(([a], [b]) => (a < b ? -1 : 1))
  return JSON.stringify([
    p.source, p.asOf, p.sourceUrl, p.basis, p.note, p.expenseRatio, rows(p.companies), DIMENSIONS.map((d) => rows(p.weights[d.id])),
  ])
}
/** Whether two profiles say the same, whatever the order of their parts. */
export const sameProfile = (a?: ExposureProfile, b?: ExposureProfile) => a === b || (!!a && !!b && canonical(a) === canonical(b))

const joined = (a = '', b = '') => (a.includes(b) ? a : b.includes(a) ? b : `${a} ${b}`)
/**
 * Published figures over a form. Only what they cover is replaced. The date applies to all figures, so with something kept it
 * is the older of the two, and unknown when either is.
 */
export const mergeDraft = (draft: Draft, reference: ExposureProfile): { draft: Draft; kept: PartId[] } => {
  const covered = covers(reference)
  const kept = PARTS.filter((id) => !covered.includes(id) && isFilled(draft, id))
  const next = toDraft(reference)
  if (!kept.length) return { draft: next, kept }
  for (const id of kept) if (id !== 'cost') next.weights[id] = draft.weights[id]
  if (kept.includes('cost')) next.expense = draft.expense
  const similar = draft.similar?.parts.filter((id) => kept.includes(id)) ?? []
  if (similar.length) next.similar = { parts: [...(next.similar?.parts ?? []), ...similar], note: joined(next.similar?.note, draft.similar!.note) }
  next.asOf = draft.asOf && next.asOf ? [draft.asOf, next.asOf].sort()[0] : undefined
  return { draft: next, kept }
}

/** Months a company usually has to file each annual report after the period it covers. */
const FILED_AFTER = { '10-K': 3, '20-F': 4, '40-F': 3 }
export interface AnnualReport { form: keyof typeof FILED_AFTER; period: ISODate }
/**
 * The annual report behind a profile when it was filed more than a year ago, so the next one should be out. The form is only
 * named in the note that gather.py writes. The filing date is not stored, so it is estimated from the period: counting from
 * the period itself would warn for months before there is anything newer.
 */
export const oldReport = (p: Pick<ExposureProfile, 'note'> | undefined, today: ISODate): AnnualReport | null => {
  const found = /\bits (10-K|20-F|40-F) for the period ending (\d{4}-\d{2}-\d{2})/.exec(p?.note ?? '')
  if (!found) return null
  const report = { form: found[1] as AnnualReport['form'], period: found[2] }
  return addMonths(report.period, 12 + FILED_AFTER[report.form]) < today ? report : null
}

/** Holdings with shares now. */
export const currentHoldings = (data: LedgerData, today: ISODate): Holding[] => positions(data, today).filter((p) => p.shares > 0).map((p) => p.holding)

const symbolOf = (h: Holding) => h.symbol.trim().toUpperCase()
export const canLookUp = (h: Holding) => SYMBOL.test(symbolOf(h))
/** What an AI tool is told: each usable symbol once, with its name. Nothing about amounts or accounts. */
export const launchList = (holdings: Holding[]): { symbols: LaunchSymbol[]; skipped: string[] } => {
  const symbols = new Map<string, LaunchSymbol>()
  const skipped = new Set<string>()
  for (const h of holdings) {
    const symbol = symbolOf(h)
    if (!canLookUp(h)) skipped.add(nameOf(h).trim() || 'A holding without a name')
    else if (!symbols.has(symbol)) symbols.set(symbol, { symbol, name: h.name.trim() || symbol })
  }
  return { symbols: [...symbols.values()], skipped: [...skipped] }
}

export interface Offer {
  holding: Holding
  reference: ExposureProfile
  /** The published figures the holding has now. */
  stored?: ExposureProfile
  /** Parts it has now that the new figures lack. */
  lost: PartId[]
  /** The offered figures are dated before the ones it has. */
  older: boolean
}
export interface News {
  offers: Offer[]
  /** Holdings with the user's own figures, which are only mentioned. */
  own: Holding[]
}
/** Published data that could be used. Figures the user entered, and made-up sample figures, are never up for replacement. */
export const whatsNew = (holdings: Holding[], find: Find): News => {
  const offers: Offer[] = []
  const own: Holding[] = []
  for (const holding of holdings) {
    const reference = find(holding.symbol)
    const stored = holding.exposure
    if (!reference || stored?.source === 'sample') continue
    if (stored?.source === 'user') { own.push(holding); continue }
    if (stored && sameProfile(stored, reference)) continue
    const now = covers(reference)
    offers.push({ holding, reference, stored, lost: stored ? covers(stored).filter((id) => !now.includes(id)) : [], older: !!stored?.asOf && !!reference.asOf && reference.asOf < stored.asOf })
  }
  return { offers, own }
}

/** Ticked at first, unless it needs a second look: figures of another fund that were not accepted before, or a step back in time. */
export const isSuggested = (o: Offer) => !o.older && (o.reference.basis !== 'similar-fund' || o.stored?.basis === 'similar-fund')

/** The holdings as they become when offers are accepted. */
export const accept = (offers: Offer[]): Holding[] => offers.map((o) => ({ ...o.holding, exposure: structuredClone(o.reference) }))

export const OFFLINE = 'Ledgerly’s local server is not running, so this is not possible right now. Start Ledgerly from its folder on this computer, then try again.'
export const refreshError = (answer: Answer<FileProblem[]>): string | null =>
  answer.ok ? null
  : answer.offline ? 'Ledgerly’s local server is not running, so new files could not be read. Start Ledgerly from its folder on this computer, then refresh again. Until then it uses the published data it already has.'
  : `New files could not be read: ${answer.message}`

/** What a refresh means for the holding in the classify dialog. */
export const refreshedText = (symbol: string, before: ExposureProfile | undefined, after: ExposureProfile | undefined): string => {
  if (!after) return `There is no published data for ${symbol} yet.`
  if (!before) return `Found published data for ${symbol}. It is shown above, and your entries have not changed.`
  return sameProfile(before, after) ? `Nothing has changed for ${symbol}.` : `The published data for ${symbol} has changed. The new version is shown above, and your entries have not changed.`
}
