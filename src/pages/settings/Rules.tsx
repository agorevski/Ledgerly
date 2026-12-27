import { Pencil, Plus, Trash2, WandSparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { del, newId, put, useLedger } from '@/core/store'
import type { Rule } from '@/core/types'
import { Button, Card, CategoryIcon, Dialog, EmptyState, IconButton, Select, TextField, toastUndo } from '@/ui'
import { ruleError, ruleMatches } from './logic'

export function Rules() {
  const { rules, categories, transactions, commit } = useLedger()
  const [editing, setEditing] = useState<{ rule?: Rule } | null>(null)
  const byId = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])
  const sorted = useMemo(() => [...rules].sort((a, b) => a.match.localeCompare(b.match)), [rules])
  const matches = useMemo(() => ruleMatches({ rules, categories, transactions }), [rules, categories, transactions])
  const remove = (r: Rule) => {
    void commit('Delete payee rule', [del('rules', r.id)]).catch(() => undefined)
    toastUndo('Rule deleted')
  }
  const apply = () => {
    void commit('Apply payee rules', matches.map(({ tx, categoryId }) => put('transactions', { ...tx, categoryId }))).catch(() => undefined)
    toastUndo(`${matches.length} ${matches.length === 1 ? 'transaction' : 'transactions'} categorised`)
  }
  return (
    <>
      <Card>
        <div className="st-toolbar">
          <p className="text-2 grow">When a payee contains the text, imported transactions get the category. If several rules match, the longest text wins.</p>
          <Button variant="primary" icon={<Plus size={17} aria-hidden />} onClick={() => setEditing({})}>New rule</Button>
        </div>
        {sorted.length ? (
          <ul className="list-lined">
            {sorted.map((r) => (
              <li key={r.id} className="list-row st-row">
                <CategoryIcon category={byId.get(r.categoryId)} />
                <span className="grow"><span className="strong">Contains “{r.match}”</span><span className="hint">{byId.get(r.categoryId)?.name ?? 'Deleted category'}</span></span>
                <IconButton size="sm" label={`Edit rule for ${r.match}`} icon={<Pencil size={16} />} onClick={() => setEditing({ rule: r })} />
                <IconButton size="sm" label={`Delete rule for ${r.match}`} icon={<Trash2 size={16} />} onClick={() => remove(r)} />
              </li>
            ))}
          </ul>
        ) : <EmptyState compact icon={<WandSparkles size={20} />} title="No payee rules yet">For example, send everything containing “coffee” to Dining.</EmptyState>}
      </Card>
      {matches.length > 0 && (
        <Card>
          <div className="st-toolbar is-flush">
            <p className="grow"><span className="strong">{matches.length} uncategorised {matches.length === 1 ? 'transaction matches' : 'transactions match'} your rules</span><span className="hint">Transactions that already have a category stay as they are.</span></p>
            <Button onClick={apply}>Apply rules</Button>
          </div>
        </Card>
      )}
      {editing && <RuleDialog rule={editing.rule} onClose={() => setEditing(null)} />}
    </>
  )
}

function RuleDialog({ rule, onClose }: { rule?: Rule; onClose: () => void }) {
  const { rules, categories, commit } = useLedger()
  const [match, setMatch] = useState(rule?.match ?? '')
  const [categoryId, setCategoryId] = useState<string | null>(rule?.categoryId ?? null)
  const [tried, setTried] = useState(false)
  const error = ruleError(rules, match, rule?.id)
  const options = categories.filter((c) => !c.archived || c.id === rule?.categoryId)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'expense' ? -1 : 1))
    .map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" />, group: c.kind === 'expense' ? 'Spending' : 'Income' }))
  const save = () => {
    setTried(true)
    if (error || !categoryId) return
    void commit(rule ? 'Edit payee rule' : 'Add payee rule', [put('rules', { id: rule?.id ?? newId(), match: match.trim(), categoryId })]).catch(() => undefined)
    toastUndo(rule ? 'Rule saved' : 'Rule added')
    onClose()
  }
  return (
    <Dialog open onClose={onClose} size="sm" title={rule ? 'Edit rule' : 'New rule'} onSubmit={save} closeOnBackdrop={false} footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{rule ? 'Save' : 'Add rule'}</Button></>}>
      <div className="stack-sm">
        <TextField label="Payee contains" value={match} onChange={setMatch} error={tried ? error : null} hint="Capital letters do not matter." maxLength={80} data-autofocus="" />
        <Select label="Category" value={categoryId} onChange={setCategoryId} options={options} error={tried && !categoryId ? 'Choose a category.' : null} />
      </div>
    </Dialog>
  )
}
