import { expect, it } from 'vitest'
import type { ExposureProfile, Holding } from '@/core/types'
import { createSampleData } from '@/data'
import { builtInReferences } from '@/data/exposure'
import { validateLedger } from '@/data/export'
import { editDraft, tally, toDraft, toProfile } from './logic'
import { accept, isSuggested, launchList, mergeDraft, oldReport, refreshedText, sameProfile, whatsNew } from './published'

const reference = (over: Partial<ExposureProfile> = {}): ExposureProfile => ({
  source: 'reference', asOf: '2026-11-30', sourceUrl: 'https://example.com/f', weights: { region: [{ key: 'us', weight: 0.6 }, { key: 'japan', weight: 0.4 }] }, ...over,
})
const own = (over: Partial<ExposureProfile> = {}): ExposureProfile => ({ source: 'user', weights: {}, ...over })
const holding = (id: string, symbol: string, exposure?: ExposureProfile, name = `${symbol} Fund`): Holding =>
  ({ id, symbol, name, accountId: 'a', assetClass: 'us-stock', color: '', prices: [], ...(exposure ? { exposure } : {}) })

it('replaces only what the published data covers, and then marks what came from a similar fund', () => {
  const mine = toDraft(own({ asOf: '2026-09-30', expenseRatio: 0.001, weights: { region: [{ key: 'uk', weight: 1 }], sector: [{ key: 'energy', weight: 1 }] } }))
  const { draft, kept } = mergeDraft(mine, reference({ basis: 'similar-fund', note: 'Another fund.' }))
  expect(kept).toEqual(['sector', 'cost'])
  expect(toProfile(draft)).toEqual({ source: 'user', basis: 'similar-fund', note: 'Another fund.', asOf: '2026-09-30', expenseRatio: 0.001, weights: { region: reference().weights.region, sector: [{ key: 'energy', weight: 1 }] } })
})

it('does not date kept figures when their date is unknown', () => {
  expect(mergeDraft(toDraft(own({ expenseRatio: 0.001 })), reference()).draft.asOf).toBeUndefined()
})

it('is a plain copy when only blank rows or covered parts would be replaced', () => {
  const { draft, kept } = mergeDraft({ weights: { sector: [{ key: '', text: '' }], region: [{ key: 'uk', text: '5' }] }, expense: ' ' }, reference())
  expect(kept).toEqual([])
  expect(draft).toEqual(toDraft(reference()))
})

it('compares profiles whatever their order, including what the figures are based on', () => {
  const p = reference()
  expect(sameProfile(p, { ...p, weights: { region: [...p.weights.region!].reverse() } })).toBe(true)
  expect(sameProfile(p, { ...p, basis: 'similar-fund', note: 'n' })).toBe(false)
  expect(sameProfile(undefined, p)).toBe(false)
})

it('offers published data for unclassified and outdated holdings, and never for own or sample figures', () => {
  const published = { NEW: reference(), OLD: reference(), SAME: reference(), MINE: reference(), DEMO: reference() } as Record<string, ExposureProfile>
  const stored = reference({ asOf: '2026-12-15', expenseRatio: 0.001 })
  const { offers, own: mine } = whatsNew([
    holding('1', 'NEW'), holding('2', 'OLD', stored), holding('3', 'SAME', reference()), holding('4', 'MINE', own()), holding('5', 'DEMO', { ...own(), source: 'sample' }), holding('6', 'NONE'),
  ], (s) => published[s])
  expect(offers.map((o) => o.holding.id)).toEqual(['1', '2'])
  expect(offers[1]).toMatchObject({ lost: ['cost'], older: true })
  expect(offers.map(isSuggested)).toEqual([true, false])
  expect(mine.map((h) => h.id)).toEqual(['4'])
  const [done] = accept(offers)
  expect(done.exposure).toEqual(published.NEW)
  expect(done.exposure).not.toBe(published.NEW)
})

it('leaves figures of a similar fund unticked until they have been accepted once', () => {
  const similar = reference({ basis: 'similar-fund', note: 'Another fund.' })
  const { offers } = whatsNew([holding('1', 'A'), holding('2', 'A', { ...similar, asOf: '2026-10-31' }), holding('3', 'A', reference({ asOf: '2026-10-31' }))], () => similar)
  expect(offers.map(isSuggested)).toEqual([false, true, false])
})

