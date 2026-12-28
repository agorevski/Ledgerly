import { CircleCheck, Pencil, Plus, TrendingDown, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { href, navigate, setQuery, useRoute, useToday } from '@/app'
import { Legend, LineChart } from '@/charts'
import { fmtMonth, fmtMonthYear, monthOf } from '@/core/dates'
import { money, pct } from '@/core/money'
import { put } from '@/core/store'
import type { Account, Cents, LedgerData } from '@/core/types'
import { debtsFrom, type Debt, type Strategy } from '@/engine'
import { AccountIcon, Button, Card, EmptyState, Masked, Money, MoneyInput, PopoverTrigger, ProgressBar, Segmented, Slider, Stat, TextField, toastUndo, useMoneyText, usePrivacy } from '@/ui'
import { save } from '../accounts/actions'
import { numberText, parseNumber } from '../accounts/logic'
import { inOrder, plural, useData } from '../accounts/shared'
import { chartMonths, chartPoints, compare, duration, peaks, shortfalls } from './logic'
import './debt.css'

const NAMES: Record<Strategy, string> = { avalanche: 'Avalanche', snowball: 'Snowball', minimum: 'Minimums only' }
const ABOUT: Record<Strategy, string> = {
  avalanche: 'Highest interest rate first. Costs the least.', snowball: 'Smallest balance first. Clears debts sooner one by one.', minimum: 'No extra, and freed-up payments are not reused.',
}
const amount = (s: string | null) => Math.max(0, Math.min(1e10, Math.round(Number(s)) || 0))

export default function DebtPage() {
  const data = useData()
  const today = useToday()
  const debts = useMemo(() => {
    const order = new Map(inOrder(data.accounts).map((a, i) => [a.id, i]))
    return debtsFrom(data, today).sort((a, b) => order.get(a.id)! - order.get(b.id)!)
  }, [data, today])
  const hasDebtAccounts = data.accounts.some((a) => a.kind === 'credit' || a.kind === 'loan')
  if (!debts.length) return (
    <div className="page wl-page">
      {hasDebtAccounts
        ? <EmptyState icon={<CircleCheck size={20} />} title="You do not owe anything" action={<Button onClick={() => navigate(href('accounts'))}>See accounts</Button>}>Your cards and loans are all paid off. A payoff plan appears here when one has a balance.</EmptyState>
        : <EmptyState icon={<TrendingDown size={20} />} title="Plan your way out of debt" action={<><Button variant="primary" icon={<Plus size={17} />} onClick={() => navigate(href('accounts', [], { add: 'loan' }))}>Add loan</Button><Button onClick={() => navigate(href('accounts', [], { add: 'credit' }))}>Add credit card</Button></>}>Add what you owe to see when it will be gone and how to pay less interest.</EmptyState>}
    </div>
  )
  return <Planner data={data} debts={debts} today={today} />
}

function Planner({ data, debts, today }: { data: LedgerData; debts: Debt[]; today: string }) {
  const { query } = useRoute()
  const privacy = usePrivacy()
  const text = useMoneyText()
  const [strategy, setStrategy] = useState<Strategy>(() => { const s = query.get('strategy'); return s === 'snowball' || s === 'minimum' ? s : 'avalanche' })
  const [extra, setExtra] = useState<Cents>(() => amount(query.get('extra')))
  const [lump, setLump] = useState<Cents>(() => amount(query.get('lump')))
  const [rows, setRows] = useState(12)
  // Kept in the address, so that a reload or the back button brings the plan back.
  useEffect(() => {
    const t = setTimeout(() => setQuery({ extra: extra || null, lump: lump || null, strategy: strategy === 'avalanche' ? null : strategy }), 300)
    return () => clearTimeout(t)
  }, [extra, lump, strategy])

  const account = (id: string) => data.accounts.find((a) => a.id === id)!
  const highest = useMemo(() => peaks(data, debts, today), [data, debts, today])
  const { plans, saved } = useMemo(() => compare(debts, extra, lump, today), [debts, extra, lump, today])
  const plan = plans[strategy]
  const short = useMemo(() => shortfalls(debts), [debts])
  const missing = debts.filter((d) => account(d.id).apr === undefined)
  const owed = debts.reduce((s, d) => s + d.balance, 0)
  const minimums = debts.reduce((s, d) => s + d.minPayment, 0)
  const rate = debts.reduce((s, d) => s + d.apr * d.balance, 0) / owed
  const months = chartMonths(plan, plans.minimum)
  const saving = strategy === 'minimum' ? null : saved(strategy)
  const better = strategy === 'snowball' && plan.totalInterest !== null && plans.avalanche.totalInterest !== null ? plan.totalInterest - plans.avalanche.totalInterest : 0
  const maxExtra = Math.max(100000, Math.ceil(extra / 50000) * 50000)
  const schedule = plan.series.slice(1)

  return (
    <div className="page wl-page">
      <div className="stack">
        {short.map(({ debt, interest }) => (
          <div key={debt.id} role="alert" className="wl-note tone-negative">
            <TriangleAlert size={18} aria-hidden />
            <span><Masked><b>{debt.name} is growing.</b> Its payment of {text.money(debt.minPayment)} does not cover about {text.money(interest)} of interest a month. Pay more than that each month to bring it down{plan.paidOff && strategy !== 'minimum' ? '. This plan still clears it, using extra and freed-up payments' : ''}.</Masked></span>
          </div>
        ))}
        {!plan.paidOff && strategy !== 'minimum' && <div role="alert" className="wl-note tone-negative"><TriangleAlert size={18} aria-hidden /><span><b>This plan never clears your debts.</b> Add more each month until a payoff date appears.</span></div>}
        {missing.length > 0 && <div className="wl-note tone-warning"><TriangleAlert size={18} aria-hidden /><span>{missing.map((d) => d.name).join(', ')} {missing.length === 1 ? 'has' : 'have'} no interest rate, so the plan treats {missing.length === 1 ? 'it' : 'them'} as interest free. Add the rate below.</span></div>}

        <div className="debt-main">
          <Card className="debt-inputs">
            <h2 className="card-title">Your plan</h2>
            <div>
              <Segmented block size="sm" label="Strategy" value={strategy} onChange={setStrategy} options={[{ value: 'avalanche', label: 'Avalanche' }, { value: 'snowball', label: 'Snowball' }, { value: 'minimum', label: 'Minimum' }]} />
              <p className="hint debt-about">{ABOUT[strategy]}</p>
            </div>
            <div>
              <MoneyInput label="Extra each month" value={extra || null} onChange={(v) => setExtra(amount(String(v ?? 0)))} disabled={strategy === 'minimum'} />
              <Slider label="Extra each month" value={extra} min={0} max={maxExtra} step={2500} onChange={setExtra} valueText={text.money0(extra)} disabled={strategy === 'minimum'} />
            </div>
            <MoneyInput label="One-off payment today" value={lump || null} onChange={(v) => setLump(amount(String(v ?? 0)))} disabled={strategy === 'minimum'} />
            <dl className="wl-dl debt-total">
              <div><dt>Minimum payments</dt><dd><Money value={minimums} /></dd></div>
              <div><dt>Extra</dt><dd><Money value={strategy === 'minimum' ? 0 : extra} /></dd></div>
              <div className="strong"><dt>You pay each month</dt><dd><Money value={minimums + (strategy === 'minimum' ? 0 : extra)} /></dd></div>
            </dl>
          </Card>
          <Card>
            <div className="wl-hero">
              <div>
                <div className="stat-label">Debt free</div>
                <div className="figure figure-xl">{plan.date ? fmtMonth(monthOf(plan.date)) : 'Never'}</div>
                <span className="text-3">{plan.months !== null ? `In ${duration(plan.months)}` : 'At this payment, the balance does not reach zero'}</span>
              </div>
              <Legend items={[{ key: 'p', label: NAMES[strategy], color: 'var(--accent)', shape: 'line' }, ...(strategy === 'minimum' ? [] : [{ key: 'm', label: 'Minimums only', color: 'var(--text-3)', shape: 'dashed' as const }])]} />
            </div>
            <LineChart
              label="Total owed" height={236} hideValues={privacy} formatValue={money} zero formatDate={(d) => fmtMonth(monthOf(d))}
              series={[
                { key: 'plan', name: NAMES[strategy], points: chartPoints(plan, months), color: 'var(--accent)', area: true },
                ...(strategy === 'minimum' ? [] : [{ key: 'min', name: 'Minimums only', points: chartPoints(plans.minimum, months), color: 'var(--text-3)', dashed: true }]),
              ]}
            />
            <div className="wl-strip">
              <Stat label="Owed today" value={<Money value={owed} precision="whole" />} sub={`${pct(rate / 100, 1)} average rate`} />
              <Stat label="Interest to pay" value={plan.totalInterest === null ? 'No end' : <Money value={plan.totalInterest} precision="whole" />} />
              <Stat label="Interest saved" value={saving ? <Money value={saving.interest} tone={saving.interest > 0 ? 'positive' : undefined} precision="whole" /> : strategy === 'minimum' ? 'None' : 'Not comparable'} sub={saving || strategy === 'minimum' ? 'against minimums only' : 'Minimums never clear the debt'} />
              <Stat label="Time saved" value={saving ? <span className={saving.months > 0 ? 'text-positive' : ''}>{duration(Math.max(0, saving.months))}</span> : strategy === 'minimum' ? 'None' : 'Not comparable'} />
            </div>
          </Card>
        </div>

        <Card padded={false} title="Your debts" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => navigate(href('accounts', [], { add: 'loan' }))}>Add debt</Button>}>
          <ul className="debt-list">
            {debts.map((d) => {
              const a = account(d.id)
              const paid = highest[d.id] > 0 ? 1 - d.balance / highest[d.id] : 0
              return (
                <li key={d.id}>
                  <AccountIcon account={a} />
                  <div className="debt-name"><a className="wl-link strong truncate" href={href('accounts', d.id)}>{d.name}</a><span className="hint truncate">{a.institution || (a.kind === 'loan' ? 'Loan' : 'Credit card')}</span></div>
                  <div className="debt-progress"><ProgressBar value={paid} label={`${d.name} paid off`} size="sm" color={a.color} /><span className="hint">{pct(paid)} paid off from a high of <Money value={highest[d.id]} precision="whole" /></span></div>
                  <Editable account={a} field="apr" debt={d} />
                  <Editable account={a} field="minPayment" debt={d} />
                  <div className="debt-owed"><Money value={d.balance} className="strong" /><span className="hint">owed</span></div>
                </li>
              )
            })}
          </ul>
        </Card>

        <Card padded={false} title="Compare strategies">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Strategy</th><th className="t-right">Debt free</th><th className="t-right">Interest</th><th className="t-right">Saved</th><th className="t-right debt-wide">Sooner by</th></tr></thead>
              <tbody>
                {(['avalanche', 'snowball', 'minimum'] as Strategy[]).map((s) => {
                  const p = plans[s]
                  const v = s === 'minimum' ? null : saved(s)
                  return (
                    <tr key={s} aria-selected={s === strategy} className="row-click" onClick={() => setStrategy(s)}>
                      <td><button type="button" className="wl-link strong" aria-pressed={s === strategy} onClick={(e) => { e.stopPropagation(); setStrategy(s) }}>{NAMES[s]}</button><span className="hint debt-wide-text">{ABOUT[s]}</span></td>
                      <td className="t-right">{p.date ? fmtMonthYear(monthOf(p.date)) : <span className="text-negative">Never</span>}</td>
                      <td className="t-right">{p.totalInterest === null ? <span className="text-negative">No end</span> : <Money value={p.totalInterest} precision="whole" />}</td>
                      <td className="t-right">{v ? <Money value={v.interest} tone={v.interest > 0 ? 'positive' : undefined} precision="whole" /> : ''}</td>
                      <td className="t-right debt-wide">{v ? duration(Math.max(0, v.months)) : ''}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {better > 0 && <p className="debt-tip text-2">Avalanche would save another <Money value={better} className="strong" /> in interest.</p>}
        </Card>

        <div className="debt-bottom">
          <Card title="Payoff order">
            <ol className="debt-order">
              {plan.debts.map((d, i) => (
                <li key={d.id}>
                  <span className={`debt-step num ${d.paidOff ? '' : 'is-stuck'}`}>{d.paidOff ? i + 1 : '!'}</span>
                  <span className="grow"><span className="strong truncate debt-block">{d.name}</span><span className="hint">{d.interest === null ? 'Never paid off at this payment' : <><Money value={d.interest} /> interest</>}</span></span>
                  <span className="wl-end">{d.date ? <>{fmtMonthYear(monthOf(d.date))}<span className="hint">{d.months ? duration(d.months) : 'Today'}</span></> : <span className="text-negative">Never</span>}</span>
                </li>
              ))}
            </ol>
          </Card>
          <Card padded={false} title="Month by month" aside={<span className="text-sm">Balance after each payment</span>}>
            {schedule.length ? (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Month</th>{debts.map((d) => <th key={d.id} className="t-right"><span className="debt-col truncate" title={d.name}>{d.name}</span></th>)}<th className="t-right">Total owed</th><th className="t-right">Change</th></tr></thead>
                    <tbody>
                      {schedule.slice(0, rows).map((m, i) => (
                        <tr key={m.month}>
                          <td className="debt-nowrap">{fmtMonth(monthOf(m.date))}</td>
                          {debts.map((d) => <td key={d.id} className="t-right">{m.balances[d.id] ? <Money value={m.balances[d.id]} precision="whole" /> : <span className="text-positive">Paid</span>}</td>)}
                          <td className="t-right strong"><Money value={m.total} precision="whole" /></td>
                          <td className="t-right text-2"><Money value={m.total - plan.series[i].total} precision="whole" sign="always" /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {schedule.length > rows && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setRows(rows + 24)}>Show more ({plural(schedule.length - rows, 'month')} left)</Button></div>}
              </>
            ) : <EmptyState compact title={plan.paidOff ? 'Paid off today' : 'No schedule to show'}>{plan.paidOff ? 'The one-off payment clears everything.' : 'These payments do not reduce what you owe.'}</EmptyState>}
          </Card>
        </div>
        <p className="hint debt-foot">Estimates assume fixed rates and payments, and no new spending on these cards. Nothing here changes your accounts.</p>
      </div>
    </div>
  )
}

function Editable({ account, field, debt }: { account: Account; field: 'apr' | 'minPayment'; debt: Debt }) {
  const rate = field === 'apr'
  const missing = rate ? account.apr === undefined : !!debt.estimatedMinimum
  const label = rate ? 'interest rate' : account.kind === 'loan' ? 'monthly payment' : 'minimum payment'
  return (
    <div className="debt-field">
      <PopoverTrigger
        label={`${account.name} ${label}`} className="pop-pad" width={250}
        trigger={
          <button type="button" className={`debt-edit ${missing ? 'is-missing' : ''}`}>
            <span className="sr-only">{missing ? 'Add' : 'Edit'} {label} of {account.name}: </span>
            {rate ? (missing ? 'Add rate' : `${debt.apr}%`) : missing ? 'Add payment' : <Money value={debt.minPayment} />}<Pencil size={13} aria-hidden />
          </button>
        }
      >
        {(close) => <EditField account={account} field={field} label={label} close={close} />}
      </PopoverTrigger>
      <span className="hint">{rate ? 'APR' : missing ? <>using <Money value={debt.minPayment} /></> : 'a month'}</span>
    </div>
  )
}

function EditField({ account, field, label, close }: { account: Account; field: 'apr' | 'minPayment'; label: string; close: () => void }) {
  const [rate, setRate] = useState(account.apr === undefined ? '' : numberText(account.apr))
  const [payment, setPayment] = useState<Cents | null>(account.minPayment ?? null)
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    const n = parseNumber(rate)
    if (field === 'apr' && (n === null || n < 0 || n > 200)) return setError('Enter a rate between 0 and 200.')
    if (field === 'minPayment' && !payment) return setError('Enter an amount above zero.')
    save(`Change ${label}`, [put('accounts', field === 'apr' ? { ...account, apr: n! } : { ...account, minPayment: payment! })])
    close()
    toastUndo(`${account.name} ${label} saved`)
  }
  const title = label[0].toUpperCase() + label.slice(1)
  return (
    <form className="stack-sm" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
      {field === 'apr'
        ? <TextField label={title} value={rate} onChange={setRate} suffix="%" inputMode="decimal" error={error} data-autofocus />
        : <MoneyInput label={title} value={payment} onChange={setPayment} error={error} data-autofocus />}
      <div className="debt-pop-foot"><Button size="sm" variant="ghost" onClick={close}>Cancel</Button><Button size="sm" type="submit" variant="primary">Save</Button></div>
    </form>
  )
}
