import { Download, Ellipsis, History, ListChecks, ListFilter, Redo2, Search, Undo2, Upload, WandSparkles, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { href, navigate, openImport, setQuery } from '@/app'
import { keys, runRedo, runUndo } from '@/app/shortcuts'
import { useLedger } from '@/core/store'
import type { Cents } from '@/core/types'
import { Button, CategoryIcon, IconButton, Menu, MoneyInput, PopoverTrigger, Segmented, Select, Switch } from '@/ui'
import { NO_CATEGORY, type Filters, type Sort, type SortKey } from './filters'
import { accountOption, byOrder, categoryOption, STATUS_LABEL } from './shared'

const TYPES = [{ value: 'expense', label: 'Expenses' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfers' }]
const SORTS: Record<SortKey, string> = { date: 'Date', payee: 'Merchant', category: 'Category', account: 'Account', status: 'Status', amount: 'Amount' }
const inUnits = (c: Cents | null) => (c === null ? null : c / 100)

export const clearFilters = () =>
  setQuery({ q: null, category: null, account: null, type: null, status: null, tags: null, min: null, max: null, payee: null, from: null, to: null })

export interface ToolbarProps {
  filters: Filters
  tags: string[]
  mobile: boolean
  sort: Sort
  onSort: (sort: Sort) => void
  shown: number
  selecting: boolean
  onSelecting: (on: boolean) => void
  onExport: () => void
}

export function Toolbar({ filters: f, tags, mobile, sort, onSort, shown, selecting, onSelecting, onExport }: ToolbarProps) {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  const canUndo = useLedger((s) => s.past.length > 0)
  const canRedo = useLedger((s) => s.future.length > 0)
  const categoryOptions = useMemo(() => [
    { value: '', label: mobile ? 'Category' : 'All categories' },
    { value: NO_CATEGORY, label: 'Uncategorised', icon: <CategoryIcon size="sm" /> },
    ...(['expense', 'income'] as const).flatMap((kind) => categories.filter((c) => c.kind === kind && !c.archived).map((c) => categoryOption(c, kind === 'expense' ? 'Expenses' : 'Income'))),
    ...categories.filter((c) => c.archived).map((c) => categoryOption(c, 'Archived')),
  ], [categories, mobile])
  const accountOptions = useMemo(() => {
    const sorted = [...accounts].sort(byOrder)
    return [
      { value: '', label: mobile ? 'Account' : 'All accounts' },
      ...sorted.filter((a) => !a.archived).map((a) => accountOption(a)), ...sorted.filter((a) => a.archived).map((a) => accountOption(a, 'Archived')),
    ]
  }, [accounts, mobile])
  const active = Number(f.min !== null || f.max !== null) + Number(!!f.status) + Number(f.tags.length > 0) + Number(f.category === NO_CATEGORY)
  return (
    <div className="tx-toolbar">
      <SearchBox value={f.q} />
      <div className="tx-selects">
        <Select label="Category" hideLabel value={f.category} options={categoryOptions} onChange={(category) => setQuery({ category })} />
        <Select label="Account" hideLabel value={f.account} options={accountOptions} onChange={(account) => setQuery({ account })} />
        <Select label="Type" hideLabel value={f.type} options={[{ value: '', label: mobile ? 'Type' : 'All types' }, ...TYPES]} onChange={(type) => setQuery({ type })} />
      </div>
      <PopoverTrigger
        label="Filters" className="tx-filters" width={320} align={mobile ? 'end' : 'start'}
        trigger={mobile
          ? <IconButton variant="outline" className={active ? 'tx-has-filters' : ''} label={active ? `Filters, ${active} on` : 'Filters'} icon={<ListFilter size={17} />} />
          : <Button icon={<ListFilter size={17} aria-hidden />}>Filters{active > 0 && <span className="tx-count">{active}<span className="sr-only"> on</span></span>}</Button>}
      >
        <div className="stack-sm">
          {mobile && (
            <div className="tx-pair">
              <Select label="Sort by" value={sort.key} options={(Object.keys(SORTS) as SortKey[]).map((value) => ({ value, label: SORTS[value] }))} onChange={(key) => onSort({ key, desc: key === 'date' || key === 'amount' })} />
              <Select label="Order" value={sort.desc ? 'desc' : 'asc'} options={[{ value: 'asc', label: 'Ascending' }, { value: 'desc', label: 'Descending' }]} onChange={(v) => onSort({ ...sort, desc: v === 'desc' })} />
            </div>
          )}
          <div className="tx-pair">
            <MoneyInput label="At least" value={f.min} onChange={(v) => setQuery({ min: inUnits(v) })} />
            <MoneyInput label="At most" value={f.max} error={f.min !== null && f.max !== null && f.max < f.min ? 'Lower than the minimum' : undefined} onChange={(v) => setQuery({ max: inUnits(v) })} />
          </div>
          <div className="field">
            <span className="field-label">Status</span>
            <Segmented
              label="Status" size="sm" block value={f.status} onChange={(status) => setQuery({ status })}
              options={[{ value: '', label: 'Any' }, { value: 'pending', label: STATUS_LABEL.pending }, { value: 'cleared', label: STATUS_LABEL.cleared }, { value: 'reconciled', label: 'Reconciled' }]}
            />
          </div>
          {tags.length > 0 && (
            <div className="field" role="group" aria-label="Tags">
              <span className="field-label">Tags</span>
              <span className="tx-tag-list">
                {[...new Set([...f.tags, ...tags])].map((t) => {
                  const on = f.tags.includes(t)
                  return <button key={t} type="button" aria-pressed={on} className="tx-tag is-idea" onClick={() => setQuery({ tags: (on ? f.tags.filter((x) => x !== t) : [...f.tags, t]).join(',') })}>{t}</button>
                })}
              </span>
            </div>
          )}
          <Switch label="Only uncategorised" checked={f.category === NO_CATEGORY} onChange={(on) => setQuery({ category: on ? NO_CATEGORY : null })} />
          <Button size="sm" variant="ghost" disabled={!active} onClick={() => setQuery({ min: null, max: null, status: null, tags: null, ...(f.category === NO_CATEGORY ? { category: null } : {}) })}>Clear these filters</Button>
        </div>
      </PopoverTrigger>
      <span className="grow tx-gap" />
      {!mobile && (
        <>
          <IconButton label="Undo" shortcut={keys('Z')} icon={<Undo2 size={17} />} disabled={!canUndo} onClick={runUndo} />
          <Button className="tx-import" icon={<Upload size={16} aria-hidden />} onClick={openImport}>Import</Button>
        </>
      )}
      <Menu
        label="More actions" trigger={<IconButton variant="outline" label="More actions" icon={<Ellipsis size={18} />} />}
        items={[
          ...(mobile ? [
            { label: selecting ? 'Stop selecting' : 'Select', icon: <ListChecks size={16} />, disabled: !shown, onSelect: () => onSelecting(!selecting) },
            { label: 'Import', icon: <Upload size={16} />, onSelect: openImport },
            { label: 'Undo', icon: <Undo2 size={16} />, disabled: !canUndo, onSelect: runUndo },
          ] : []),
          { label: 'Redo', icon: <Redo2 size={16} />, disabled: !canRedo, onSelect: runRedo },
          'separator',
          { label: 'Export this list as CSV', icon: <Download size={16} />, disabled: !shown, onSelect: onExport },
          { label: 'Manage payee rules', icon: <WandSparkles size={16} />, onSelect: () => navigate(href('settings', ['rules'])) },
          { label: 'Import history', icon: <History size={16} />, onSelect: () => navigate(href('import', ['history'])) },
        ]}
      />
    </div>
  )
}

/** Types freely and updates the address a moment later, because browsers limit how often it may change. */
function SearchBox({ value }: { value: string }) {
  const [text, setText] = useState(value)
  const sent = useRef(value)
  useEffect(() => {
    if (value === sent.current) return
    sent.current = value
    setText(value)
  }, [value])
  useEffect(() => {
    if (text === sent.current) return
    const timer = setTimeout(() => { sent.current = text; setQuery({ q: text }) }, 140)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <span className="input tx-search">
      <Search size={17} className="text-3" aria-hidden />
      <input type="text" aria-label="Search this list" placeholder="Search this list" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setText('') }} />
      {text && <button type="button" aria-label="Clear search" onClick={() => setText('')}><X size={16} aria-hidden /></button>}
    </span>
  )
}
