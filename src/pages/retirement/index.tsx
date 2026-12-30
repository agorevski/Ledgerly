import { useCallback, useMemo, useState } from 'react'
import { href, navigate, save, useLedgerData, useRoute, useToday } from '@/app'
import { newId, put, useLedger } from '@/core/store'
import type { RetirementPlan } from '@/core/types'
import { readReturns, retirementAccounts, retirementSnapshot, type Plan } from '@/engine/retirement/plan'
import { createProjector, newPlan, problem, resolvePlan } from '@/engine/retirement/projection'
import { stressSuccess } from '@/engine/retirement/scenarios'
import { Button, Card, confirm, Money, Select, Stat, TextField } from '@/ui'
import { Compare } from './Compare'
import Income from './Income'
import { Lifetime } from './Lifetime'
import { Overview } from './Overview'
import { FieldValidity } from './Fields'
import Risk, { Allocation } from './Risk'
import Spending from './Spending'
import Tax from './Tax'
import './retirement.css'

const tabs = {
  overview: 'Overview', plan: 'Lifetime plan', compare: 'Scenarios', spending: 'Spending',
  risk: 'Portfolio risk', income: 'Income & health', tax: 'Tax',
}
const empty: RetirementPlan[] = []

export default function Retirement() {
  const ledger = useLedgerData()
  const today = useToday()
  const year = Number(today.slice(0, 4))
  const { path } = useRoute()
  const { settings } = ledger
  const usd = settings.currency === 'USD'
  const saved = settings.retirementPlans ?? empty
  const snapshot = useMemo(() => retirementSnapshot(ledger, today), [ledger, today])
  const data = useMemo(() => retirementAccounts(ledger), [ledger])
  const [selected, select] = useState(saved[0]?.id ?? '')
  const [edits, setEdits] = useState<RetirementPlan | null>(null)
  const [history, setHistory] = useState<string | null>(null)
  const [invalid, setInvalid] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const report = useCallback((id: string, error: boolean) => {
    setInvalid((ids) => ids.includes(id) === error ? ids : error ? [...ids, id] : ids.filter((key) => key !== id))
  }, [])
  const invalidHistory = history !== null && readReturns(history) === null
  const base = useMemo(() => saved.find((x) => x.id === selected) ?? saved[0] ?? newPlan(snapshot, year), [saved, selected, snapshot, year])
  const draft = edits ?? base
  const tab = Object.hasOwn(tabs, path[0]) ? path[0] : base.id ? 'overview' : 'plan'
  const edit = (patch: Partial<RetirementPlan>) => setEdits((old) => ({ ...(old ?? base), ...patch }))
  const change = (patch: Partial<Plan>) => setEdits((old) => {
    const item = old ?? base
    return { ...item, assumptions: { ...item.assumptions, ...patch } }
  })
  const { assumptions, events } = draft
  const plan = useMemo(() => resolvePlan({ assumptions }, snapshot, year, usd), [assumptions, snapshot, year, usd])
  const issue = problem(plan, draft)
  const [project] = useState(createProjector)
  const projection = useMemo(() => issue ? null : project(plan, events), [project, plan, events, issue])
  const stressed = useCallback((loss: number) => projection ? stressSuccess(projection, loss) : 0, [projection])

  const discard = () => {
    setEdits(null)
    setHistory(null)
    setInvalid([])
    setRevision((v) => v + 1)
  }
  const open = async (item: RetirementPlan) => {
    if ((edits || invalidHistory || invalid.length) && !await confirm({ title: 'Discard unsaved changes?', message: 'Only the current draft will be lost.', confirmLabel: 'Discard' })) return
    select(item.id)
    discard()
    navigate(href('retirement', 'overview'))
  }
  const store = (retirementPlans: RetirementPlan[], label: string) =>
    save(label, [put('settings', { ...useLedger.getState().settings, retirementPlans })], { undo: label })
  const persist = (copy: boolean) => {
    const name = draft.name.trim()
    const item = { ...draft, year, id: copy || !draft.id ? newId() : draft.id,
      name: copy && name === base.name ? `${name} (copy)` : name }
    void store([item, ...saved.filter((s) => s.id !== item.id)], 'Retirement plan saved')
    select(item.id)
    discard()
  }
  const remove = async () => {
    if (await confirm({ title: 'Delete this retirement plan?', message: 'This also discards unsaved changes to it. Accounts and transactions stay intact.', confirmLabel: 'Delete plan', tone: 'danger' })) {
      void store(saved.filter((s) => s.id !== base.id), 'Retirement plan deleted')
      discard()
      select('')
    }
  }
  const canSave = !!draft.name.trim() && !issue && !invalidHistory && !invalid.length
  return <div className="page stack fire-page">
    <div className="row-wrap fire-toolbar">
      {saved.length > 0 && <Select label="Saved plans" value={base.id} options={saved.map((x) => ({ label: x.name, value: x.id }))}
        onChange={(id) => void open(saved.find((x) => x.id === id)!)} />}
      <TextField label="Plan name" value={draft.name} maxLength={80} onChange={(name) => edit({ name })} />
      <Button variant="primary" disabled={!canSave} onClick={() => persist(false)}>Save plan</Button>
      {base.id && <><Button disabled={!canSave} onClick={() => persist(true)}>Save a copy</Button>
        <Button onClick={remove}>Delete plan</Button></>}
      {(edits || invalidHistory || invalid.length > 0) && <Button onClick={discard}>Discard edits</Button>}
    </div>
    {draft.year !== year && <p role="alert">Saved in {draft.year}. Update household ages and review inputs for {year} before saving again.</p>}
    <nav className="fire-tabs" aria-label="Retirement tools">{Object.entries(tabs).map(([key, label]) =>
      <a key={key} href={href('retirement', key)} aria-current={tab === key ? 'page' : undefined}>{label}</a>)}</nav>
    <Card className="stack-sm">
      <div className="fire-grid">
        <Stat label={plan.manual ? 'Custom balances' : 'Investable assets'} value={<Money value={plan.assets} precision="whole" />} />
        <Stat label="Retirement age" value={plan.retire} sub={`Through age ${plan.end}`} />
        <Stat label="Pooled success" value={projection ? `${projection.result.success.toFixed(1)}%` : '—'} sub={`Target ${plan.target}%`} />
        <Stat label="Annual living budget" value={<Money value={plan.essential + plan.flex} precision="whole" />} />
      </div>
      <p className="hint">{edits || !base.id ? 'Unsaved draft. Save before leaving Retirement. ' : ''}
        {plan.volatility ? '2,000 simulated paths' : 'One constant-return path'} · {plan.includeTax ? 'Estimated US taxes' : 'Before withdrawal taxes'} · Not a guarantee. Review assumptions and account access before acting.</p>
      {snapshot.incomplete && !plan.manual && <p role="alert">Some holdings have estimated or missing prices. Starting wealth may be incomplete.</p>}
      {projection?.gap && <p role="alert">The withdrawal model has a funding gap at age {projection.gap.age}, even if pooled assets appear sufficient.</p>}
      {projection && !plan.includeTax && projection.bridge !== null && <p role="alert">Cash and taxable savings alone run short at age {projection.bridge} without investment growth, using median spending. Review early access and other funding sources.</p>}
      {issue && <p role="alert">{issue} <a href={href('retirement', 'plan')}>Edit lifetime plan</a></p>}
      {invalid.length > 0 && <p role="alert">Correct or revert invalid fields before saving. Projections use the last valid amounts.</p>}
      {invalidHistory && <p role="alert">Historical replay still uses the last valid series. Correct the returns in Lifetime plan before saving.</p>}
    </Card>
    <FieldValidity.Provider key={revision} value={report}>
      {tab === 'plan' && <Lifetime key={base.id} {...{ plan, draft, snapshot, change, edit, usd, history, setHistory }} />}
      {tab === 'income' && <Income {...{ plan, change }} />}
      {tab === 'risk' && !projection && <Allocation {...{ plan, change }} />}
      {projection && <>
        {tab === 'overview' && <Overview {...{ projection, snapshot, data, today }} />}
        {tab === 'compare' && <Compare {...{ draft, projection, saved, snapshot, usd, open }} />}
        {tab === 'spending' && <Spending {...{ projection, change }} actual={snapshot.actual} />}
        {tab === 'risk' && <Risk {...{ plan, data, today, change, stressed }} flows={projection.flows} />}
        {tab === 'tax' && (usd ? <Tax {...{ plan, data, today, change }} flows={projection.beforeTax} /> :
          <Card>US withdrawal tax estimates require a USD ledger. No currency conversion is assumed.</Card>)}
      </>}
    </FieldValidity.Provider>
  </div>
}
