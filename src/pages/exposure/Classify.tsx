import { BookOpenCheck, Check, Download, Plus, TriangleAlert, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useToday } from '@/app'
import { put } from '@/core/store'
import type { ExposureProfile, Holding } from '@/core/types'
import { EXPOSURE_KEYS, findReference } from '@/data/exposure'
import type { Answer, FileProblem } from '@/data/exposure-live'
import type { ExposureView } from '@/engine'
import { Button, Checkbox, DatePicker, Dialog, IconButton, Segmented, Select, TextField, toastUndo } from '@/ui'
import { save as commit } from '../accounts/actions'
import { plural, useData } from '../accounts/shared'
import { classifyLabel, editDraft, expenseError, looksLikeFund, sectorOf, single, tally, toDraft, toProfile, twins, type DimensionId, type Draft, type PartId, type WeightRow } from './logic'
import { StackedBar } from './parts'
import { andList, canLookUp, covers, currentHoldings, mergeDraft, partNames, refreshedText, refreshError, sameProfile, whatsNew } from './published'
import { BasisNote, FileProblems, OldReportNote, PublishDialog, RefreshButton, SourceText, useReferences, useRefresh } from './Publish'
import { TAX_OPTIONS, withTax, type TaxChoice } from './tax'
import { DIMENSIONS } from './views'

const TABS: { id: DimensionId; label: string }[] = [...DIMENSIONS, { id: 'companies', label: 'Companies' }]
/** Short lists show every choice, so a fact sheet can be typed in from top to bottom. */
const FIXED = 14
const percentText = (n: number) => `${Number(n.toFixed(2))}%`
const MIXED = '__mixed'
const NONE = '__none'

