import { ArrowLeft, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, usePageTitle, useRange, useToday } from '@/app'
import { LineChart } from '@/charts'
import { fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import type { Holding, LedgerData, Trade } from '@/core/types'
import { effectiveTrades, positions } from '@/engine'
import { Badge, Button, Card, EmptyState, IconButton, Menu, MerchantAvatar, Money, Stat, usePrivacy } from '@/ui'
import { Change, plural } from '../accounts/shared'
import { deleteHolding, HoldingDialog, PriceDialog, TradeDialog } from './dialogs'
import { staleFor } from './logic'
import { CLASSES, roundCost, shareText, usePriceText } from './parts'

type Open = { kind: 'edit' } | { kind: 'buy' | 'sell' } | { kind: 'trade'; trade: Trade } | { kind: 'price'; price?: { date: string; price: number } } | null

export function HoldingDetail({ holding: h, data }: { holding: Holding; data: LedgerData }) {
  const today = useToday()
  const privacy = usePrivacy()
  const priceText = usePriceText()
  const [range, setRange] = useRange('investments', 'last-12-months')
  const [open, setOpen] = useState<Open>(null)
  const [morePrices, setMorePrices] = useState(false)
  const name = h.symbol || h.name
  usePageTitle(name)
  const p = useMemo(() => positions(data, today).find((x) => x.holding.id === h.id)!, [data, today, h.id])
  const trades = useMemo(() => {
    let held = 0
    return (effectiveTrades(data).get(h.id) ?? []).map((t) => ({ ...t, held: (held += t.shares) })).reverse()
  }, [data, h.id])
  const prices = useMemo(() => [...h.prices].sort((a, b) => (a.date < b.date ? 1 : -1)), [h.prices])
  const points = useMemo(() => {
    // Carry in the last price before the range, so that the line starts at its left edge.
    const before = prices.find((x) => x.date < range.start)
    const list = [...prices].reverse().filter((x) => x.date >= range.start && x.date <= range.end).map((x) => ({ date: x.date, value: x.price }))
    return before && list.length && list[0].date > range.start ? [{ date: range.start, value: before.price }, ...list] : list
  }, [prices, range.start, range.end])
  const account = data.accounts.find((a) => a.id === h.accountId)
  const days = staleFor(p, today)

  return (
    <div className="page wl-page">
      <HeaderControls><RangePicker value={range} onChange={setRange} /></HeaderControls>
      <a href={href('investments')} className="wl-back"><ArrowLeft size={16} aria-hidden />Investments</a>
      <div className="inv-head">
        <MerchantAvatar name={name} color={h.color} size="lg" />
        <div className="grow">
          <h2 className="page-title truncate">{h.name}</h2>
          <p className="text-3">{[h.symbol !== h.name && h.symbol, CLASSES[h.assetClass].label].filter(Boolean).join(' · ')}{account && <> · <a className="link" href={href('accounts', account.id)}>{account.name}</a></>}</p>
        </div>
        <div className="inv-actions">
          <Button onClick={() => setOpen({ kind: 'buy' })}>Buy</Button>
          <Button disabled={!data.trades.some((t) => t.holdingId === h.id)} onClick={() => setOpen({ kind: 'sell' })}>Sell</Button>
          <Button onClick={() => setOpen({ kind: 'price' })}>Update price</Button>
          <Menu
            label="Holding actions" trigger={<IconButton variant="outline" label="More actions" icon={<Ellipsis size={18} />} />}
            items={[
              { label: 'Edit holding', icon: <Pencil size={16} />, onSelect: () => setOpen({ kind: 'edit' }) },
              { label: 'Delete holding', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => void deleteHolding(h).then((ok) => { if (ok) navigate(href('investments'), { replace: true }) }) },
            ]}
          />
        </div>
      </div>
      <div className="stack">
        <Card>
          <div className="wl-hero">
            <div>
              <div className="stat-label">{p.shares ? 'Value' : 'Sold'}</div>
              <div className="figure figure-xl"><Money value={p.value} /></div>
              {p.shares > 0 && <Change value={p.unrealised} ratio={p.unrealisedRatio} precision="cents">unrealized gain on cost</Change>}
            </div>
            {days !== null && <Badge tone="warning">{days === Infinity ? 'No price entered' : `Price is ${days} days old`}</Badge>}
          </div>
          <LineChart
            label={`${name} price`} height={230} hideValues={privacy} formatValue={priceText} emptyText={h.prices.length ? 'No prices in this period.' : 'Add a price to start the chart.'}
            series={[{ key: 'price', name: 'Price', points, color: 'var(--info)', area: true, endDot: true }]} reference={p.shares && points.length ? { value: p.averageCost, label: 'Average cost', color: 'var(--text-3)' } : undefined}
          />
          <div className="wl-strip">
            <Stat label="Shares" value={shareText(p.shares)} />
            <Stat label="Average cost" value={p.shares ? priceText(roundCost(p.averageCost)) : 'None'} sub={p.shares ? <><Money value={p.costBasis} /> in total</> : undefined} />
            <Stat label="Price" value={p.price ? priceText(p.price) : 'None'} sub={p.priceDate ? fmtDate(p.priceDate) : p.price ? 'From your last trade' : undefined} />
            <Stat label="Realized gain" value={<Money value={p.realised} tone="auto" />} sub="From sales so far" />
          </div>
        </Card>
        <div className="grid grid-main">
          <Card padded={false} className="inv-prices" title="Trades" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen({ kind: 'buy' })}>Record trade</Button>}>
            {trades.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Date</th><th>Type</th><th className="t-right">Shares</th><th className="t-right">Price</th><th className="t-right">Fee</th><th className="t-right">Cash</th><th className="t-right">Held after</th><th aria-label="Edit" /></tr></thead>
                  <tbody>
                    {trades.map(({ trade: t, cash, held }) => (
                      <tr key={t.id}>
                        <td className="inv-nowrap num">{fmtDate(t.date)}</td><td><Badge tone={t.kind === 'buy' ? 'info' : 'neutral'}>{t.kind === 'buy' ? 'Buy' : 'Sell'}</Badge></td>
                        <td className="t-right">{shareText(t.shares)}</td><td className="t-right">{priceText(t.price)}</td><td className="t-right text-3">{t.fee ? <Money value={t.fee} /> : ''}</td>
                        <td className="t-right">{t.kind === 'buy' && t.alreadyOwned ? <span className="text-3 inv-nowrap">Already owned</span> : <Money value={cash} tone="income" sign="always" />}</td><td className="t-right text-2">{shareText(Number(held.toFixed(8)))}</td>
                        <td className="t-right"><IconButton size="sm" label={`Edit trade on ${fmtDate(t.date)}`} icon={<Pencil size={15} />} onClick={() => setOpen({ kind: 'trade', trade: t })} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState compact title="No trades yet" action={<Button onClick={() => setOpen({ kind: 'buy' })}>Record a purchase</Button>}>Record what you bought to see its value and gain.</EmptyState>}
          </Card>
          <Card padded={false} title="Price history" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen({ kind: 'price' })}>Add</Button>} className="inv-prices">
            {prices.length ? (
              <>
                <table className="table">
                  <thead><tr><th>Date</th><th className="t-right">Price</th><th className="t-right">Change</th><th aria-label="Edit" /></tr></thead>
                  <tbody>
                    {prices.slice(0, morePrices ? undefined : 8).map((x, i) => {
                      const before = prices[i + 1]?.price
                      return (
                        <tr key={x.date}>
                          <td className="inv-nowrap num">{fmtDate(x.date)}</td><td className="t-right">{priceText(x.price)}</td>
                          <td className={`t-right ${!before || x.price === before ? 'text-3' : x.price > before ? 'text-positive' : 'text-negative'}`}>{before ? pct(x.price / before - 1, 1) : ''}</td>
                          <td className="t-right"><IconButton size="sm" label={`Edit price on ${fmtDate(x.date)}`} icon={<Pencil size={15} />} onClick={() => setOpen({ kind: 'price', price: x })} /></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {prices.length > 8 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setMorePrices(!morePrices)}>{morePrices ? 'Show fewer' : `Show all ${plural(prices.length, 'price')}`}</Button></div>}
              </>
            ) : <EmptyState compact title="No prices yet">Until you add one, the price of your last trade is used.</EmptyState>}
          </Card>
        </div>
      </div>
      {open?.kind === 'edit' && <HoldingDialog holding={h} onClose={() => setOpen(null)} />}
      {(open?.kind === 'buy' || open?.kind === 'sell') && <TradeDialog holdingId={h.id} kind={open.kind} onClose={() => setOpen(null)} />}
      {open?.kind === 'trade' && <TradeDialog trade={open.trade} onClose={() => setOpen(null)} />}
      {open?.kind === 'price' && <PriceDialog holding={h} original={open.price} onClose={() => setOpen(null)} />}
    </div>
  )
}
