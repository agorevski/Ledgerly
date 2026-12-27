import { CircleCheck, Shapes, Tag, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useToday } from '@/app'
import { put, useLedger, type Change } from '@/core/store'
import type { Transaction, TxStatus } from '@/core/types'
import { Button, confirm, IconButton, Menu, PopoverTrigger, Select, toast, toastUndo } from '@/ui'
import { categorisable } from './filters'
import { mergeTags } from './form'
import { openingResult, sentences } from './opening'
import { categoryOption, confirmReconciled, count, deleteTransactions, STATUS_OPTIONS, useLookup } from './shared'
import { TagInput } from './TagInput'

export function BulkBar({ selected, tags, onClear }: { selected: Transaction[]; tags: string[]; onClear: () => void }) {
  const today = useToday()
  const apply = (label: string, message: string, targets: Transaction[], change: (t: Transaction) => Change) => {
    // The shell reports a failed write.
    useLedger.getState().commit(label, targets.map(change)).catch(() => undefined)
    toastUndo(message)
    onClear()
  }
  const reconciled = (list: Transaction[]) => list.filter((t) => t.status === 'reconciled').length

  const categorise = async (categoryId: string, name: string, targets: Transaction[]) => {
    if (!(await confirmReconciled(reconciled(targets), targets.length, 'change'))) return
    const skipped = selected.length - targets.length
    apply('Categorise transactions', `${count(targets.length)} moved to ${name}${skipped ? `, ${skipped} skipped` : ''}`, targets, (t) => put('transactions', { ...t, categoryId }))
  }
  const tag = async (list: string[], remove: boolean) => {
    const gone = new Set(list.map((t) => t.toLowerCase()))
    const next = (t: Transaction) => (remove ? t.tags.filter((x) => !gone.has(x.toLowerCase())) : mergeTags(t.tags, list.join(',')))
    const targets = selected.filter((t) => next(t).length !== t.tags.length)
    if (!targets.length) return void toast({ message: remove ? 'None of these have that tag' : 'These already have that tag', tone: 'info' })
    if (!(await confirmReconciled(reconciled(targets), targets.length, 'change'))) return
    apply(remove ? 'Remove tags' : 'Add tags', `${count(targets.length)} ${remove ? 'untagged' : 'tagged'}`, targets, (t) => put('transactions', { ...t, tags: next(t) }))
  }
  const setStatus = async (status: TxStatus) => {
    const targets = selected.filter((t) => t.status !== status)
    if (!targets.length) return void toast({ message: `Already ${status}`, tone: 'info' })
    if (!(await confirmReconciled(reconciled(targets), targets.length, 'change'))) return
    apply('Change status', `${count(targets.length)} marked as ${status}`, targets, (t) => put('transactions', { ...t, status }))
  }
  const remove = async () => {
    const n = selected.length
    const ok = reconciled(selected)
      ? await confirmReconciled(reconciled(selected), n, 'delete')
      : await confirm({ title: `Delete ${count(n)}?`, message: 'You can undo this afterwards.', confirmLabel: 'Delete', tone: 'danger' })
    if (!ok) return
    const plans = deleteTransactions('Delete transactions', selected, today)
    toastUndo(sentences(`${count(n)} deleted`, openingResult(plans)))
    onClear()
  }
  return (
    <div className="tx-bulk" role="region" aria-label="Actions for selected transactions">
      <IconButton size="sm" label="Clear selection" icon={<X size={17} />} onClick={onClear} />
      <span className="strong tx-bulk-count" aria-live="polite">{selected.length.toLocaleString('en-US')} selected</span>
      <PopoverTrigger label="Categorise" className="pop-pad" width={300} trigger={<Button size="sm" aria-label="Categorise" icon={<Shapes size={15} />}>Categorise</Button>}>
        {(close) => <CategoryForm selected={selected} onApply={(...args) => { close(); void categorise(...args) }} />}
      </PopoverTrigger>
      <PopoverTrigger label="Tag" className="pop-pad" width={300} trigger={<Button size="sm" aria-label="Tag" icon={<Tag size={15} />}>Tag</Button>}>
        {(close) => <TagForm known={tags} onApply={(...args) => { close(); void tag(...args) }} />}
      </PopoverTrigger>
      <Menu
        label="Set status" align="start" trigger={<Button size="sm" aria-label="Status" icon={<CircleCheck size={15} />}>Status</Button>}
        items={STATUS_OPTIONS.map((o) => ({ label: o.label, onSelect: () => void setStatus(o.value) }))}
      />
      <Button size="sm" variant="danger-ghost" aria-label="Delete" icon={<Trash2 size={15} />} onClick={() => void remove()}>Delete</Button>
    </div>
  )
}

function CategoryForm({ selected, onApply }: { selected: Transaction[]; onApply: (id: string, name: string, targets: Transaction[]) => void }) {
  const lookup = useLookup()
  const [id, setId] = useState('')
  const options = useMemo(() => {
    const all = [...lookup.categories.values()]
    return (['expense', 'income'] as const).filter((kind) => selected.some((t) => t.type === kind)).flatMap((kind) =>
      all.filter((c) => c.kind === kind && !c.archived).map((c) => categoryOption(c, kind === 'expense' ? 'Expenses' : 'Income')))
  }, [lookup, selected])
  const category = lookup.categories.get(id)
  const targets = category ? categorisable(selected, category) : []
  const skipped = category ? selected.length - targets.length : 0
  if (!options.length) return <p className="text-2">Transfers do not have a category.</p>
  return (
    <div className="stack-sm">
      <Select
        label="Move to category" value={id || null} onChange={setId} options={options}
        hint={skipped ? `${count(skipped)} will be skipped. Transfers, splits and ${category!.kind === 'expense' ? 'income' : 'expenses'} keep what they have.` : undefined}
      />
      <Button variant="primary" block disabled={!targets.length} onClick={() => onApply(id, category!.name, targets)}>Apply</Button>
    </div>
  )
}

function TagForm({ known, onApply }: { known: string[]; onApply: (tags: string[], remove: boolean) => void }) {
  const [state, setState] = useState({ tags: [] as string[], tagText: '' })
  const all = mergeTags(state.tags, state.tagText)
  return (
    <div className="stack-sm">
      <TagInput tags={state.tags} text={state.tagText} known={known} onChange={(p) => setState((s) => ({ ...s, ...p }))} />
      <div className="row">
        <Button className="grow" variant="primary" disabled={!all.length} onClick={() => onApply(all, false)}>Add</Button>
        <Button className="grow" disabled={!all.length} onClick={() => onApply(all, true)}>Remove</Button>
      </div>
    </div>
  )
}