export function ClassifyDialog({ holding, focus, onClose }: { holding: Holding; focus?: ExposureView; onClose: () => void }) {
  const data = useData()
  const today = useToday()
  const name = holding.symbol || holding.name
  const version = useReferences()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the version says when the answer may differ
  const reference = useMemo(() => findReference(holding.symbol), [holding.symbol, version])
  const covered = reference ? covers(reference) : []
  const account = data.accounts.find((a) => a.id === holding.accountId)!
  const others = twins(holding, data.holdings)
  const [mode, setMode] = useState<'single' | 'fund'>(looksLikeFund(holding, !!reference) ? 'fund' : 'single')
  /** Only a suggestion for a share that has not been classified: it is its own company. False once anything is edited. */
  const [suggested, setSuggested] = useState(!holding.exposure && mode === 'single' && holding.assetClass.endsWith('stock'))
  const [draft, setDraft] = useState<Draft>(() => {
    const d = toDraft(holding.exposure)
    if (suggested) d.weights.companies = [{ key: holding.name, text: '100' }]
    return d
  })
  /** The stored or copied profile, kept as it is until something is edited. */
  const [origin, setOrigin] = useState<ExposureProfile | undefined>(holding.exposure)
  const [edited, setEdited] = useState(!holding.exposure)
  const [tab, setTab] = useState<DimensionId>(() => (focus === 'company' ? 'companies' : TABS.find((t) => t.id === focus)?.id ?? 'region'))
  const [tax, setTax] = useState<TaxChoice>(account.taxTreatment ?? 'unset')
  const [together, setTogether] = useState(others.length > 0 && others.every((h) => !h.exposure))
  const [tried, setTried] = useState(false)
  /** The published figures put over the form, with what was kept, until the next edit. */
  const [merged, setMerged] = useState<{ reference: ExposureProfile; kept: PartId[] } | null>(null)
  const [publishing, setPublishing] = useState(false)
  const { busy, refresh } = useRefresh(today)
  const [refreshed, setRefreshed] = useState<{ outcome: Answer<FileProblem[]>; text: string } | null>(null)

  const change = (patch: Partial<Draft>, replaced?: PartId[]) => { setDraft((d) => editDraft(d, patch, replaced)); setEdited(true); setSuggested(false); setMerged(null) }
  const setRows = (id: DimensionId, rows: WeightRow[]) => change({ weights: { ...draft.weights, [id]: rows } })
  const preview = reference && mergeDraft(suggested ? toDraft() : draft, reference)
  const copy = () => {
    if (!reference || !preview) return
    const { draft: next, kept } = preview
    setDraft(next)
    // With something kept, these are the user's figures: a published source must not vouch for them.
    setOrigin(kept.length ? undefined : reference)
    setEdited(kept.length > 0)
    setSuggested(false)
    setMerged({ reference, kept })
    if (!covered.includes(tab)) setTab(TABS.find((t) => covered.includes(t.id))?.id ?? tab)
    if (Object.values(next.weights).some((l) => l.length > 1)) setMode('fund')
  }
  const clear = () => { setDraft({ weights: {}, expense: '' }); setOrigin(undefined); setEdited(true); setSuggested(false); setMerged(null) }
  const read = async () => {
    setRefreshed(null)
    const outcome = await refresh()
    const others = whatsNew(currentHoldings(data, today).filter((h) => h.id !== holding.id), findReference).offers.length
    const text = refreshedText(holding.symbol.trim().toUpperCase(), reference, findReference(holding.symbol))
    setRefreshed({ outcome, text: refreshError(outcome) ?? `${text}${others ? ` There is also something new for ${plural(others, 'other holding')}: choose Refresh on the Overview to see it.` : ''}` })
  }

  const bad = (id: DimensionId) => {
    const t = tally(draft.weights[id])
    return t.over || t.invalid.length > 0 || t.duplicate.length > 0
  }
  const cost = expenseError(draft.expense)
  const empty = !toProfile(draft)
  const inUse = !edited && sameProfile(origin, reference)
  const isMerged = !!merged?.kept.length && sameProfile(merged.reference, reference)
  const canPublish = canLookUp(holding)

  const submit = () => {
    setTried(true)
    const wrong = TABS.find((t) => bad(t.id))
    if (wrong) { setMode('fund'); setTab(wrong.id); return }
    if (cost) { setMode('fund'); return }
    const profile = edited ? toProfile(draft) : origin ?? null
    const apply = (h: Holding): Holding => {
      const { exposure: _, ...rest } = h
      return profile ? { ...rest, exposure: structuredClone(profile) } : rest
    }
    const rows = [holding, ...(together ? others : [])]
    commit('Classify holding', [
      ...rows.map((h) => put('holdings', apply(h))),
      ...(tax !== (account.taxTreatment ?? 'unset') ? [put('accounts', withTax(account, tax))] : []),
    ])
    onClose()
    toastUndo(profile ? `${name} classified` : `Classification of ${name} removed`)
  }

  const source = edited ? origin && origin.source !== 'user' ? 'edited' : 'user' : origin?.source
  return (<>
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} size="xl" className="exp-dialog" title={`${classifyLabel(holding)} ${name}`}
      description={holding.name !== name ? `${holding.name}, in ${account.name}` : `In ${account.name}`}
      footer={<>
        {!empty && <Button variant="danger-ghost" onClick={clear}>Clear all</Button>}
        <span className="grow" />
        <Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button>
      </>}
    >
      <div className="stack-sm">
        <section className={`exp-reference ${reference ? '' : 'is-empty'}`} aria-label="Published data">
          <div className="exp-reference-top">
            <BookOpenCheck size={19} aria-hidden />
            <div className="grow">
              {reference ? <>
                <span className="strong">Published breakdown for {holding.symbol.trim().toUpperCase()}</span>
                <span className="hint"><SourceText profile={reference} />. Covers {andList(partNames(covered), 'nothing yet')}.</span>
              </> : <>
                <span className="strong">No published breakdown yet</span>
                {!canPublish && <span className="hint">{holding.symbol.trim() ? 'This symbol cannot be looked up.' : 'Add a ticker or plan code to this holding to look one up.'}</span>}
              </>}
            </div>
            {reference && (inUse || isMerged
              ? <span className="exp-copied" role="status"><Check size={16} aria-hidden />{inUse ? 'In use' : 'Copied'}</span>
              : <Button size="sm" onClick={copy}>{preview?.kept.length ? 'Replace what it covers' : empty || suggested ? 'Copy it' : 'Replace with this'}</Button>)}
          </div>
          {reference && <BasisNote profile={reference} />}
          {reference && <OldReportNote profile={reference} />}
          {isMerged ? <p className="hint" role="status">Your {andList(partNames(merged.kept))} stayed, so this is saved as your own figures{draft.similar && ', marked as partly those of a similar fund'}. The date is {draft.asOf ? 'the older of the two' : 'not set, because it is not known for everything'}.</p>
            : !!preview?.kept.length && !inUse && <p className="hint">Your {andList(partNames(preview.kept))} would stay, because this does not cover {preview.kept.length === 1 ? 'it' : 'them'}.</p>}
          {canPublish && (
            <div className="row-wrap">
              <Button size="sm" icon={<Download size={15} aria-hidden />} onClick={() => setPublishing(true)}>Get published data</Button>
              <RefreshButton busy={busy} onClick={() => void read()} />
            </div>
          )}
          <div role="status" className="stack-sm">
            {refreshed && (refreshed.outcome.ok ? <p className="hint">{refreshed.text}</p> : <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>{refreshed.text}</span></p>)}
            {refreshed?.outcome.ok && <FileProblems list={refreshed.outcome.value} />}
          </div>
        </section>
        <div className="exp-mode">
          <Segmented label="What this is" value={mode} onChange={setMode} options={[{ value: 'single', label: 'One company or asset' }, { value: 'fund', label: 'Fund or mix' }]} />
          {source === 'sample' && <span className="hint">Made-up sample data</span>}
          {source === 'reference' && !inUse && <span className="hint">Copied from published data. <SourceText profile={origin!} /></span>}
          {source === 'edited' && <span className="hint">Changed from the {origin!.source === 'sample' ? 'sample' : 'published'} figures{origin!.basis === 'similar-fund' && ' of a similar fund'}</span>}
        </div>
        {!inUse && (draft.similar ? <BasisNote profile={{ source: edited ? 'user' : origin!.source, basis: 'similar-fund', note: draft.similar.note }} /> : source === 'reference' && <BasisNote profile={origin!} />)}
        {!inUse && source === 'reference' && <OldReportNote profile={origin!} />}
        {mode === 'single'
          ? <SingleForm holding={holding} draft={draft} onChange={(weights) => change({ weights: { ...draft.weights, ...weights } }, Object.keys(weights) as DimensionId[])} />
          : (
            <div className="exp-editor">
              <nav aria-label="Breakdowns" className="exp-tabs">
                {TABS.map((t) => {
                  const { known } = tally(draft.weights[t.id])
                  return (
                    <button key={t.id} type="button" aria-current={t.id === tab ? 'true' : undefined} className={bad(t.id) ? 'is-bad' : ''} onClick={() => setTab(t.id)}>
                      <span>{t.label}</span><span className="num">{bad(t.id) ? 'Check' : known ? percentText(known) : 'None'}</span>
                    </button>
                  )
                })}
              </nav>
              <WeightEditor key={tab} id={tab} rows={draft.weights[tab] ?? []} onChange={(rows) => setRows(tab, rows)} tried={tried} />
            </div>
          )}
        <hr className="divider exp-rule" />
        <div className="form-grid">
          {mode === 'fund' && <TextField label="Expense ratio" value={draft.expense} onChange={(expense) => change({ expense })} error={cost} suffix="% a year" inputMode="decimal" placeholder="Not set" />}
          <DatePicker label="Figures as of" value={draft.asOf} onChange={(asOf) => change({ asOf })} onClear={() => change({ asOf: undefined })} max={today} placeholder="Not set" />
          <Select label={`Tax treatment of ${account.name}`} value={tax} onChange={setTax} options={TAX_OPTIONS} hint="Applies to the whole account." />
        </div>
        {others.length > 0 && <Checkbox checked={together} onChange={setTogether} label={`Also apply to ${holding.symbol} in ${others.map((h) => data.accounts.find((a) => a.id === h.accountId)?.name).join(', ')}`} />}
      </div>
    </Dialog>
    {publishing && <PublishDialog holdings={[holding]} onClose={() => setPublishing(false)} />}
  </>)
}

