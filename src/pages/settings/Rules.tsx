import { ArrowDown, ArrowUp, GraduationCap, Pencil, Plus, Trash2, WandSparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { money } from '@/core/money'
import { del, newId, put, useLedger } from '@/core/store'
import type { Rule, TextTest, TxClass } from '@/core/types'
import { orderRules, ruleMatches } from '@/integrations/pipeline'
import { Button, Card, CategoryIcon, Checkbox, Dialog, EmptyState, IconButton, Masked, MoneyInput, Select, TextField, useMoneyText } from '@/ui'
import { save } from '@/app'
import '../integrations/integrations.css'
import { buildRule, moveRule, ruleErrors, ruleForm, type RuleForm } from './logic'

const TYPES: Record<TxClass, string> = {
  income: 'Income', expense: 'Expense', transfer: 'Transfer', investment: 'Investment', dividend: 'Dividend', interest: 'Interest', tax: 'Tax', fee: 'Fee',
  contribution: 'Contribution', distribution: 'Distribution', 'loan-payment': 'Loan payment',
}
const OPS: Record<TextTest['op'], string> = { contains: 'contains', equals: 'is exactly', starts: 'starts with', merchant: 'is the merchant' }
const LEARNED = 8

export function Rules() {
  const { rules, categories, transactions, accounts } = useLedger(useShallow((s) => ({ rules: s.rules, categories: s.categories, transactions: s.transactions, accounts: s.accounts })))
  const text = useMoneyText()
  const [editing, setEditing] = useState<{ rule?: Rule } | null>(null)
  const [all, setAll] = useState(false)
  const byId = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories])
  const sorted = useMemo(() => orderRules(rules), [rules])
  const mine = sorted.filter((r) => !r.learned)
  const learned = sorted.filter((r) => r.learned)
  const matches = useMemo(() => ruleMatches({ rules, categories, transactions }), [rules, categories, transactions])

  const title = (r: Rule) => {
    const w = r.when
    if (w?.payee) return `Payee ${OPS[w.payee.op]} “${w.payee.value}”`
    if (r.match) return `Contains “${r.match}”`
    return w?.description ? `Description ${OPS[w.description.op]} “${w.description.value}”` : 'Any payee'
  }
  const conditions = (r: Rule) => {
    const w = r.when
    const { min, max } = w?.amount ?? {}
    return [
      w?.description && (w.payee || r.match) && `description ${OPS[w.description.op]} “${w.description.value}”`,
      min !== undefined && max !== undefined ? (min === max ? `exactly ${text.money(min)}` : `${text.money(min)} to ${text.money(max)}`) : min !== undefined ? `${text.money(min)} or more` : max !== undefined && `${text.money(max)} or less`,
      w?.direction && (w.direction === 'in' ? 'money in' : 'money out'),
      w?.accountIds?.length && `in ${w.accountIds.map((id) => accounts.find((a) => a.id === id)?.name ?? 'a deleted account').join(' or ')}`,
    ].filter(Boolean).join(', ')
  }
  const remove = (r: Rule) => {
    save('Delete payee rule', [del('rules', r.id)], { undo: 'Rule deleted' })
  }
  const move = (r: Rule, step: -1 | 1) => save('Reorder rules', moveRule(rules, r.id, step).map((x) => put('rules', x)))
  const apply = () => {
    save('Apply payee rules', matches.map(({ tx, rule }) => put('transactions', { ...tx, categoryId: rule.categoryId, ...(rule.classification ? { classification: rule.classification } : {}) })), { undo: `${matches.length} ${matches.length === 1 ? 'transaction' : 'transactions'} categorised` })
  }
  const row = (r: Rule, at: number, list: Rule[]) => {
    const when = conditions(r)
    return (
      <li key={r.id} className="list-row st-row">
        <CategoryIcon category={byId.get(r.categoryId)} />
        <span className="grow">
          <span className="strong">{title(r)}</span>{when && <span className="text-2">, <Masked>{when}</Masked></span>}
          <span className="hint">{byId.get(r.categoryId)?.name ?? 'Deleted category'}{r.classification && ` · ${TYPES[r.classification]}`}</span>
        </span>
        {!r.learned && list.length > 1 && (
          <span className="st-order">
            <IconButton size="sm" label={`Move ${title(r)} up`} icon={<ArrowUp size={16} />} disabled={at === 0} onClick={() => move(r, -1)} />
            <IconButton size="sm" label={`Move ${title(r)} down`} icon={<ArrowDown size={16} />} disabled={at === list.length - 1} onClick={() => move(r, 1)} />
          </span>
        )}
        <IconButton size="sm" label={`Edit rule: ${title(r)}`} icon={<Pencil size={16} />} onClick={() => setEditing({ rule: r })} />
        <IconButton size="sm" label={`Delete rule: ${title(r)}`} icon={<Trash2 size={16} />} onClick={() => remove(r)} />
      </li>
    )
  }
  return (
    <>
      <Card>
        <div className="st-toolbar">
          <p className="text-2 grow">Rules give new and imported transactions a category. The first rule in this list that fits is used.</p>
          <Button variant="primary" icon={<Plus size={17} aria-hidden />} onClick={() => setEditing({})}>New rule</Button>
        </div>
        {mine.length ? <ol className="list-lined">{mine.map(row)}</ol> : <EmptyState compact icon={<WandSparkles size={20} />} title="No payee rules yet">For example, send everything containing “coffee” to Dining.</EmptyState>}
      </Card>
      {learned.length > 0 && (
        <Card title={<span className="row"><GraduationCap size={17} aria-hidden />Learned from your corrections</span>}>
          <p className="text-2">When you change a category and choose to remember it, the same merchant gets that category from then on. Your own rules come first.</p>
          <ul className="list-lined st-space">{(all ? learned : learned.slice(0, LEARNED)).map(row)}</ul>
          {learned.length > LEARNED && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${learned.length}`}</Button>}
        </Card>
      )}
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
  const { rules, categories, accounts } = useLedger(useShallow((s) => ({ rules: s.rules, categories: s.categories, accounts: s.accounts })))
  const [form, setForm] = useState(() => ruleForm(rule))
  const [more, setMore] = useState(() => !!rule && !!(rule.when?.description || rule.when?.amount || rule.when?.accountIds || rule.when?.direction || rule.classification))
  const [tried, setTried] = useState(false)
  const set = (patch: Partial<RuleForm>) => setForm((f) => ({ ...f, ...patch }))
  const errors = ruleErrors(rules, form, rule?.id)
  const show = tried ? errors : {}
  const options = categories.filter((c) => !c.archived || c.id === rule?.categoryId)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'expense' ? -1 : 1))
    .map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" />, group: c.kind === 'expense' ? 'Spending' : 'Income' }))
  const submit = () => {
    setTried(true)
    if (errors.text || errors.category) return
    if (errors.amount) return setMore(true)
    const orders = rules.flatMap((r) => (r.learned || r.order === undefined ? [] : [r.order]))
    const order = rule && !rule.learned ? rule.order : orders.length ? Math.max(...orders) + 1 : undefined
    save(rule ? 'Edit payee rule' : 'Add payee rule', [put('rules', buildRule(form, rule?.id ?? newId(), order))], { undo: rule ? 'Rule saved' : 'Rule added' })
    onClose()
  }
  return (
    <Dialog
      open onClose={onClose} title={rule ? 'Edit rule' : 'New rule'} onSubmit={submit} closeOnBackdrop={false}
      description={rule?.learned ? 'Saving makes this one of your own rules, which come before learned ones.' : undefined}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{rule ? 'Save' : 'Add rule'}</Button></>}
    >
      <div className="form-grid">
        <Select
          label="Look in" value={form.where} searchable={false} onChange={(where) => set({ where })}
          options={[
            { value: 'any', label: 'Payee or description', description: 'Contains the text anywhere' }, { value: 'contains', label: 'Payee contains' }, { value: 'starts', label: 'Payee starts with' }, { value: 'equals', label: 'Payee is exactly' },
            { value: 'merchant', label: 'Same merchant', description: 'Ignores store numbers and codes' },
          ]}
        />
        <TextField label="Text" value={form.text} onChange={(text) => set({ text })} error={show.text} hint="Capital letters do not matter." maxLength={80} data-autofocus="" />
        <Select className="span" label="Category" value={form.categoryId} onChange={(categoryId) => set({ categoryId })} options={options} error={show.category} />
      </div>
      <details className="ig-more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary>More conditions and type</summary>
        <div className="form-grid st-space">
          <Select label="Original description" value={form.descriptionOp} searchable={false} onChange={(descriptionOp) => set({ descriptionOp })} options={(['contains', 'starts', 'equals'] as const).map((o) => ({ value: o, label: OPS[o][0].toUpperCase() + OPS[o].slice(1) }))} />
          <TextField label="Description text" value={form.description} onChange={(description) => set({ description })} placeholder="Optional" maxLength={120} hint="The bank’s own wording, with its memo." />
          <MoneyInput label="Amount from" value={form.min} onChange={(min) => set({ min })} placeholder="Any" error={show.amount} />
          <MoneyInput label="Amount to" value={form.max} onChange={(max) => set({ max })} placeholder="Any" hint={`For one exact amount, such as ${money(1599)}, enter it twice.`} />
          <Select label="Direction" value={form.direction} searchable={false} onChange={(direction) => set({ direction })} options={[{ value: '', label: 'Money in or out' }, { value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }]} />
          <Select label="Type" value={form.classification} searchable={false} onChange={(classification) => set({ classification })} hint="A label for reports. It never turns an entry into a transfer." options={[{ value: '', label: 'Work it out automatically' }, ...(Object.keys(TYPES) as TxClass[]).map((t) => ({ value: t, label: TYPES[t] }))]} />
          <fieldset className="field span st-accounts">
            <legend className="field-label">Only in these accounts</legend>
            <div>{accounts.filter((a) => a.kind !== 'asset' && (!a.archived || form.accountIds.includes(a.id))).map((a) => (
              <Checkbox key={a.id} label={a.name} checked={form.accountIds.includes(a.id)} onChange={(on) => set({ accountIds: on ? [...form.accountIds, a.id] : form.accountIds.filter((x) => x !== a.id) })} />
            ))}</div>
            <span className="hint">{form.accountIds.length ? 'Entries in other accounts are left alone.' : 'None ticked means all accounts.'}</span>
          </fieldset>
        </div>
      </details>
    </Dialog>
  )
}
