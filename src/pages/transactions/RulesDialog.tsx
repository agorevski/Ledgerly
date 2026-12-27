import { Plus, Trash2, Wand2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { del, newId, put, useLedger, type Change } from '@/core/store'
import type { Rule } from '@/core/types'
import { createCategorizer } from '@/data/import'
import { Button, Dialog, EmptyState, IconButton, Select, TextField, toast, toastUndo } from '@/ui'
import { categoryOption, count, useLookup } from './shared'

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const save = (label: string, changes: Change[]) => void useLedger.getState().commit(label, changes).catch(() => undefined)

export function RulesDialog({ onClose }: { onClose: () => void }) {
  const { rules, categories, transactions } = useLedger()
  const lookup = useLookup()
  const [match, setMatch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [tried, setTried] = useState(false)
  const options = useMemo(
    () => (['expense', 'income'] as const).flatMap((kind) =>
      categories.filter((c) => c.kind === kind && !c.archived).map((c) => categoryOption(c, kind === 'expense' ? 'Expenses' : 'Income'))),
    [categories],
  )
  const problem = !match.trim() ? 'Enter part of a merchant name' : rules.some((r) => same(r.match, match)) ? 'There is already a rule for this text' : undefined
  const add = () => {
    setTried(true)
    if (problem || !categoryId) return
    save('Add payee rule', [put('rules', { id: newId(), match: match.trim(), categoryId })])
    setMatch('')
    setCategoryId('')
    setTried(false)
  }
  const apply = () => {
    const categorize = createCategorizer({ categories, rules, transactions: [] })
    const changes = transactions.flatMap((t) => {
      if (t.type === 'transfer' || t.categoryId || t.splits?.length) return []
      const found = categorize({ payee: t.payee, amount: t.type === 'income' ? t.amount : -t.amount })
      return found && lookup.categories.get(found.categoryId)?.kind === t.type ? [put('transactions', { ...t, categoryId: found.categoryId })] : []
    })
    if (!changes.length) return void toast({ message: 'No uncategorised transactions match your rules', tone: 'info' })
    save('Apply payee rules', changes)
    toastUndo(`${count(changes.length)} categorised`)
  }
  return (
    <Dialog
      open onClose={onClose} title="Payee rules" size="lg" description="When a merchant contains the text, imports and new transactions get this category."
      footer={<>{rules.length > 0 && <Button icon={<Wand2 size={16} />} onClick={apply}>Apply to uncategorised</Button>}<span className="grow" /><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      <form className="tx-rule is-new" onSubmit={(e) => { e.preventDefault(); add() }} noValidate>
        <TextField label="Merchant contains" value={match} onChange={setMatch} maxLength={80} placeholder="coffee" error={tried ? problem : undefined} />
        <Select label="Category" value={categoryId || null} onChange={setCategoryId} options={options} error={tried && !categoryId ? 'Choose a category' : undefined} />
        <Button type="submit" icon={<Plus size={16} />}>Add</Button>
      </form>
      {rules.length === 0 && <EmptyState compact title="No rules yet">Add one above to sort a merchant automatically.</EmptyState>}
      <ul className="tx-rules">
        {[...rules].sort((a, b) => a.match.localeCompare(b.match)).map((r) => (
          <li key={r.id} className="tx-rule">
            <RuleText rule={r} rules={rules} />
            <Select label={`Category for ${r.match}`} hideLabel value={r.categoryId} options={options} onChange={(id) => save('Edit payee rule', [put('rules', { ...r, categoryId: id })])} />
            <IconButton label={`Delete rule for ${r.match}`} icon={<Trash2 size={16} />} onClick={() => { save('Delete payee rule', [del('rules', r.id)]); toastUndo('Rule deleted') }} />
          </li>
        ))}
      </ul>
    </Dialog>
  )
}

function RuleText({ rule, rules }: { rule: Rule; rules: Rule[] }) {
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? rule.match
  const problem = !text.trim() ? 'Enter some text' : rules.some((r) => r.id !== rule.id && same(r.match, text)) ? 'Another rule uses this text' : undefined
  const finish = () => {
    if (draft === null || problem) return
    if (draft.trim() !== rule.match) save('Edit payee rule', [put('rules', { ...rule, match: draft.trim() })])
    setDraft(null)
  }
  return <TextField label={`Text for ${rule.match}`} hideLabel value={text} error={problem} maxLength={80} onChange={setDraft} onBlur={finish} onKeyDown={(e) => { if (e.key === 'Enter') finish() }} />
}