it('lists each usable symbol once and says what it leaves out', () => {
  expect(launchList([holding('1', 'vti '), holding('2', 'VTI'), holding('3', '', undefined, 'My house fund'), holding('4', 'A B'), holding('5', 'PLAN-1', undefined, ' ')])).toEqual({
    symbols: [{ symbol: 'VTI', name: 'vti  Fund' }, { symbol: 'PLAN-1', name: 'PLAN-1' }], skipped: ['My house fund', 'A B'],
  })
})

it('says what a refresh means for one holding', () => {
  expect(refreshedText('VTI', undefined, undefined)).toContain('no published data')
  expect(refreshedText('VTI', undefined, reference())).toContain('Found')
  expect(refreshedText('VTI', reference(), reference())).toContain('Nothing has changed')
  expect(refreshedText('VTI', reference(), reference({ asOf: '2026-12-20' }))).toContain('has changed')
})

it('keeps the similar fund mark until everything copied from it is cleared or replaced', () => {
  const similar = reference({ basis: 'similar-fund', note: 'Another fund.', expenseRatio: 0.001 })
  const label = { basis: 'similar-fund', note: 'Another fund.' }
  const sector = [{ key: 'energy', text: '100' }]
  let d = editDraft(toDraft(similar), { weights: { region: [{ key: 'us', text: '61' }] } })
  expect(toProfile(d)).toMatchObject({ source: 'user', ...label })
  d = editDraft(d, { weights: { ...d.weights, sector } })
  d = editDraft(d, { expense: '0.2' })
  expect(toProfile(d)).toMatchObject(label)
  expect(toProfile(toDraft(toProfile(d)!))).toEqual(toProfile(d))

  const cleared = editDraft(d, { weights: { sector } })
  expect(toProfile(cleared)).not.toHaveProperty('basis')
  expect(toProfile(editDraft(d, { weights: { ...d.weights, region: [{ key: 'uk', text: '100' }] } }, ['region']))).not.toHaveProperty('basis')
  expect(toProfile(mergeDraft(d, reference()).draft)).not.toHaveProperty('basis')
  expect(toProfile(mergeDraft(toDraft(similar), reference()).draft)).toMatchObject(label)
})

it('drops a calculated basis once figures are entered', () => {
  expect(toProfile(editDraft(toDraft(reference({ basis: 'calculated', note: 'From its funds.' })), { expense: '1' }))).not.toHaveProperty('basis')
})

it('can save and back up every published profile, copied or edited, up to the most a file may add up to', () => {
  const data = createSampleData('2026-12-27')
  const most = reference({ weights: { region: [{ key: 'us', weight: 0.6 }, { key: 'japan', weight: 0.405 }] }, basis: 'similar-fund', note: 'Another fund.' })
  const holdings = [...Object.values(builtInReferences()), most].flatMap((p, i) => {
    const draft = toDraft(p)
    for (const rows of Object.values(draft.weights)) expect(tally(rows)).toMatchObject({ over: false, invalid: [], duplicate: [] })
    return [p, toProfile(draft)!].map((exposure, j) => ({ ...data.holdings[0], id: `profile-${i}-${j}`, exposure }))
  })
  expect(validateLedger({ ...data, holdings: [...data.holdings, ...holdings] }).errors).toEqual([])
  expect(tally([{ key: 'us', text: '60' }, { key: 'japan', text: '40.6' }]).over).toBe(true)
})

it('warns about an annual report once the next one should have been filed', () => {
  const from = (form: string, period: string) => reference({ note: `One company. Figures are from its ${form} for the period ending ${period}. Country is its head office.` })
  const old = (p: ExposureProfile | undefined, today: string) => oldReport(p, today)
  expect(old(from('10-K', '2025-12-31'), '2027-03-31')).toBeNull()
  expect(old(from('10-K', '2025-12-31'), '2027-04-01')).toEqual({ form: '10-K', period: '2025-12-31' })
  expect(old(from('20-F', '2025-12-31'), '2027-04-30')).toBeNull()
  expect(old(from('20-F', '2025-12-31'), '2027-05-01')).toEqual({ form: '20-F', period: '2025-12-31' })
  expect(old(reference({ asOf: '2020-12-31', note: 'Added up from the holdings in its SEC report (N-PORT).' }), '2027-01-01')).toBeNull()
  expect(old(undefined, '2027-01-01')).toBeNull()
})

it('recognises the annual report in the published data, whose wording comes from the fund data scripts', () => {
  expect(oldReport(builtInReferences().MSFT, '2099-01-01')?.form).toBe('10-K')
})
