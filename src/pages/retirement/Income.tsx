import type { Plan } from '@/engine/fire'
import { claimingOptions, incomeCoverage, type incomeDefaults, pensionComparison } from '@/engine/fire-income'
import { Button, Checkbox, Money, usePrivacy } from '@/ui'
import { Field } from './Fields'

type Key = keyof typeof incomeDefaults

export default function Income({ plan: p, change }: { plan: Plan; change: (patch: Partial<Plan>) => void }) {
  const hidden = usePrivacy()
  const couple = !!p.incCouple
  const field = (key: Key, label: string, min = 0, max = 120, step = 1) =>
    <Field label={label} value={p[key]} min={min} max={max} step={step} onChange={n => change({ [key]: n })} />
  const money = (key: Key, label: string) =>
    <Field label={label} value={p[key]} money onChange={n => change({ [key]: n })} />
  const toggle = (key: Key, label: string) =>
    <Checkbox label={label} checked={!!p[key]} onChange={v => change({ [key]: Number(v) })} />
  const { rows, survivorNeed, uninsured } = incomeCoverage(p)
  const firstShort = rows.find(y => y.short)
  const options = claimingOptions(p)
  const pension = pensionComparison(p)
  return <>
    <section className="fire-card">
      <h3>Household &amp; Social Security</h3>
      <p>Annual amounts in today’s money. Enter gross benefits and net wages. Zero excludes a source.</p>
      {toggle('incCouple', 'Include a partner')}
      <div className="fire-grid">
        {money('incSocial', 'Your benefit at 67')}
        {field('incClaim', 'Your claim age', 62, 70)}
        {couple && <>
          {field('incPartnerAge', 'Partner age now', 18)}
          {field('incPartnerRetire', 'Partner retirement age', 18)}
          {money('incPartnerWages', 'Partner net wages')}
          {money('incPartnerSocial', 'Partner benefit at 67')}
          {field('incPartnerClaim', 'Partner claim age', 62, 70)}
        </>}
      </div>
      <p>US estimate with full retirement at 67. Compares total real payments through your age {p.end}, before taxes and investment returns.
        Earlier claims are treated as already filed. No spousal top-ups or earnings test.</p>
      {options.length > 1 && <details>
        <summary>Compare {options.length} claiming strategies · highest total first</summary>
        <div className="fire-scroll" style={{ maxHeight: 320 }}>
          <table className="fire-table">
            <thead><tr><th>You</th>{couple && <th>Partner</th>}<th>Remaining benefits</th><th>Strategy</th></tr></thead>
            <tbody>{options.map(({ incClaim, incPartnerClaim, total }) =>
              <tr key={`${incClaim}-${incPartnerClaim}`}>
                <td>{incClaim}</td>{couple && <td>{incPartnerClaim}</td>}<td><Money value={total} precision="whole" /></td>
                <td>{incClaim === p.incClaim && incPartnerClaim === p.incPartnerClaim ? 'Current' :
                  <Button size="sm" onClick={() => change({ incClaim, incPartnerClaim })}>Apply</Button>}</td>
              </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </section>
    <section className="fire-card">
      <h3>Your pension</h3>
      <div className="fire-grid">
        {money('incPension', 'Annual pension')}
        {field('incStart', 'Pension start age', 18)}
        {field('incCola', 'Annual increase (%)', 0, 20, .1)}
        {couple && field('incSurvivor', 'Survivor share (%)', 0, 100)}
        {money('incLump', 'Lump sum at start')}
      </div>
      {toggle('incTakeLump', 'Take taxable lump sum instead of annuity')}
      {p.incStart >= p.age ? <>
        <p>Remaining annuity: <Money value={pension.total} precision="whole" />.
          {!!p.incLump && (pension.breakEven ? ` Catches the lump sum at age ${pension.breakEven}.` : ' Does not catch the lump sum within the plan.')}
          {' '}Before taxes or reinvestment. Survivor payments assume a vested pension.</p>
      </> : <p>Already started. Enter the current annual amount. {p.incTakeLump ? 'Prior lump sum assumed included in assets.' : ''}</p>}
    </section>
    <section className="fire-card">
      <h3>Healthcare &amp; long-term care</h3>
      <p>Add only costs outside your regular budget. Medical costs apply per person from today, including working years.
        Enter your own ACA subsidy estimate; coverage switches at each person’s age 65.</p>
      <div className="fire-grid">
        {money('incBridge', 'Before 65, including premiums')}
        {money('incSubsidy', 'Pre-65 subsidy')}
        {money('incMedicare', 'Medicare & other costs at 65+')}
        {field('incMedicalRate', 'Medical inflation (%)', 0, 20, .1)}
        {money('incCare', 'Your extra annual care cost')}
        {field('incCareStart', 'Care starts at age', 18)}
        {field('incCareYears', 'Years of care', 0, 100)}
      </div>
      <p>Medical inflation applies to net costs and care, relative to general inflation.</p>
    </section>
    {couple && <section className="fire-card">
      <h3>Survivor &amp; life insurance</h3>
      <p>Use your age for both dates. A first death stops that person’s earnings and medical costs.
        From age 60 the survivor receives the larger benefit, a simplified estimate without early survivor reductions.</p>
      {toggle('incPartnerDies', 'Partner dies first')}
      <div className="fire-grid">
        {field('incDeath', 'First death at your age (0 = off)')}
        {money('incInsurance', 'First-death payout')}
        {money('incPremium', 'Annual premium')}
        {field('incTerm', 'Last insured age')}
      </div>
      {p.incDeath >= p.age && p.incDeath <= p.end
        ? <p>Survivor essential shortfalls before assets: <Money value={survivorNeed} precision="whole" />.
          {' '}After insurance: <Money value={uninsured} precision="whole" />. Assumes unchanged base spending, no returns or taxes.</p>
        : <p>Set a first death within the plan to estimate insurance needs.</p>}
    </section>}
    <section className="fire-card">
      <h3>Essential income coverage</h3>
      <p>Guaranteed income is Social Security plus pension. Other income includes wages and one-time payouts.
        Surpluses go to accessible assets. Tax-deferred and tax-free accounts become available at 60, the first whole year after 59½.
        This separate bridge check excludes unknown accounts, flexible spending, events, taxes and returns.</p>
      {firstShort && <p>First uncovered need at age {firstShort.age}: <Money value={firstShort.short} precision="whole" />.</p>}
      <div className="fire-scroll" style={{ maxHeight: 440 }}>
        <table className="fire-table">
          <thead><tr><th>Year · age</th><th>Medical</th><th>Total needs</th><th>Guaranteed</th><th>Other income</th>
            <th>Accessible draw</th><th>Retirement draw</th><th>Uncovered</th></tr></thead>
          <tbody>{rows.map((y, i) => <tr key={y.age}>
            <th scope="row">{p.year + i} · {y.age}{y.survivor && ' · Survivor'}</th>
            <td><Money value={y.medical} precision="whole" /></td>
            <td><Money value={y.need} precision="whole" /></td>
            <td><Money value={y.guaranteed} precision="whole" />
              {!hidden && y.need > 0 && <div>
                <meter min={0} max={y.need} value={Math.min(y.need, y.guaranteed)} aria-label="Guaranteed coverage" />
                {' '}{Math.round(y.guaranteed / y.need * 100)}%
              </div>}</td>
            <td><Money value={y.income - y.guaranteed} precision="whole" /></td>
            <td><Money value={y.liquid} precision="whole" /></td>
            <td><Money value={y.draw} precision="whole" /></td>
            <td><Money value={y.short} precision="whole" tone={y.short ? 'negative' : 'muted'} /></td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  </>
}
