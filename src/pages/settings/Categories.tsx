import { Archive, ArchiveRestore, Check, Ellipsis, GitMerge, Pencil, Plus, Search, Tags, Trash2 } from 'lucide-react'
import { useMemo, useState, type CSSProperties } from 'react'
import { del, newId, put, snapshot, useLedger } from '@/core/store'
import type { Category } from '@/core/types'
import { Badge, Button, Card, CategoryIcon, confirm, Dialog, EmptyState, Field, Icon, ICON_KEYS, IconButton, Menu, Segmented, Select, TextField, toastUndo } from '@/ui'
import { budgetOutcome, categoryUsage, isUsed, mergeCategory, nameError, usageOf, usageText, type Usage } from './logic'

const COLORS = ['#3b74d8', '#2f8fd0', '#1b95a8', '#109c6c', '#6b9440', '#b98d14', '#d67b2a', '#e0685a', '#d9534f', '#d4557d', '#c653b5', '#8a5fd3', '#6673d6', '#5b7fa6', '#a9743f', '#88868f']
const COLOR_NAMES = ['Blue', 'Sky', 'Teal', 'Green', 'Olive', 'Gold', 'Orange', 'Coral', 'Red', 'Rose', 'Magenta', 'Purple', 'Indigo', 'Slate', 'Brown', 'Grey']
/** Failed saves already show in the sidebar and as a toast. */
const commit = (label: string, changes: Parameters<ReturnType<typeof useLedger.getState>['commit']>[1]) =>
  void useLedger.getState().commit(label, changes).catch(() => undefined)

type Editing = { category?: Category; kind: Category['kind'] }

export function Categories() {
  const categories = useLedger((s) => s.categories)
  const transactions = useLedger((s) => s.transactions)
  const budgets = useLedger((s) => s.budgets)
  const recurring = useLedger((s) => s.recurring)
  const rules = useLedger((s) => s.rules)
  const usage = useMemo(() => categoryUsage({ transactions, budgets, recurring, rules }), [transactions, budgets, recurring, rules])
  const [kind, setKind] = useState<Category['kind']>('expense')
  const [editing, setEditing] = useState<Editing | null>(null)
  const [merging, setMerging] = useState<{ category: Category; deleting: boolean } | null>(null)
  const ofKind = categories.filter((c) => c.kind === kind).sort((a, b) => a.name.localeCompare(b.name))
  const active = ofKind.filter((c) => !c.archived)
  const archived = ofKind.filter((c) => c.archived)

  const archive = (c: Category) => {
    commit(c.archived ? 'Restore category' : 'Archive category', [put('categories', { ...c, archived: !c.archived })])
    toastUndo(c.archived ? `${c.name} restored` : `${c.name} archived`)
  }
  const remove = async (c: Category) => {
    if (isUsed(usageOf(usage, c.id))) return setMerging({ category: c, deleting: true })
    if (!(await confirm({ title: `Delete ${c.name}?`, message: 'Nothing uses this category.', confirmLabel: 'Delete', tone: 'danger' }))) return
    commit('Delete category', [del('categories', c.id)])
    toastUndo(`${c.name} deleted`)
  }
  const row = (c: Category) => (
    <li key={c.id} className="list-row st-row">
      <CategoryIcon category={c} />
      <span className="grow"><span className="strong">{c.name}</span><span className="hint">{usageText(usageOf(usage, c.id)) || 'Not used yet'}</span></span>
      {c.archived && <Badge>Archived</Badge>}
      <IconButton size="sm" label={`Edit ${c.name}`} icon={<Pencil size={16} />} onClick={() => setEditing({ category: c, kind: c.kind })} />
      <Menu
        label={`Actions for ${c.name}`} trigger={<IconButton size="sm" label={`More for ${c.name}`} icon={<Ellipsis size={17} />} />}
        items={[
          { label: c.archived ? 'Restore' : 'Archive', icon: c.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />, onSelect: () => archive(c) },
          { label: 'Merge into another…', icon: <GitMerge size={16} />, disabled: ofKind.length < 2, onSelect: () => setMerging({ category: c, deleting: false }) },
          'separator',
          { label: 'Delete…', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => void remove(c) },
        ]}
      />
    </li>
  )
  return (
    <>
      <Card>
        <div className="st-toolbar">
          <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Spending' }, { value: 'income', label: 'Income' }]} />
          <Button variant="primary" icon={<Plus size={17} aria-hidden />} onClick={() => setEditing({ kind })}>New category</Button>
        </div>
        {active.length ? <ul className="list-lined">{active.map(row)}</ul> : <EmptyState compact icon={<Tags size={20} />} title={`No ${kind === 'expense' ? 'spending' : 'income'} categories`}>Create one to start sorting your transactions.</EmptyState>}
      </Card>
      {archived.length > 0 && (
        <Card title="Archived" aside={<span className="text-sm">Hidden from pickers, kept in reports</span>}><ul className="list-lined">{archived.map(row)}</ul></Card>
      )}
      {editing && <CategoryDialog {...editing} usage={usageOf(usage, editing.category?.id ?? '')} onClose={() => setEditing(null)} onSaved={(c) => { setKind(c.kind); setEditing(null) }} />}
      {merging && <MergeDialog {...merging} usage={usageOf(usage, merging.category.id)} options={ofKind.filter((c) => c.id !== merging.category.id)} onClose={() => setMerging(null)} />}
    </>
  )
}

