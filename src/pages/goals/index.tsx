import { Plus, Target } from 'lucide-react'
import { useMemo, useState, type CSSProperties } from 'react'
import { href, navigate, useIsMobile, useRoute, useToday } from '@/app'
import { GoalScene } from '@/charts'
import { fmtMonthYear, monthOf } from '@/core/dates'
import { balances, goalStatus, type GoalStatus } from '@/engine'
import { Button, Card, EmptyState, Money, Stat, useMoneyText } from '@/ui'
import { Callout } from '../cash-flow/Callout'
import type { GoalDialog, OpenDialog } from './actions'
import { ContributionDialog } from './ContributionDialog'
import { GoalDetail } from './GoalDetail'
import { GoalForm } from './GoalForm'
import './goals.css'
import { byOrder, cardSpans, nextToFinish, overcommitted, plural, statusText } from './logic'
import { GoalMenu, GoalRing } from './parts'
import { useLedgerData } from './use-ledger-data'

export default function GoalsPage() {
  const data = useLedgerData()
  const today = useToday()
  const { path } = useRoute()
  const [dialog, setDialog] = useState<GoalDialog | null>(null)
  const statuses = useMemo(() => [...data.goals].sort(byOrder).map((g) => goalStatus(g, today)), [data.goals, today])
  const held = useMemo(() => balances(data, today), [data, today])
  const over = useMemo(() => overcommitted(statuses, held), [statuses, held])
  const current = path[0] ? statuses.find((s) => s.goal.id === path[0]) : undefined
  const money = dialog?.kind === 'money' ? data.goals.find((g) => g.id === dialog.goalId) : undefined
  return (
    <div className="page">
      {path[0]
        ? current
          ? <GoalDetail key={current.goal.id} status={current} over={over.find((o) => o.accountId === current.goal.accountId && !current.goal.archived)} open={setDialog} />
          : <EmptyState icon={<Target size={22} />} title="This goal no longer exists" action={<Button onClick={() => navigate(href('goals'))}>All goals</Button>}>It may have been deleted.</EmptyState>
        : <Overview statuses={statuses} over={over} open={setDialog} />}
      {dialog?.kind === 'form' && <GoalForm goal={dialog.goal} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'money' && money && <ContributionDialog goal={money} mode={dialog.mode} entry={dialog.entry} onClose={() => setDialog(null)} />}
    </div>
  )
}

function Overview({ statuses, over, open }: { statuses: GoalStatus[]; over: ReturnType<typeof overcommitted>; open: OpenDialog }) {
  const { accounts } = useLedgerData()
  const text = useMoneyText()
  const active = statuses.filter((s) => !s.goal.archived)
  const archived = statuses.filter((s) => s.goal.archived)
  const next = nextToFinish(active)
  const spans = cardSpans(active.length)
  const create = <Button icon={<Plus size={17} />} onClick={() => open({ kind: 'form' })}>New goal</Button>
  if (!statuses.length)
    return (
      <EmptyState icon={<Target size={22} />} title="Save for something that matters" action={<Button variant="primary" icon={<Plus size={17} />} onClick={() => open({ kind: 'form' })}>New goal</Button>}>
        Set a target and a monthly amount, and see when you will get there. Goals earmark money you already have and never move it.
      </EmptyState>
    )
  return (
    <div className="stack">
      <div className="gl-head">
        <Stat label="Set aside for goals" size="xl" value={<Money value={active.reduce((s, g) => s + g.saved, 0)} precision="whole" />} />
        <Stat label="Going in each month" size="lg" value={<Money value={active.reduce((s, g) => s + (g.state === 'done' ? 0 : g.goal.monthly), 0)} precision="whole" />} />
        {next && <Stat label="Next to finish" size="lg" value={<>{next.goal.name} <small className="gl-when">{fmtMonthYear(monthOf(next.finish!))}</small></>} />}
        <div className="gl-new">{create}</div>
      </div>
      {over.map((o) => {
        const name = accounts.find((a) => a.id === o.accountId)?.name ?? 'an account'
        return (
          <Callout key={o.accountId} tone="warning" title={`Goals linked to ${name} add up to more than it holds`}>
            They come to {text.money0(o.saved)} and the balance is {text.money0(o.balance)}, so {text.money0(o.over)} is not covered. Take money out of a goal, archive one you have spent, or link it elsewhere.
          </Callout>
        )
      })}
      {active.length > 0
        ? <div className="gl-grid">{active.map((s, i) => <GoalCard key={s.goal.id} status={s} span={spans[i]} open={open} />)}</div>
        : <Card><EmptyState compact title="No active goals">Restore one below or start a new one.</EmptyState></Card>}
      <p className="hint">Goals earmark money you already have. Adding to a goal or taking money out never moves it between accounts.</p>
      {archived.length > 0 && (
        <details className="card gl-archived">
          <summary>{plural(archived.length, 'archived goal')}</summary>
          <ul className="list-lined">
            {archived.map((s) => (
              <li key={s.goal.id} className="list-row">
                <span className="gl-thumb"><GoalScene scene={s.goal.scene} /></span>
                <a className="grow gl-plain" href={href('goals', [s.goal.id])}><b className="truncate">{s.goal.name}</b><span className="hint"><Money value={s.saved} precision="whole" /> of <Money value={s.goal.target} precision="whole" /></span></a>
                <GoalMenu status={s} open={open} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function GoalCard({ status, span, open }: { status: GoalStatus; span: number; open: OpenDialog }) {
  const { goal } = status
  const mobile = useIsMobile()
  const large = span >= 7 && !mobile
  return (
    <article className={`gl-card ${large ? 'is-large' : ''}`} style={{ '--span': span } as CSSProperties}>
      <a href={href('goals', [goal.id])}>
        <GoalScene scene={goal.scene} />
        <div className="gl-card-body">
          <div className="grow">
            <h3>{goal.name}</h3>
            {large && goal.description && <p>{goal.description}</p>}
            <div className="gl-amount"><b><Money value={status.saved} precision="whole" /></b> of <Money value={goal.target} precision="whole" /></div>
            <div>{statusText(status)}</div>
          </div>
          <GoalRing status={status} size={large ? 94 : 66} />
        </div>
      </a>
      <GoalMenu status={status} open={open} />
    </article>
  )
}
