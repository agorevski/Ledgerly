import { useMemo, useState } from 'react'
import { href, openTransaction, useLedgerData } from '@/app'
import { fmtDate } from '@/core/dates'
import type { Category, Transaction } from '@/core/types'
import { plural } from '@/core/text'
import { txEffect } from '@/engine'
import { correctCategory } from '@/integrations/pipeline'
import { merchantKey } from '@/integrations/pipeline/text'
import { Button, CategoryIcon, EmptyState, LinkButton, Money, Segmented, Select, Switch, toast, toastUndo, type SelectOption } from '@/ui'
import { KINDS } from '../investments/parts'
import { categoryOption } from '../transactions/shared'
import { nextJob, patchJob, type Job } from './flow'
import { Line, WindowList } from './parts'
import { finish } from './Report'

type View = 'merchant' | 'row' | 'investment'
interface Group { key: string; name: string; rows: Transaction[]; total: number; categoryId?: string; mixed: boolean }

/** The imported records, with quick category changes that can be remembered. */
export function Corrections({ job }: { job: Job }) {
  const { transactions, activities, holdings, categories } = useLedgerData()
  const [remember, setRemember] = useState(true)
  const [show, setShow] = useState<'open' | 'all'>('open')
  const ids = useMemo(() => new Set([...job.report!.transactionIds, ...job.report!.activityIds]), [job.report])
  const all = useMemo(() => transactions.filter((t) => ids.has(t.id)).sort((a, b) => (a.date < b.date ? 1 : -1)), [transactions, ids])
  const moves = useMemo(() => activities.filter((a) => ids.has(a.id)).sort((a, b) => (a.date < b.date ? 1 : -1)), [activities, ids])
  const [view, setView] = useState<View>(all.length ? 'merchant' : 'investment')
  const editable = useMemo(() => all.filter((t) => t.type !== 'transfer' && !t.splits?.length), [all])
  const without = editable.filter((t) => !t.categoryId)
  const list = show === 'open' && without.length ? without : view === 'merchant' ? editable : all
  const groups = useMemo(() => {
    const m = new Map<string, Group>()
    for (const t of view === 'merchant' ? list : []) {
      const key = merchantKey(t.payee) + (txEffect(t, t.accountId) > 0 ? '+' : '-')
      const g = m.get(key)
      if (!g) m.set(key, { key, name: t.payee, rows: [t], total: txEffect(t, t.accountId), categoryId: t.categoryId, mixed: false })
      else { g.rows.push(t); g.total += txEffect(t, t.accountId); if (g.categoryId !== t.categoryId) g.mixed = true }
    }
    return [...m.values()].sort((a, b) => b.rows.length - a.rows.length || Math.abs(b.total) - Math.abs(a.total))
  }, [list, view])
  const options = useMemo(() => {
    const of = (kind: Category['kind'], group: string) => categories.filter((c) => c.kind === kind && !c.archived).map((c) => categoryOption(c, group))
    return { out: of('expense', 'Expenses'), in: [...of('income', 'Income'), ...of('expense', 'Refunds')] } as Record<'in' | 'out', SelectOption[]>
  }, [categories])
  const change = async (rows: Transaction[], categoryId: string) => {
    try {
      await correctCategory(rows.map((t) => t.id), categoryId, remember)
      toastUndo(`${rows.length === 1 ? rows[0].payee : plural(rows.length, 'row')} changed${remember ? ', and remembered for next time' : ''}`)
    } catch (e) { toast({ tone: 'error', message: (e as Error).message }) }
  }
  const pick = (rows: Transaction[], label: string, value: string | undefined, direction: 'in' | 'out') => (
    <Select className="im-category" label={`Category for ${label}`} hideLabel searchable value={value ?? null} placeholder={value === undefined ? 'Choose a category' : undefined} options={options[direction]} onChange={(v) => void change(rows, v)} />
  )
  const symbol = (id?: string) => { const h = holdings.find((x) => x.id === id); return h?.symbol || h?.name || '' }
  return (
    <section className="card im-card">
      <header className="im-head"><div className="grow"><h2 className="section-title">Look through what was imported</h2><p className="text-2" aria-live="polite">{without.length ? `${plural(without.length, 'row')} without a category` : 'Everything has a category.'}</p></div></header>
      <div className="im-body">
        <div className="im-toolbar">
          <Segmented label="View" size="sm" value={view} onChange={setView} options={([['merchant', 'By merchant', all.length], ['row', 'Every row', all.length], ['investment', 'Investments', moves.length]] as const).filter(([, , n]) => n).map(([value, label]) => ({ value, label }))} />
          {view !== 'investment' && without.length > 0 && <Segmented label="Rows shown" size="sm" value={show} onChange={setShow} options={[{ value: 'open', label: 'Without category' }, { value: 'all', label: 'All' }]} />}
        </div>
        {view !== 'investment' && <Switch label="Remember my choices" description="The next import gives the same merchant the same category. You can edit these rules in Settings." checked={remember} onChange={setRemember} />}
        {view === 'merchant' && (groups.length ? (
          <WindowList
            rows={groups} height={60} tall={104} label="Merchants" keyOf={(g) => g.key} className="has-select"
            render={(g) => (
              <div className="im-line">
                <CategoryIcon category={g.mixed ? undefined : categories.find((c) => c.id === g.categoryId)} />
                <span className="grow im-line-main"><span className="truncate strong">{g.name}</span><span className="hint truncate">{g.rows.length === 1 ? fmtDate(g.rows[0].date) : `${plural(g.rows.length, 'row')}, latest ${fmtDate(g.rows[0].date)}`}</span></span>
                <span className="im-line-amount"><Money value={g.total} sign="always" tone="income" /></span>
                {pick(g.rows, g.name, g.mixed ? undefined : g.categoryId, g.total > 0 ? 'in' : 'out')}
              </div>
            )}
          />
        ) : <EmptyState compact title="Nothing to choose here">These rows are transfers or already split.</EmptyState>)}
        {view === 'row' && (
          <WindowList
            key={show} rows={list} height={60} tall={104} label="Imported rows" keyOf={(t) => t.id} className="has-select"
            render={(t) => (
              <Line d={{ date: t.date, title: t.payee || 'Transaction', detail: [], amount: txEffect(t, t.accountId) }} sub={t.notes ?? ''} badge={<Button size="sm" variant="ghost" aria-label={`Edit ${t.payee}`} onClick={() => openTransaction({ id: t.id })}>Edit</Button>}>
                {t.type === 'transfer' ? <span className="im-category text-3">Transfer</span> : t.splits?.length ? <span className="im-category text-3">Split</span> : pick([t], t.payee, t.categoryId, txEffect(t, t.accountId) > 0 ? 'in' : 'out')}
              </Line>
            )}
          />
        )}
        {view === 'investment' && (
          <WindowList
            rows={moves} height={56} tall={62} label="Imported investment activity" keyOf={(a) => a.id}
            render={(a) => (
              <Line d={{ date: a.date, title: `${KINDS[a.kind].label} ${symbol(a.holdingId)}`, detail: [a.quantity ? `${a.quantity} shares` : '', a.kind === 'transfer-in' && a.quantity && a.costBasis === undefined ? 'Cost unknown' : '', a.description ?? ''].filter(Boolean), ...(a.cash || !a.quantity ? { amount: a.cash } : {}) }}>
                <LinkButton variant="ghost" size="sm" href={a.holdingId ? href('investments', a.holdingId) : href('investments', ['activity'])} aria-label={`Open ${KINDS[a.kind].label} ${symbol(a.holdingId)} to correct it`}>Open</LinkButton>
              </Line>
            )}
          />
        )}
      </div>
      <footer className="im-foot">
        <Button variant="ghost" onClick={() => patchJob(job.id, { stage: 'report' })}>Back to the report</Button><span className="grow" />
        <Button variant="primary" onClick={() => finish(job)}>{nextJob(job.id) ? 'Next file' : 'Done'}</Button>
      </footer>
    </section>
  )
}
