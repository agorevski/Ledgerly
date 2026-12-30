import { readReturns, type Plan } from '@/engine/fire'
import type { RetirementPlan } from '@/core/types'
import { Button, Card, Money, Switch, TextArea, TextField } from '@/ui'
import { Field } from './Fields'
import type { Snapshot } from './projection'

export function Lifetime({ plan, draft, snapshot, change, edit, usd, history, setHistory }: {
  plan: Plan; draft: RetirementPlan; snapshot: Snapshot; change: (patch: Partial<Plan>) => void
  edit: (patch: Partial<RetirementPlan>) => void; usd: boolean
  history: string | null; setHistory: (text: string) => void
}) {
  const parsed = history === null ? draft.returns : readReturns(history)
  const field = (key: string, label: string, max = 120, min = 0, step = 1) =>
    <Field {...{ label, min, max, step }} value={plan[key]} onChange={(n) => change({ [key]: n })} />
  const amount = (key: string, label: string) =>
    <Field money label={label} value={plan[key]} onChange={(n) => change({ [key]: n })} />
  const event = (index: number, patch: Partial<RetirementPlan['events'][number]>) =>
    edit({ events: draft.events.map((item, i) => i === index ? { ...item, ...patch } : item) })
  return <>
    <Card className="stack-sm" title="Lifetime plan">
      <p>Use annual amounts in today’s money. Ages and market assumptions are examples until you change them. Retirement is the first year without your wages.</p>
      <div className="fire-grid">
        {field('age', 'Current age', 119, 18)}
        {field('retire', 'Retire at', 120, 18)}
        {field('end', 'Plan through age', 120, 18)}
        {amount('wages', 'Annual take-home pay')}
        {amount('essential', 'Essential spending')}
        {amount('flex', 'Flexible spending')}
        {amount('legacy', 'Minimum ending wealth')}
        {field('target', 'Target success (%)', 100, 1)}
      </div>
      <p className="hint">Start with recorded expenses, net of refunds. Split them into essentials and extras. Include debt service and remove costs you model separately, such as healthcare. Exclude investment income already in total returns.</p>
      {snapshot.actual !== null && <div className="row-wrap">Recorded over the last 12 months: <Money value={snapshot.actual} />
        <Button size="sm" onClick={() => change({ essential: Math.max(0, snapshot.actual! - plan.flex) })}>Use total less flexible spending</Button></div>}
    </Card>
    <Card className="stack-sm" title="Starting balances">
      <Switch label="Use custom balances instead of live accounts" checked={!!plan.manual}
        onChange={(on) => change({ manual: Number(on), ...(on && snapshot.buckets) })} />
      <div className="fire-grid">{Object.entries({ taxable: 'Taxable and cash', deferred: 'Tax-deferred', free: 'Tax-free', unknown: 'Tax status unknown' }).map(([key, label]) =>
        <div key={key}>{plan.manual ? amount(key, label) : <>{label}<br /><Money value={plan[key]} /></>}</div>)}</div>
      <p className="hint">Live balances include positive cash, savings, checking and investment accounts. Property, debts and {snapshot.excluded} archived or other-currency accounts are excluded. Risk and lot details always use live holdings.</p>
      {snapshot.debt > 0 && <p>Balances owed: <Money value={snapshot.debt} />. Budget for repayments or add a dated expense below.</p>}
    </Card>
    <Card className="stack-sm" title="Market assumptions">
      <div className="fire-grid">
        {field('mean', 'Nominal return after fees (%)', 30, -25, 0.1)}
        {field('volatility', 'Annual volatility (%)', 60, 0, 0.1)}
        {field('inflation', 'Inflation (%)', 25, -5, 0.1)}
      </div>
      {usd && <Switch label="Include estimated US withdrawal taxes in projections" checked={!!plan.includeTax} onChange={(on) => change({ includeTax: Number(on) })} />}
      <p className="hint">Use the Tax tab to review assumptions. The simulation uses one projected tax schedule, not a separate tax calculation for each market path.</p>
    </Card>
    <Card title="Life events" className="stack-sm" aside={<Button size="sm" onClick={() => edit({ events: [...draft.events, { name: '', start: plan.retire, end: plan.retire, amount: 0 }] })}>Add event</Button>}>
      <p className="hint">Add net income or negative expenses. Use the same age twice for a one-off purchase, inheritance or home sale. Both ages are included.</p>
      {draft.events.map((e, i) => <div className="fire-grid" key={i}>
        <TextField label="Event" placeholder="Consulting" value={e.name} onChange={(name) => event(i, { name })} />
        <Field label="From age" max={120} value={e.start} onChange={(start) => event(i, { start })} />
        <Field label="Through age" max={120} value={e.end} onChange={(end) => event(i, { end })} />
        <Field label="Annual change" money min={-1e13} value={e.amount} onChange={(amount) => event(i, { amount })} />
        <Button onClick={() => edit({ events: draft.events.filter((_, j) => i !== j) })}>Remove event</Button>
      </div>)}
    </Card>
    <Card title="Historical replay" className="stack-sm">
      <TextArea label="Annual nominal portfolio returns (%) in chronological order" value={history ?? draft.returns.join(', ')} placeholder="12.5, -8, 3.7" onChange={(text) => {
        setHistory(text)
        const returns = readReturns(text)
        if (returns) edit({ returns })
      }} />
      <p className="hint">Paste {plan.end - plan.age + 1} years or more. Use dots for decimals and commas or new lines between years. Replay uses your inflation assumption. No data leaves this device.</p>
      {parsed === null ? <p role="alert">Enter up to 500 percentages from -100 to 1,000. Invalid input is not saved.</p> : <p>{parsed.length ? `${parsed.length} returns in this draft.` : 'Using US benchmarks.'} See Scenarios for results.</p>}
    </Card>
  </>
}