function CategoryDialog({ category, kind: initial, usage, onClose, onSaved }: Editing & { usage: Usage; onClose: () => void; onSaved: (c: Category) => void }) {
  const categories = useLedger((s) => s.categories)
  const [name, setName] = useState(category?.name ?? '')
  const [kind, setKind] = useState(initial)
  const [icon, setIcon] = useState(category?.icon ?? 'tag')
  const [color, setColor] = useState(category?.color ?? COLORS[categories.length % COLORS.length])
  const [find, setFind] = useState('')
  const [tried, setTried] = useState(false)
  const error = nameError(categories, name, kind, category?.id)
  const icons = ICON_KEYS.filter((k) => k.replace(/-/g, ' ').includes(find.trim().toLowerCase()))
  const locked = !!category && isUsed(usage)
  const save = () => {
    setTried(true)
    if (error) return
    const next: Category = { ...(category ?? { id: newId() }), name: name.trim(), kind, icon, color }
    commit(category ? 'Edit category' : 'Add category', [put('categories', next)])
    toastUndo(category ? `${next.name} saved` : `${next.name} added`)
    onSaved(next)
  }
  return (
    <Dialog
      open onClose={onClose} title={category ? 'Edit category' : 'New category'} onSubmit={save} closeOnBackdrop={false}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{category ? 'Save' : 'Add category'}</Button></>}
    >
      <div className="stack-sm">
        <div className="row">
          <CategoryIcon category={{ icon, color }} size="lg" />
          <TextField className="grow" label="Name" value={name} onChange={setName} error={tried ? error : null} maxLength={40} data-autofocus="" />
        </div>
        <div className="field">
          <span className="field-label" aria-hidden>Kind</span>
          <Segmented block label="Kind" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Spending', disabled: locked && kind !== 'expense' }, { value: 'income', label: 'Income', disabled: locked && kind !== 'income' }]} />
          {locked && <span className="hint">The kind is fixed while the category is in use.</span>}
        </div>
        <div className="field">
          <span className="field-label" id="st-colour">Colour</span>
          <div className="st-colors" role="group" aria-labelledby="st-colour">
            {COLORS.map((c, i) => (
              <button key={c} type="button" aria-label={COLOR_NAMES[i]} aria-pressed={c === color} style={{ '--c': c } as CSSProperties} onClick={() => setColor(c)}>{c === color && <Check size={14} strokeWidth={3} aria-hidden />}</button>
            ))}
            <label className="st-custom" style={{ '--c': color } as CSSProperties} title="Custom colour"><span className="sr-only">Custom colour</span><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
          </div>
        </div>
        <Field label="Icon">
          {(a) => (
            <>
              <span className="input"><span className="input-affix"><Search size={16} aria-hidden /></span><input {...a} type="text" placeholder="Search icons, for example car" autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} /></span>
              <span className="st-icons" role="group" aria-label="Icons" style={{ '--c': color } as CSSProperties}>
                {icons.map((k) => <button key={k} type="button" aria-label={k.replace(/-/g, ' ')} title={k.replace(/-/g, ' ')} aria-pressed={k === icon} onClick={() => setIcon(k)}><Icon name={k} size={18} /></button>)}
                {!icons.length && <span className="hint">No icon matches “{find}”.</span>}
              </span>
            </>
          )}
        </Field>
      </div>
    </Dialog>
  )
}

function MergeDialog({ category, deleting, usage, options, onClose }: { category: Category; deleting: boolean; usage: Usage; options: Category[]; onClose: () => void }) {
  const [to, setTo] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const budgets = useLedger((s) => s.budgets)
  const target = options.find((c) => c.id === to)
  const outcome = to ? budgetOutcome({ budgets }, category.id, to) : 'none'
  const save = () => {
    setTried(true)
    if (!target) return
    commit(deleting ? 'Delete category' : 'Merge category', mergeCategory(snapshot(), category.id, target.id))
    toastUndo(deleting ? `${category.name} deleted` : `${category.name} merged into ${target.name}`)
    onClose()
  }
  return (
    <Dialog
      open onClose={onClose} size="sm" title={deleting ? `Delete ${category.name}?` : `Merge ${category.name}`} onSubmit={save}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant={deleting ? 'danger' : 'primary'} disabled={!options.length}>{deleting ? 'Move and delete' : 'Merge'}</Button></>}
    >
      <div className="stack-sm">
        <p className="text-2">{isUsed(usage) ? `${usageText(usage)} ${deleting ? 'use this category. Choose where they should go.' : `will move to the category you choose, and ${category.name} will be removed.`}` : `Nothing uses ${category.name}. It will be removed.`}</p>
        {options.length
          ? <Select label="Move to" value={to} onChange={setTo} error={tried && !target ? 'Choose a category.' : null} options={options.map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" />, group: c.archived ? 'Archived' : undefined }))} />
          : <p className="field-error" role="alert">There is no other {category.kind === 'expense' ? 'spending' : 'income'} category to move these to. Create one first.</p>}
        {outcome === 'moved' && <p className="hint">Its budget moves to {target!.name}.</p>}
        {outcome === 'added' && <p className="hint">Its budget is added to the one for {target!.name}.</p>}
        {outcome === 'removed' && <p className="hint">Its budget is removed, because {target!.name} already has one for a different period.</p>}
      </div>
    </Dialog>
  )
}