function SingleForm({ holding, draft, onChange }: { holding: Holding; draft: Draft; onChange: (weights: Draft['weights']) => void }) {
  const bond = holding.assetClass === 'bond'
  const pick = (key: string): WeightRow[] => (key === NONE || !key.trim() ? [] : [{ key, text: '100' }])
  const company = single(draft.weights.companies)
  const dims = DIMENSIONS.filter((d) => (bond ? d.id !== 'marketCap' && d.id !== 'style' : !d.bond))
  return (
    <div className="form-grid">
      <TextField
        className="span" label={bond ? 'Issuer' : 'Company'} value={company === 'mixed' ? '' : company?.key ?? ''} onChange={(v) => onChange({ companies: v ? [{ key: v, text: '100' }] : [] })} maxLength={80}
        placeholder={company === 'mixed' ? `${plural(draft.weights.companies!.length, 'company', 'companies')}, edit as a fund` : 'Leave empty if there is none'} hint="Use the same name everywhere, so shares and funds add up together."
      />
      {dims.map((d) => {
        const now = single(draft.weights[d.id])
        const keys = EXPOSURE_KEYS[d.id]
        const value = now === 'mixed' ? MIXED : now?.key ?? NONE
        return (
          <Select
            key={d.id} label={d.label} value={value}
            onChange={(v) => {
              if (v === MIXED) return
              const next: Draft['weights'] = { [d.id]: pick(v) }
              // An industry belongs to one sector, so choosing it settles both.
              const sector = d.id === 'industry' ? sectorOf(v) : undefined
              if (sector) next.sector = pick(sector)
              onChange(next)
            }}
            options={[
              { value: NONE, label: 'Unknown' }, ...(value === MIXED ? [{ value: MIXED, label: 'Mixed, edit as a fund' }] : []),
              ...(now && now !== 'mixed' && !keys.some((k) => k.key === now.key) ? [{ value: now.key, label: now.key }] : []),
              ...keys.map((k) => ({ value: k.key, label: k.label, group: k.group })),
            ]}
          />
        )
      })}
    </div>
  )
}

