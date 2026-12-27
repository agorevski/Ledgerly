import { useMemo, useState } from 'react'
import { ArrowLeft, ChevronRight, History, PieChart, Scissors } from 'lucide-react'
import { todayISO } from '@/core/dates'
import { del, newId, put, useLedger, type Change } from '@/core/store'
import type { Cents, ISOMonth, LedgerData } from '@/core/types'
import { Button, CategoryIcon, Checkbox, Dialog, Money, MoneyInput, toastUndo } from '@/ui'
import { incomeEstimate, isNeed, monthlyAverages, perMonth, planRows, templatePlan, type TemplateId } from './logic'

export function TemplatesDialog({ data, month, onClose }: { data: LedgerData; month: ISOMonth; onClose: () => void }) {
  const averages = useMemo(() => monthlyAverages(data, todayISO()), [data])
  const [template, setTemplate] = useState<TemplateId | null>(null)
  const [income, setIncome] = useState<Cents | null>(() => incomeEstimate(data, averages) || null)
  const [edits, setEdits] = useState<Record<string, Cents | null>>({})
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [tried, setTried] = useState(false)

  const base = averages.months === 1 ? 'last month' : `the last ${averages.months} months`
  const none = averages.months === 0
  const templates = [
    { id: '50-30-20' as const, icon: <PieChart size={19} />, title: '50/30/20', text: 'Half your income for needs, 30% for wants and 20% left to save.', disabled: false },
    { id: 'average' as const, icon: <History size={19} />, title: none || averages.months === 3 ? 'Based on the last 3 months' : `Based on ${base}`, text: none ? 'Needs spending from before this month.' : 'Your average spending in each category, rounded up.', disabled: none },
    { id: 'trim' as const, icon: <Scissors size={19} />, title: 'Trim the extras', text: none ? 'Needs spending from before this month.' : 'Needs stay at your average. Everything else gets 10% less.', disabled: none },
  ]
  const rows = useMemo(
    () => (template ? planRows(templatePlan(template, data.categories, averages, income ?? 0), data.budgets) : [])
      .map((r) => ({ ...r, next: r.next !== null && r.categoryId in edits ? edits[r.categoryId] ?? 0 : r.next, removes: r.next === null })),
    [template, data, averages, income, edits],
  )
  const active = rows.filter((r) => !skipped.has(r.categoryId))
  const invalid = active.some((r) => !r.removes && !(r.next! > 0))
  const isSame = (r: (typeof rows)[number]) => !r.removes && r.current?.period === 'monthly' && r.current.amount === r.next && r.current.startMonth <= month
  const count = {
    added: active.filter((r) => !r.current && !r.removes).length,
    changed: active.filter((r) => r.current && !r.removes && !isSame(r)).length,
    removed: active.filter((r) => r.removes).length,
  }
  const touched = count.added + count.changed + count.removed
  const totalAfter = rows.reduce((s, r) => s + (skipped.has(r.categoryId) ? (r.current ? perMonth(r.current, month) : 0) : r.next ?? 0), 0)
  const totalNow = data.budgets.reduce((s, b) => s + perMonth(b, month), 0)
  const categories = new Map(data.categories.map((c) => [c.id, c]))

  const choose = (t: TemplateId | null) => { setTemplate(t); setEdits({}); setSkipped(new Set()); setTried(false) }
  const toggle = (id: string, on: boolean) => setSkipped((s) => { const n = new Set(s); if (on) n.delete(id); else n.add(id); return n })
  const apply = () => {
    setTried(true)
    if (invalid || !touched) return
    const changes = active.flatMap((r): Change[] => {
      if (r.removes) return [del('budgets', r.current!.id)]
      if (isSame(r)) return []
      return [put('budgets', r.current ? { ...r.current, amount: r.next!, period: 'monthly', startMonth: r.current.startMonth < month ? r.current.startMonth : month } : { id: newId(), categoryId: r.categoryId, amount: r.next!, period: 'monthly', rollover: false, startMonth: month })]
    })
    void useLedger.getState().commit('Apply budget template', changes).catch(() => undefined)
    toastUndo('Budgets updated')
    onClose()
  }

  if (!template)
    return (
      <Dialog open onClose={onClose} title="Budget templates" description="You will see every change before anything is saved.">
        <div className="bud-templates">
          {templates.map((t) => (
            <button key={t.id} type="button" className="list-row" disabled={t.disabled} onClick={() => choose(t.id)}>
              <span className="tile tile-lg tone-accent" aria-hidden>{t.icon}</span><span className="grow"><span className="strong">{t.title}</span><span className="hint">{t.text}</span></span><ChevronRight size={18} className="text-3" aria-hidden />
            </button>
          ))}
        </div>
      </Dialog>
    )

  const current = templates.find((t) => t.id === template)!
  const sections = template === '50-30-20'
    ? [
        { title: 'Needs, 50%', target: Math.round((income ?? 0) * 0.5), rows: rows.filter((r) => !r.removes && isNeed(r.categoryId)) },
        { title: 'Wants, 30%', target: Math.round((income ?? 0) * 0.3), rows: rows.filter((r) => !r.removes && !isNeed(r.categoryId)) },
      ]
    : [{ title: 'Monthly budgets', rows: rows.filter((r) => !r.removes) }]
  const removed = rows.filter((r) => r.removes)
  const summary = [count.added && `${count.added} new`, count.changed && `${count.changed} changed`, count.removed && `${count.removed} removed`].filter(Boolean).join(', ')
  const head = (title: string, target?: Cents) => <div className="between bud-preview-head"><h3>{title}</h3>{target !== undefined && <span className="text-3"><Money value={target} precision="whole" /></span>}</div>
  const line = (r: (typeof rows)[number]) => {
    const c = categories.get(r.categoryId)
    const name = c?.name ?? 'Deleted category'
    const on = !skipped.has(r.categoryId)
    return (
      <li key={r.categoryId} className={`bud-preview-row ${on ? '' : 'is-off'}`}>
        <Checkbox checked={on} onChange={(v) => toggle(r.categoryId, v)} label={r.removes ? `Remove ${name} budget` : `Include ${name}`} hideLabel />
        <CategoryIcon category={c} size="sm" />
        <span className="grow"><span className="truncate strong">{name}</span><span className="hint">{r.current ? <>Now <Money value={r.current.amount} precision="whole" /> a {{ weekly: 'week', monthly: 'month', yearly: 'year' }[r.current.period]}</> : 'New'}</span></span>
        {r.removes ? <span className={on ? 'text-negative text-sm' : 'text-3 text-sm'}>{on ? 'Removed' : 'Kept'}</span>
          : on ? <MoneyInput className="bud-preview-input" label={`${name} amount`} hideLabel value={edits[r.categoryId] === undefined ? r.next : edits[r.categoryId]} onChange={(v) => setEdits((e) => ({ ...e, [r.categoryId]: v }))} error={tried && !(r.next! > 0) ? 'Above zero' : null} />
            : <span className="text-3 text-sm">{r.current ? 'Kept' : 'Not added'}</span>}
      </li>
    )
  }
  return (
    <Dialog
      open onClose={onClose} title={current.title} size="lg" onSubmit={apply} closeOnBackdrop={false} description="Nothing changes until you apply it. Untick anything you want to leave as it is."
      footer={<><Button variant="ghost" icon={<ArrowLeft size={17} />} onClick={() => choose(null)}>Back</Button><span className="grow text-sm text-3 bud-preview-sum">{touched ? summary : 'No changes'}</span><Button type="submit" variant="primary" disabled={!touched}>Apply budgets</Button></>}
    >
      {template === '50-30-20' && (
        <MoneyInput
          label="Monthly income after tax" value={income} onChange={(v) => { setIncome(v); setEdits({}) }} error={!income || income <= 0 ? 'Enter your monthly income to see the amounts.' : null}
          hint={averages.income ? `Your average over ${base}.` : undefined}
        />
      )}
      {sections.map((s) => s.rows.length > 0 && <section key={s.title}>{head(s.title, 'target' in s ? s.target : undefined)}<ul>{s.rows.map(line)}</ul></section>)}
      {template === '50-30-20' && !!income && income > 0 && <section>{head('Saving, 20%', Math.round(income * 0.2))}<p className="hint">Not a budget. Put it towards a goal, investments or extra debt payments.</p></section>}
      {removed.length > 0 && <section>{head('Not in this template')}<ul>{removed.map(line)}</ul></section>}
      <div className="between bud-preview-total"><span>Total a month</span><span>{totalNow > 0 && <span className="text-3">was <Money value={totalNow} precision="whole" />, now </span>}<Money value={totalAfter} precision="whole" className="strong" /></span></div>
      {count.changed > 0 && <p className="hint">Changed budgets keep their start month, so earlier months are measured against the new amounts too.</p>}
    </Dialog>
  )
}
