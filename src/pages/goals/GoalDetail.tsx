import { ArrowLeft, Minus, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { href, openTransaction, usePageTitle, useToday } from '@/app'
import { GoalScene, Legend, LineChart, type LineSeries } from '@/charts'
import { fmtDate, fmtMonthYear, monthOf } from '@/core/dates'
import { money0 } from '@/core/money'
import { put } from '@/core/store'
import type { Goal } from '@/core/types'
import { balances, forecast, goalSeries, type GoalStatus } from '@/engine'
import { Badge, Button, Card, EmptyState, IconButton, LinkButton, Money, Stat, useMoneyText, usePrivacy } from '@/ui'
import { Callout } from '../cash-flow/Callout'
import { setArchived, type OpenDialog } from './actions'
import { lowestSaved, statusText, type Contribution, type Overcommitted } from './logic'
import { GoalMenu, GoalRing } from './parts'
import { save } from './save'
import { useLedgerData } from './use-ledger-data'

const PAGE = 12

export function GoalDetail({ status, over, open }: { status: GoalStatus; over?: Overcommitted; open: OpenDialog }) {
  const { goal } = status
  const data = useLedgerData()
  const today = useToday()
  const text = useMoneyText()
  const hidden = usePrivacy()
  usePageTitle(goal.name)
  useEffect(() => { window.scrollTo(0, 0) }, [])
  const account = data.accounts.find((a) => a.id === goal.accountId)
  const balance = useMemo(() => (account ? balances(data, today)[account.id] : 0), [account, data, today])
  const series = useMemo(() => {
    const all = goalSeries(goal, today)
    const split = all.findIndex((p) => p.projected)
    const saved: LineSeries = { key: 'saved', name: 'Set aside', color: 'var(--accent)', area: true, points: split < 0 ? all : all.slice(0, split), endDot: split < 0 }
    return split < 0 ? [saved] : [saved, { key: 'plan', name: 'Projected', color: 'var(--accent)', dashed: true, points: all.slice(split - 1), endDot: true }]
  }, [goal, today])
  const cover = useMemo(() => {
    if (!goal.isEmergencyFund) return null
    const f = forecast(data, today)
    return f.coverMonthsNow && f.points[0].balance > 0 ? (f.coverMonthsNow * status.saved) / f.points[0].balance : null
  }, [data, goal.isEmergencyFund, status.saved, today])
  const needed = status.requiredMonthly
  const late = (status.state === 'behind' || status.state === 'no-plan') && needed && goal.targetDate! > today
  const update = (patch: Partial<Goal>, message: string) => save('Edit goal', [put('goals', { ...goal, ...patch })], message)

  return (
    <div className="stack">
      <div className="between gl-bar">
        <LinkButton variant="ghost" className="gl-back" href={href('goals')} icon={<ArrowLeft size={17} aria-hidden />}>All goals</LinkButton>
        <div className="row-wrap">
          {goal.archived ? <Button onClick={() => setArchived(goal, false)}>Restore</Button> : (
            <>
              <Button icon={<Minus size={17} />} onClick={() => open({ kind: 'money', goalId: goal.id, mode: 'withdraw' })}>Take out</Button>
              <Button icon={<Plus size={17} />} variant="primary" onClick={() => open({ kind: 'money', goalId: goal.id, mode: 'add' })}>Add money</Button>
            </>
          )}
        </div>
      </div>
      <section className="gl-card gl-hero" aria-label={goal.name}>
        <GoalScene scene={goal.scene} />
        <div className="gl-card-body">
          <div className="grow">
            <h2>{goal.name}</h2>
            {goal.description && <p>{goal.description}</p>}
            <div className="gl-amount"><b><Money value={status.saved} precision="whole" /></b> of <Money value={goal.target} precision="whole" /></div>
            <div>{goal.archived ? 'Archived' : statusText(status)}</div>
          </div>
          <GoalRing status={status} size={94} />
        </div>
        <GoalMenu status={status} open={open} />
      </section>
      {status.state === 'done' && !goal.archived && (
        <Callout title="You reached this goal" action={<Button size="sm" onClick={() => setArchived(goal, true)}>Archive</Button>}>
          Once you spend the money, archive the goal so it no longer counts as set aside.
        </Callout>
      )}
      {late && !goal.archived && (
        <Callout
          tone="warning" title={`${text.money0(needed)} a month would finish by ${fmtMonthYear(monthOf(goal.targetDate!))}`}
          action={<Button size="sm" onClick={() => update({ monthly: needed }, 'Monthly amount updated')}>Use this amount</Button>}
        >{goal.monthly > 0 ? `The plan is ${text.money0(goal.monthly)} a month now.` : 'No monthly amount is set yet.'}</Callout>
      )}
      {over && account && (
        <Callout tone="warning" title={`Goals linked to ${account.name} add up to more than it holds`}>
          They come to {text.money0(over.saved)} and the balance is {text.money0(over.balance)}.
        </Callout>
      )}
      <div className="grid grid-main">
        <div className="stack">
          <Card title="Projection" aside={<Legend items={series.map((s) => ({ key: s.key, label: s.name, color: 'var(--accent)', shape: s.dashed ? 'dashed' as const : 'dot' as const }))} />}>
            <LineChart
              series={series} label={`${goal.name} projection`} height={260} zero hideValues={hidden} formatValue={money0} today={series.length > 1 ? today : undefined}
              reference={{ value: goal.target, label: `Target ${text.money0(goal.target)}`, color: 'var(--text-3)' }}
            />
            {status.state === 'no-plan' && <p className="hint">Set a larger monthly amount to see a projected finish.</p>}
          </Card>
          <History goal={goal} open={open} />
        </div>
        <Card className="gl-details" title="Details" aside={<IconButton size="sm" label="Edit goal" icon={<Pencil size={16} />} onClick={() => open({ kind: 'form', goal })} />}>
          <div className="gl-facts">
            <Stat label="Left to save" value={<Money value={status.remaining} />} />
            <Stat label="Monthly amount" value={<Money value={goal.monthly} />} sub={needed && status.state !== 'done' ? `${text.money(needed)} needed to meet your date` : undefined} />
            <Stat label="Target date" value={goal.targetDate ? fmtDate(goal.targetDate) : 'Not set'} />
            {cover !== null && <Stat label={<Badge tone="accent">Emergency fund</Badge>} value={`${cover.toFixed(1)} months`} sub="of your usual outgoings covered" />}
            <Stat label="Linked account" value={account ? <a className="link" href={href('accounts', [account.id])}>{account.name}</a> : 'None'} sub={account && <>Balance <Money value={balance} /></>} />
          </div>
          <hr className="divider" />
          <p className="hint">Adding to this goal earmarks money. It does not move any. If you also move money between accounts, record that as a transfer.</p>
          <Button className="gl-transfer" size="sm" onClick={() => openTransaction({ defaults: { type: 'transfer', ...(goal.accountId ? { toAccountId: goal.accountId } : {}), ...(goal.monthly ? { amount: goal.monthly } : {}) } })}>Record a transfer</Button>
        </Card>
      </div>
    </div>
  )
}

function History({ goal, open }: { goal: Goal; open: OpenDialog }) {
  const [shown, setShown] = useState(PAGE)
  const rows = useMemo(() => {
    let total = goal.startingAmount
    return [...goal.contributions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((c) => ({ c, total: (total += c.amount) })).reverse()
  }, [goal])
  const remove = (c: Contribution) =>
    save('Delete goal entry', [put('goals', { ...goal, contributions: goal.contributions.filter((x) => x.id !== c.id) })], 'Entry deleted')
  return (
    <Card title="History" padded={false}>
      {!rows.length && !goal.startingAmount ? (
        <EmptyState compact title="Nothing set aside yet">Money you add to this goal is listed here.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table gl-history">
            <thead><tr><th>Date</th><th>Note</th><th className="t-right">Amount</th><th className="t-right gl-wide">Total</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map(({ c, total }) => {
                const stuck = lowestSaved({ ...goal, contributions: goal.contributions.filter((x) => x.id !== c.id) }) < 0
                return (
                  <tr key={c.id}>
                    <td>{fmtDate(c.date)}</td>
                    <td className="text-2">{c.note || (c.amount < 0 ? 'Taken out' : 'Added')}</td>
                    <td className="t-right"><Money value={c.amount} sign="always" tone="income" /></td>
                    <td className="t-right text-2 gl-wide"><Money value={total} /></td>
                    <td className="t-right">
                      <span className="gl-actions">
                        <IconButton size="sm" label="Edit entry" icon={<Pencil size={15} />} onClick={() => open({ kind: 'money', goalId: goal.id, mode: 'add', entry: c })} />
                        <IconButton size="sm" label={stuck ? 'Later withdrawals depend on this entry' : 'Delete entry'} disabled={stuck} icon={<Trash2 size={15} />} onClick={() => remove(c)} />
                      </span>
                    </td>
                  </tr>
                )
              })}
              {shown >= rows.length && (
                <tr>
                  <td>{fmtDate(goal.startDate)}</td><td className="text-2">Starting amount</td>
                  <td className="t-right"><Money value={goal.startingAmount} /></td><td className="t-right text-2 gl-wide"><Money value={goal.startingAmount} /></td><td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {shown < rows.length && <div className="gl-foot"><Button size="sm" variant="ghost" onClick={() => setShown(rows.length)}>Show all {rows.length} entries</Button></div>}
    </Card>
  )
}
