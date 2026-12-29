import { useMemo } from 'react'
import { href } from '@/app'
import { Sparkline } from '@/charts'
import { addMonths, fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import { investmentSeries, portfolio } from '@/engine'
import { Button, Card, EmptyState, EstimateNote, Icon, MerchantAvatar, Money } from '@/ui'
import { asOfNote, go, type Props } from './shared'


export function InvestmentsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const folio = useMemo(() => portfolio(data, asOf), [data, asOf])
  const trend = useMemo(() => investmentSeries(data, addMonths(asOf, -6), asOf, 'week'), [data, asOf])
  const guessed = trend.map((p) => !!p.estimated)
  const top = useMemo(() => folio.positions.filter((p) => p.value > 0).sort((a, b) => b.value - a.value).slice(0, 4), [folio])
  if (!folio.total && !top.length)
    return (
      <Card className="dash-card" title="Investments" href={href('investments')}>
        <EmptyState compact icon={<Icon name="trending-up" size={20} />} title={current ? 'No investments yet' : `No investments by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('investments'))}>Add investments</Button>} />
      </Card>
    )
  return (
    <Card className="dash-card" title="Investments" href={href('investments')} aside={asOfNote(view)}>
      <div className="dash-invest">
        <div>
          <span className="figure figure-lg"><Money value={folio.total} /></span>
          <span className="hint">
            {folio.basis === 'unknown' ? 'Gain unknown, no costs entered' : <><Money value={folio.unrealised} tone="auto" sign="always" precision="whole" />{folio.costBasis > 0 && ` (${pct(folio.unrealised / folio.costBasis, 1)})`} unrealised{folio.basis === 'partial' && ', where the cost is known'}</>}
          </span>
        </div>
        <Sparkline values={trend.map((p) => p.value)} estimated={guessed} label="Portfolio value over 6 months" height={48} />
      </div>
      {guessed.includes(true) && <EstimateNote />}
      <ul className="dash-list">
        {top.map((p) => (
          <li key={p.holding.id}>
            <a className="dash-row" href={href('investments')}>
              <MerchantAvatar name={p.holding.symbol || p.holding.name} color={p.holding.color} />
              <span className="grow"><span className="dash-name truncate">{p.holding.name || p.holding.symbol}</span><span className="hint truncate">{pct(folio.total ? p.value / folio.total : 0)} of portfolio</span></span>
              <span className="strong"><Money value={p.value} precision="whole" /></span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}
