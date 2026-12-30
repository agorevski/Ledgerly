import { useMemo, type ReactNode } from 'react'
import type { LedgerData } from '@/core/types'
import { retirementAccounts, type Plan, type YearFlow } from '@/engine/fire'
import { compareTax, drawOrders, type taxDefaults } from '@/engine/fire-tax'
import { openLots, positions } from '@/engine/investments'
import { Button, Checkbox, Money, Select } from '@/ui'
import { Field } from './Fields'

interface Props {
  plan: Plan
  flows: YearFlow[]
  data: LedgerData
  today: string
  change: (patch: Partial<Plan>) => void
}

const amount = (n?: number | null) => n == null ? 'Unknown' : <Money value={n} precision="whole" />

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return <div className="fire-scroll" style={{ maxHeight: 420 }}><table className="fire-table">
    <thead><tr>{headers.map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>
}

function taxableLots(data: LedgerData, today: string) {
  const accounts = new Map(data.accounts.filter(a => a.kind === 'investment' && a.taxTreatment === 'taxable').map(a => [a.id, a.name]))
  return positions(data, today).flatMap(({ holding, estimated, priceDate }) => {
    if (!accounts.has(holding.accountId)) return []
    return openLots(data, holding.id, today).map(lot => {
      const gain = estimated || !priceDate || !lot.value ? null : lot.gain
      const rank = gain === null ? 4 : gain < 0 ? 0 : lot.term === 'long' ? 1 : lot.term === 'short' ? 2 : 3
      return { ...lot, symbol: holding.symbol, account: accounts.get(holding.accountId), gain, rank, priceDate }
    })
  }).sort((a, b) => a.rank - b.rank || (a.gain ?? 0) / a.value - (b.gain ?? 0) / b.value)
}