function WeightEditor({ id, rows, onChange, tried }: { id: DimensionId; rows: WeightRow[]; onChange: (rows: WeightRow[]) => void; tried: boolean }) {
  const list = useRef<HTMLUListElement>(null)
  const adding = useRef(false)
  useLayoutEffect(() => {
    if (adding.current) list.current?.querySelector<HTMLElement>('li:last-child :is(input, button)')?.focus()
    adding.current = false
  }, [rows.length])
  const keys = id === 'companies' ? [] : EXPOSURE_KEYS[id]
  const fixed = id !== 'companies' && keys.length <= FIXED
  const t = tally(rows)
  const label = TABS.find((x) => x.id === id)!.label
  const bar = Math.max(t.known, 100)
  const add = () => {
    onChange([...rows, { key: '', text: '' }])
    adding.current = true
  }
  const set = (i: number, patch: Partial<WeightRow>) => onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)))
  const extra = fixed ? rows.filter((r) => r.key && !keys.some((k) => k.key === r.key)).map((r) => ({ key: r.key, label: r.key, group: undefined })) : []
  const setFixed = (key: string, text: string) => {
    const rest = rows.filter((r) => r.key !== key)
    const i = rows.findIndex((r) => r.key === key)
    onChange(!text ? rest : i < 0 ? [...rows, { key, text }] : rows.map((r, n) => (n === i ? { key, text } : r)))
  }
  const problem = (i: number) => {
    if (t.duplicate.includes(i)) return 'Already listed'
    if (!t.invalid.includes(i)) return null
    const r = rows[i]
    if (!r.key.trim()) return tried ? 'Choose what this is' : null
    return r.text.trim() || tried ? 'Enter 0 to 100' : null
  }
  return (
    <div className="exp-weights">
      <div className="exp-tally" role="status">
        <div className="between">
          <span className={`strong ${t.over ? 'text-negative' : ''}`}>{t.over ? `${percentText(t.known)} entered, which is more than 100%` : `${percentText(t.known)} known`}</span>
          <span className="text-3">{t.over ? `Take off ${percentText(t.known - 100)}` : t.unknown ? `${percentText(t.unknown)} unknown` : 'Nothing unknown'}</span>
        </div>
        <StackedBar label={label} parts={[{ key: 'k', label: 'Known', share: t.known / bar, color: t.over ? 'var(--negative)' : 'var(--accent)' }, { key: 'u', label: 'Unknown', share: t.over ? 0 : t.unknown / 100, unknown: true }]} />
      </div>
      {fixed ? (
        <ul className="exp-fixed">
          {[...keys, ...extra].map((k, n, all) => {
            const i = rows.findIndex((r) => r.key === k.key)
            return (
              <li key={k.key}>
                {k.group && k.group !== all[n - 1]?.group && <span className="exp-fixed-group">{k.group}</span>}
                <Percent label={k.label} value={i < 0 ? '' : rows[i].text} onChange={(text) => setFixed(k.key, text)} error={i < 0 ? null : problem(i)} visible />
              </li>
            )
          })}
        </ul>
      ) : (
        <>
          {id === 'companies' && <p className="hint">List the largest holdings from the fund’s fact sheet. The rest stays unknown.</p>}
          <ul className="exp-dynamic" ref={list}>
            {rows.map((r, i) => (
              <li key={i}>
                {id === 'companies'
                  ? <TextField className="grow" label={`Company ${i + 1}`} hideLabel value={r.key} onChange={(key) => set(i, { key })} placeholder="Company name" maxLength={80} />
                  : (
                    <Select
                      className="grow" label={`${label} ${i + 1}`} hideLabel value={r.key || null} onChange={(key) => set(i, { key })} searchable
                      options={[...(r.key && !keys.some((k) => k.key === r.key) ? [{ value: r.key, label: r.key }] : []), ...keys.map((k) => ({ value: k.key, label: k.label, group: k.group, disabled: k.key !== r.key && rows.some((x) => x.key === k.key) }))]}
                    />
                  )}
                <Percent label={`Share of ${keys.find((k) => k.key === r.key)?.label || r.key || `row ${i + 1}`}`} value={r.text} onChange={(text) => set(i, { text })} error={problem(i)} />
                <IconButton size="sm" label="Remove" icon={<X size={16} />} onClick={() => onChange(rows.filter((_, n) => n !== i))} />
              </li>
            ))}
          </ul>
          <Button size="sm" className="exp-add" icon={<Plus size={15} aria-hidden />} onClick={add}>Add {id === 'companies' ? 'company' : label.toLowerCase()}</Button>
        </>
      )}
    </div>
  )
}

function Percent({ label, value, onChange, error, visible }: { label: string; value: string; onChange: (text: string) => void; error?: string | null; visible?: boolean }) {
  return <TextField className={`exp-percent ${visible ? 'is-row' : ''}`} label={label} hideLabel={!visible} value={value} onChange={onChange} error={error} suffix="%" inputMode="decimal" placeholder="0" />
}
