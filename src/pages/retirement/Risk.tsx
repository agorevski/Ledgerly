import { useMemo, useState, type ReactNode } from 'react'
import { pct } from '@/core/money'
import type { LedgerData } from '@/core/types'
import type { Plan, YearFlow } from '@/engine/retirement/plan'
import { compareSales, diversify, rebalance, reserveLadder, riskSnapshot, stressPortfolio } from '@/engine/retirement/risk'
import { Money, Select } from '@/ui'
import { planFields } from './Fields'

interface Props {
  plan: Plan
  flows: YearFlow[]
  data: LedgerData
  today: string
  change: (patch: Partial<Plan>) => void
  stressed: (loss: number) => number
}

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return <div className="fire-scroll"><table className="fire-table">
    <thead><tr>{headers.map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>
}

const treatment = { taxable: 'Taxable', 'tax-deferred': 'Tax-deferred', 'tax-free': 'Tax-free' }
const amount = (value: number | null) => value === null ? 'Unknown' : <Money value={value} />

export function Allocation({ plan, change }: Pick<Props, 'plan' | 'change'>) {
  const field = planFields(plan, change)
  return <div className="fire-grid">{field('riskStocks', 'Stocks %')}{field('riskBonds', 'Bonds %')}</div>
}

export default function Risk({ plan, flows, data, today, change, stressed }: Props) {
  const snap = useMemo(() => riskSnapshot(data, today), [data, today])
  const [selected, setSelected] = useState('')
  const { total, held, accounts, amounts, debts, unpriced } = snap
  const mix = rebalance(snap, plan)
  const stress = useMemo(() => {
    const { complete, strategies } = stressPortfolio(snap, plan)
    return { complete, strategies: strategies.map((s) => ({ ...s, success: complete ? stressed(s.loss) : null })) }
  }, [snap, plan, stressed])
  const candidates = held.filter(p => p.value > 0 && p.holding.assetClass !== 'cash')
  const position = candidates.find(p => p.holding.id === selected) ?? candidates[0]
  const account = position && accounts.get(position.holding.accountId)
  const sales = position ? diversify(position, account?.taxTreatment, total, plan) : []
  const ladder = reserveLadder(plan, flows)
  const field = planFields(plan, change)
  const reserve = <section className="fire-card">
    <h2>Treasury vs. TIPS ladder</h2>
    <p>Size one maturity per retirement year for essentials plus modeled costs less income. Flexible spending is excluded. Reserve years also sets the cash buffer above.</p>
    <div className="fire-grid">
      {field('riskReserveYears', 'Reserve years')}
      {field('riskNominalYield', 'Treasury nominal yield %')}
      {field('riskRealYield', 'TIPS real yield %')}
    </div>
    {!ladder ? <p>Set reserve years above zero and complete the projection to size the ladder.</p> : <>
      <p>Needed today: {amount(ladder.treasury)} in nominal Treasuries or {amount(ladder.tips)} in inflation-protected Treasuries (TIPS).</p>
      <Table headers={['Due', 'Gap today’s money', 'Nominal maturity', 'Treasury cost today', 'TIPS cost today']}>
        {ladder.rows.map(row => <tr key={row.year}>
          <th>{row.year}</th><td>{amount(row.gap)}</td><td>{amount(row.nominal)}</td>
          <td>{amount(row.treasury)}</td><td>{amount(row.tips)}</td>
        </tr>)}
      </Table>
      <p>Illustration only, not live quotes. Nominal maturities assume {pct(plan.inflation / 100, 1)} inflation; TIPS adjust with inflation. Flat yields and single payouts at year start, with any amount due now held in cash. Excludes bond taxes, fees, currency changes and maturity availability.</p>
    </>}
  </section>
  if (!total) return <><section className="fire-card">
    <h2>Portfolio risk</h2>
    <p>{unpriced.length ? 'Add prices for your holdings to model risk.' : 'Add investments or cash in an investment account to model your portfolio.'} A manual plan balance alone has no known allocation.</p>
  </section>{reserve}</>
  return <>
    <section className="fire-card">
      <h2>Allocation &amp; asset location</h2>
      <p>{amount(total)} gross in active investment accounts, not the plan balance of {amount(plan.assets)}. Bank cash is outside this analysis.</p>
      {debts > 0 && <p>Negative investment cash of {amount(debts)} is excluded. Resolve it before rebalancing.</p>}
      {unpriced.length > 0 && <p>Missing or estimated prices: {unpriced.map(p => p.holding.symbol || p.holding.name).join(', ')}. Totals are incomplete.</p>}
      {held.some(p => p.price && !p.priceDate && !p.estimated) && <p>Some values use activity prices. Update quotes before trading.</p>}
      <Table headers={['Account', 'Tax treatment', 'Stocks', 'Bonds', 'Cash', 'Property', 'Crypto', 'Other']}>
        {snap.locations.map(({ account: a, amounts: row }) => <tr key={a.id}>
          <th>{a.name}</th><td>{a.taxTreatment ? treatment[a.taxTreatment] : 'Unknown'}</td>
          <td>{amount(row.Stocks)}</td><td>{amount(row.Bonds)}</td><td>{amount(row.Cash)}</td>
          <td>{amount(row.Property)}</td><td>{amount(row.Crypto)}</td><td>{amount(row.Other)}</td>
        </tr>)}
      </Table>
      <h3>Rebalance stocks, bonds and cash</h3>
      <p>Cash takes the remainder. Property, crypto and other holdings stay untouched.</p>
      <Allocation {...{ plan, change }} />
      {mix && <>
        <Table headers={['Asset', 'Current mix', 'Current value', 'Target', 'Change']}>
          {mix.rows.map(row => <tr key={row.key}>
            <th>{row.key}</th><td>{pct(row.actual / mix.base, 1)}</td><td>{amount(row.actual)}</td>
            <td>{amount(row.target)}</td><td>{amount(row.target - row.actual)}</td>
          </tr>)}
        </Table>
        <h3>Possible trades</h3>
        {!mix.trades.length ? <p>Already at target.</p> : <>
          <p>Use cash before sales. Prefer tax-deferred accounts for bonds and tax-free accounts for stocks where possible. Check costs, gains and account rules before acting.</p>
          <ul>{mix.trades.map(t => {
            const a = accounts.get(t.account)!
            return <li key={`${a.id}-${t.from}-${t.to}`}>{a.name}: move {amount(t.value)} from {t.from.toLowerCase()} to {t.to.toLowerCase()}.
              {!a.taxTreatment && ' Confirm tax treatment first.'}{a.taxTreatment === 'taxable' && t.from !== 'Cash' && ' Taxable sale; gain depends on lots.'}</li>
          })}</ul>
        </>}
      </>}
    </section>
    <section className="fire-card">
      <h2>Market shock &amp; capital preservation</h2>
      <p>Apply one immediate drop to today’s holdings, before any proposed trades. Cash stays flat. Retirement success without a shock: {pct(stressed(0) / 100, 1)}.</p>
      <div className="fire-grid">
        {field('riskStockDrop', 'Stock drop %')}{field('riskBondDrop', 'Bond drop %')}
        {field('riskPropertyDrop', 'Property drop %')}{field('riskCryptoDrop', 'Crypto drop %')}
      </div>
      {!stress.complete && <p>Partial loss only. Missing prices or other holdings ({amount(amounts.Other)}) leave the full impact unknown.</p>}
      <Table headers={['Strategy', 'Cash after shift', 'Reserve shortfall', 'Shock loss', 'Retirement success']}>
        {stress.strategies.map(s => <tr key={s.label}>
          <th>{s.label}</th><td>{amount(s.reserve)}</td><td>{amount(s.shortfall)}</td><td>{amount(s.loss)}</td>
          <td>{s.success !== null ? pct(s.success / 100, 1) : 'Unknown'}</td>
        </tr>)}
      </Table>
      <p>The buffer covers essential and flexible spending. The legacy option covers essentials plus the legacy goal. Both raise cash pro rata from modeled investments. Success subtracts only the initial loss from plan assets, then uses unchanged plan returns. No taxes, cash drag or access limits modeled.</p>
    </section>
    {reserve}
    <section className="fire-card">
      <h2>Concentration &amp; diversification</h2>
      {snap.companies.length > 0 && <p>Largest reported companies including fund holdings: {snap.companies.slice(0, 5).map(c => `${c.label} ${pct(c.share, 1)}`).join(' · ')}.</p>}
      {snap.unlisted > 0 && <p>Company breakdown unknown for {amount(snap.unlisted)}. Reported weights may understate concentration.</p>}
      {!position ? <p>No priced non-cash holdings.</p> : <>
        <div className="fire-grid">
          <Select label="Position" value={position.holding.id} onChange={setSelected} options={candidates.map(({ holding: h, value }) => ({
            value: h.id, label: `${h.symbol || h.name} · ${accounts.get(h.accountId)?.name} · ${pct(value / total, 1)}`,
          }))} />
          {field('riskLimit', 'Position cap %')}{field('riskYears', 'Years to diversify')}{field('riskGainTax', 'Tax on gains %')}
        </div>
        <p>Position value {amount(position.value)} · Basis {amount(position.basis === 'known' ? position.costBasis : null)} · {account?.taxTreatment ? treatment[account.taxTreatment] : 'Tax treatment unknown'}</p>
        {unpriced.length ? <p>Update prices before sizing sales.</p> : !sales.length ? <p>Within the position cap.</p> : <>
          <h3>Compare time to cap</h3>
          <p>Downside is the loss on this position alone if its market shock hits just after the first sale. Reinvested proceeds are excluded.</p>
          <Table headers={['Time to cap', 'Sell now', 'Remaining now', 'Downside', 'First-year tax', 'Total tax']}>
            {compareSales(position, account?.taxTreatment, total, plan).map(s => <tr key={s.years}>
              <th>{s.years === 1 ? 'Immediate' : `${s.years} years`}</th><td>{amount(s.first.sell)}</td>
              <td>{amount(s.first.remaining)}</td><td>{amount(s.downside)}</td><td>{amount(s.first.tax)}</td><td>{amount(s.tax)}</td>
            </tr>)}
          </Table>
          <h3>Selected sale schedule</h3>
          <Table headers={['Year', 'Sell', 'Realized gain', 'Estimated tax', 'Remaining weight']}>
            {sales.map(s => <tr key={s.year}>
              <th>{plan.year + s.year - 1}</th><td>{amount(s.sell)}</td><td>{amount(s.gain)}</td><td>{amount(s.tax)}</td>
              <td>{pct(s.remaining / total, 1)}</td>
            </tr>)}
          </Table>
          <p>Total to diversify: {amount(sales.reduce((sum, s) => sum + s.sell, 0))}. Estimated tax: {amount(sales.some(s => s.tax === null) ? null : sales.reduce((sum, s) => sum + (s.tax ?? 0), 0))}.</p>
          <p>Reinvest in diversified holdings inside the same account. Assumes flat prices, proportional basis and taxes paid separately. Only positive taxable gains incur immediate tax here. No lot selection, loss credits or withdrawal tax. The cap applies to one position, not companies held indirectly.</p>
        </>}
      </>}
    </section>
  </>
}