export default function Tax({ plan: p, flows, data, today, change }: Props) {
  const lots = useMemo(() => taxableLots(retirementAccounts(data), today), [data, today])
  if (data.settings.currency !== 'USD') return <section className="fire-card">
    <h3>US withdrawal estimates</h3><p>US tax thresholds require a USD plan. No currency conversion or taxes applied.</p>
  </section>
  const scenarios = compareTax(p, flows)
  const selected = scenarios.find(s => s.current) ?? scenarios[0]
  const best = scenarios[0]
  const { rows, rmdAge } = selected
  const first = rows.find(r => r.age === p.retire)
  const gap = rows.find(r => r.gap)
  const rmd = rows.find(r => r.rmd)
  const premium = rows.find(r => r.aca || r.irmaa)
  const known = lots.length && lots.every(l => l.gain !== null)
  const gain = lots.reduce((n, lot) => n + (lot.gain ?? 0), 0)
  const field = (key: keyof typeof taxDefaults, label: string, max?: number, min = 0) =>
    <Field label={label} value={p[key]} money={max === undefined} min={min} max={max}
      step={key === 'taxThrough' ? 1 : .1} onChange={n => change({ [key]: n })} />
  return <>
    <section className="fire-card">
      <h3>Where to draw first</h3>
      <p>US illustration in today’s dollars. {p.includeTax ? 'The selected costs feed the lifetime projection.' :
        'Preview only. Turn on estimated taxes in the lifetime settings to include these costs.'}</p>
      {p.unknown > 0 && <p><strong>Incomplete:</strong> {amount(p.unknown)} excluded here. Classify those balances first.</p>}
      <div className="fire-grid">{field('taxCompareMax', 'Annual conversion test ceiling')}</div>
      <p>Test no conversions, half the ceiling, the ceiling and your current target through age {p.taxThrough}.
        Fully funded options appear first by end wealth, not lowest tax. This tests a few choices, not every possible strategy.
        Funding covers spending and scheduled payments, not the legacy goal.</p>
      {best.funded ? <p><strong>Highest end wealth tested:</strong> {drawOrders[best.patch.taxOrder]} with
        {' '}{amount(best.patch.taxConvert)} targeted per year.
        {selected.funded && !best.current && <> Difference from selected: {amount((best.net ?? 0) - (selected.net ?? 0))} after tax
          and {amount(best.total - selected.total)} in lifetime costs.</>}</p>
        : <p>No tested option fully funds the plan. Review the first missed age before choosing a strategy.</p>}
      <Table headers={['Order after required payouts', 'Annual target', 'End after tax', 'Lifetime converted', 'Tax + premiums added', 'Of which ACA + IRMAA', 'First miss', 'Draft']}>
        {scenarios.map(s => <tr key={`${s.patch.taxOrder}-${s.patch.taxConvert}`}>
          <th>{drawOrders[s.patch.taxOrder]}</th><td>{amount(s.patch.taxConvert)}</td>
          <td>{s.funded ? amount(s.net) : 'Unfunded'}</td><td>{amount(s.converted)}</td>
          <td>{amount(s.total)}</td><td>{amount(s.premiums)}</td><td>{s.miss?.age ?? (s.funded ? 'None' : 'End')}</td>
          <td>{s.current ? 'Selected' : <Button size="sm" onClick={() => change(s.patch)}>Apply</Button>}</td>
        </tr>)}
      </Table>
      <p>End after tax assumes a final-year sale and full deferred payout at once, before the last year’s growth.
        This can inflate taxes compared with gradual withdrawals. No early penalties, estate taxes or basis step-up.</p>
      {first && <p><strong>At {first.age}:</strong> draw {amount(first.sale)} from taxable savings, {amount(first.distribution)} from deferred
        and {amount(first.roth)} from Roth. Convert {amount(first.conversion)} separately. Set aside {amount(first.tax)} for added costs.</p>}
      {gap && <p><strong>Bridge needed at {gap.age}:</strong> {amount(gap.gap)} locked. Test more cash, later retirement or earlier conversions.</p>}
      {rmd && <p>First projected required distribution: {amount(rmd.rmd)} at {rmd.age}. Compare conversions before then.</p>}
      {premium && <p>Extra health costs start at {premium.age}. Check conversions and gains {premium.irmaa ? 'two years earlier' : 'that year'}.</p>}
    </section>
    <section className="fire-card">
      <h3>Tax and benefit assumptions</h3>
      <div className="fire-grid">
        <Select label="Federal filing" value={String(p.taxJoint)} options={[{ value: '0', label: 'Single' }, { value: '1', label: 'Joint' }]}
          onChange={v => change({ taxJoint: Number(v) })} />
        {field('taxState', 'Flat state rate (%)', 20)}
        {field('taxWageRate', 'Deductions from gross wages (%)', 75)}
        {field('taxGain', 'Opening gain / taxable savings (%)', 100, -500)}
        {field('taxHarvest', 'Annual gain or loss harvest cap')}
        {field('taxAcaLimit', 'Household ACA income cutoff')}
      </div>
      <p>Zero opening gain assumes full cost basis, not a ledger fact. Include cash in the denominator; enter losses as negative.
        Sales use pooled basis. From retirement, harvest remaining gains or losses up to the cap and reinvest.
        Losses offset gains, then up to {amount(300000)} of ordinary income, carrying excess forward.</p>
      <p>Wages are already net. Enter deductions to estimate gross pay for brackets only; zero uses net as a lower bound.
        State tax uses incremental federal adjusted income. Joint becomes single after the first death year.</p>
      <Checkbox label="Add Medicare Part B + D income surcharges (IRMAA)" checked={!!p.taxIrmaa}
        onChange={on => change({ taxIrmaa: Number(on) })} />
      <p>Set a cutoff to remove the Income tab’s pre-65 subsidy above that household income, including all Social Security.
        Zero disables this cliff; no partial phaseout or eligibility test. IRMAA uses adjusted income two years earlier;
        missing history is excluded. Don’t include these adjustments twice in premiums.</p>
    </section>
    <section className="fire-card">
      <h3>Early access and Roth ladder</h3>
      <div className="fire-grid">
        {field('taxBasis', 'Roth principal accessible now')}
        {field('taxConvert', 'Annual Roth conversion target')}
        {field('taxThrough', 'Last conversion age', 120, 18)}
        {field('taxRule55', 'Eligible employer balance today')}
        {field('taxSepp', 'First annual 72(t) payment')}
      </div>
      <p>Conversions start at retirement after cash needs, taxed now and available five tax years later. Only confirmed Roth
        contribution basis and seasoned conversions count before 60. At 60 all Roth funds are assumed qualified.</p>
      <p>Rule of 55: {p.retire >= 55 && p.retire < 60 ? 'age fits; verify separation and distribution terms with the employer' :
        'not used; requires separation in or after the year you turn 55, with normal access modeled at 60'}.
        Only enter that employer’s qualifying plan, not an IRA.</p>
      <p>72(t): enter a professionally calculated fixed nominal payment from retirement through five years or age 59½,
        whichever is later. Use a separate account; the model pools balances and cannot enforce segregation.
        Changes can trigger retroactive penalties and interest.</p>
      {rows.some(r => r.missedSepp) && <p>Deferred savings cannot meet the scheduled payments. Revisit the series.</p>}
    </section>
    <section className="fire-card">
      <h3>Annual withdrawals</h3>
      <p>Deferred includes required minimum distributions (RMDs) and 72(t). Excess cash is reinvested in taxable savings.
        Locked is a funding gap despite restricted balances; short is spending beyond all modeled assets.</p>
      <Table headers={['Age', 'Taxable', 'Deferred', 'RMD', '72(t)', 'Roth', 'Convert', 'Ladder matured', 'Added cost', 'Locked', 'Short']}>
        {rows.map(r => <tr key={r.age}><th>{r.age}</th>
          {[r.sale, r.distribution, r.rmd, r.sepp, r.roth, r.conversion, r.matured, r.tax, r.gap, r.shortfall].map((n, i) => <td key={i}>{amount(n)}</td>)}
        </tr>)}
      </Table>
      <details><summary>Income, tax and health costs by age</summary>
        <Table headers={['Age', 'Sale gain', 'Harvest', 'Loss carry', 'Adjusted income', 'ACA income', 'Federal', 'State', 'Subsidy lost', 'IRMAA']}>
          {rows.map(r => <tr key={r.age}><th>{r.age}</th>
            {[r.gain, r.harvest, r.carry, r.magi, r.acaMagi, r.us, r.state, r.aca, r.irmaa].map((n, i) => <td key={i}>{amount(n)}</td>)}
          </tr>)}
        </Table>
      </details>
      <p>Fixed essential + flexible spending and mean returns, not dynamic rules or market paths. Uses 2026 IRS standard
        deductions, ordinary and long-term rates, taxable Social Security, investment surtax and CMS premium tiers held
        constant in real terms. RMDs from {rmdAge} on pooled deferred balances using your age (IRS 590-B, Table III).
        No separate owner schedules, credits, senior deductions, dividends, tax-exempt interest or short-term rates.
        Verify estimates with a tax professional before acting.</p>
    </section>
    <section className="fire-card">
      <h3>Today’s taxable lots</h3>
      {!lots.length ? <p>No open lots in accounts marked taxable.</p> : <>
        <p>Ledger only, separate from simulated sales. Review losses first, then long-term lots with the lowest gain per dollar.
          Confirm specific identification, current prices and wash sales across accounts within 30 days before and after selling.</p>
        {known && !p.manual && p.taxable > 0 && gain >= -5 * p.taxable && gain <= p.taxable
          ? <Button onClick={() => change({ taxGain: Math.round(1000 * gain / p.taxable) / 10 })}>Use ledger gain including cash</Button>
          : <p>Check missing prices, basis and manual balances before setting the opening gain.</p>}
        <Table headers={['Account', 'Symbol', 'Acquired', 'Price date', 'Value', 'Gain', 'Review']}>
          {lots.map(l => <tr key={l.key}><th>{l.account}</th><td>{l.symbol}</td><td>{l.acquired ?? 'Unknown'}</td>
            <td>{l.priceDate ?? 'Unknown'}</td><td>{amount(l.priceDate && l.value ? l.value : null)}</td><td>{amount(l.gain)}</td>
            <td>{['Harvest loss', 'Long-term sale', 'Wait for long term', 'Check term', 'Check basis or price'][l.rank]}</td></tr>)}
        </Table>
      </>}
    </section>
  </>
}
