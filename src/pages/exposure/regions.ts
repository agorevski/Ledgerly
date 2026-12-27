import { pct } from '@/core/money'
import type { ExposureReport } from '@/engine'
import { knownSlices, markets } from './logic'
import type { Part } from './parts'

const LABEL = { us: 'US', developed: 'Other developed', emerging: 'Emerging', other: 'Other' }
const COLOR = { us: 'var(--accent)', developed: 'var(--info)', emerging: 'var(--expense)', other: 'var(--border-strong)' }

/** US, other developed, emerging, not applicable and unknown. */
export const marketParts = (report: ExposureReport): Part[] => {
  const b = report.breakdowns.region
  const m = markets(b)
  const unknown = 1 - b.classified
  const known = (Object.keys(LABEL) as (keyof typeof LABEL)[]).map((k) => ({ key: k, label: LABEL[k], share: m[k], color: COLOR[k] }))
  const na = b.classified - known.reduce((s, p) => s + p.share, 0)
  return [
    ...known, { key: 'na', label: 'Not applicable', share: na, color: '#7d8590' }, { key: 'unknown', label: 'Unknown', share: unknown, unknown: true },
  ].filter((p) => p.share > 0.00005)
}
export const internationalText = (report: ExposureReport) => {
  const { us: _, ...rest } = markets(report.breakdowns.region)
  const abroad = Object.values(rest).reduce((s, v) => s + v, 0)
  return knownSlices(report.breakdowns.region).length ? `International is ${pct(abroad, 1)} in all.` : ''
}
