import { ArrowLeft, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, usePageTitle, useRange, useToday } from '@/app'
import { LineChart } from '@/charts'
import { fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import type { ActivityKind, Holding, LedgerData } from '@/core/types'
import { plural } from '@/core/text'
import { investmentBook, isPosition, openLots, positions, splitFactor, type EntryRow } from '@/engine'
import { Badge, Button, Card, EmptyState, IconButton, Masked, Menu, MerchantAvatar, Money, Stat, usePrivacy } from '@/ui'
import { Change } from '../accounts/shared'
import { ActivityDialog } from './ActivityDialog'
import { deleteHolding, HoldingDialog, PriceDialog } from './dialogs'
import { ActivityRows, Issues } from './History'
import { staleFor } from './logic'
import { CLASSES, NOT_TAX_ADVICE, roundCost, shareText, TERMS, usePriceText } from './parts'
import { StatedShares } from './StatedShares'

type Open = { kind: 'edit' } | { kind: 'add'; type: ActivityKind } | { kind: 'entry'; entry: EntryRow } | { kind: 'price'; price?: { date: string; price: number } } | null

export function HoldingDetail({ holding: h, data }: { holding: Holding; data: LedgerData }) {
  const today = useToday()
  const privacy = usePrivacy()
  const priceText = usePriceText()
  const [range, setRange] = useRange('investments', 'last-12-months')
  const [open, setOpen] = useState<Open>(null)
  const [morePrices, setMorePrices] = useState(false)
  const [moreLots, setMoreLots] = useState(false)
  const name = h.symbol || h.name
  usePageTitle(name)
  const p = useMemo(() => positions(data, today).find((x) => x.holding.id === h.id)!, [data, today, h.id])
  const book = useMemo(() => investmentBook(data), [data])
  const rows = useMemo(() => [...(book.holdings.get(h.id)?.rows ?? [])].reverse(), [book, h.id])
  const adjust = useMemo(() => { const s = book.holdings.get(h.id); return (x: { date: string; price: number }) => (s ? x.price / splitFactor(s, x.date) : x.price) }, [book, h.id])
  const split = rows.some((e) => e.kind === 'split')
  const lots = useMemo(() => openLots(data, h.id, today), [data, h.id, today])
  const prices = useMemo(() => [...h.prices].sort((a, b) => (a.date < b.date ? 1 : -1)), [h.prices])
  const points = useMemo(() => {
    // Carry in the last price before the range, so that the line starts at its left edge.
    const before = prices.find((x) => x.date < range.start)
    const list = [...prices].reverse().filter((x) => x.date >= range.start && x.date <= range.end).map((x) => ({ date: x.date, value: adjust(x) }))
    return before && list.length && list[0].date > range.start ? [{ date: range.start, value: adjust(before) }, ...list] : list
  }, [prices, range.start, range.end, adjust])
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
          <Button onClick={() => setOpen({ kind: 'add', type: 'buy' })}>Buy</Button>
          <Button disabled={!rows.some((e) => e.held.gt(0))} onClick={() => setOpen({ kind: 'add', type: 'sell' })}>Sell</Button>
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
              {p.shares > 0 && (p.basis === 'unknown' ? <span className="text-3">Gain not known, because the cost is not known</span>
                : <Change value={p.unrealised} ratio={p.unrealisedRatio} precision="cents">{p.basis === 'partial' ? 'unrealized gain on the shares whose cost is known' : 'unrealized gain on cost'}</Change>)}
            </div>
            {days !== null && <Badge tone="warning">{days === Infinity ? 'No price entered' : `Price is ${days} days old`}</Badge>}
          </div>
          <LineChart
            label={`${name} price`} height={230} hideValues={privacy} formatValue={priceText} emptyText={h.prices.length ? 'No prices in this period.' : 'Add a price to start the chart.'}
            series={[{ key: 'price', name: 'Price', points, color: 'var(--info)', area: true, endDot: true }]} reference={p.averageCost && points.length ? { value: p.averageCost, label: 'Average cost', color: 'var(--text-3)' } : undefined}
          />
          {split && points.length > 0 && <p className="hint">Prices before a split are shown per share as it is now.</p>}
          <div className="wl-strip">
            <Stat label="Shares" value={shareText(p.shares)} />
            <Stat label="Average cost" value={!p.shares ? 'None' : p.basis === 'unknown' ? 'Not known' : priceText(roundCost(p.averageCost))} sub={p.shares && p.basis !== 'unknown' ? <><Money value={p.costBasis} /> {p.basis === 'partial' ? 'where known' : 'in total'}</> : undefined} />
            <Stat label="Price" value={p.price ? priceText(p.price) : 'None'} sub={p.priceDate ? fmtDate(p.priceDate) : p.price ? 'From your last activity' : undefined} />
            <Stat label="Realized gain" value={<Money value={p.realised} tone="auto" />} sub={p.realisedComplete ? 'From sales so far' : 'Where the cost is known'} />
          </div>
        </Card>
        <Issues issues={book.issues.filter((i) => i.holdingId === h.id)} data={data} onOpen={(entry) => setOpen({ kind: 'entry', entry: entry as EntryRow })} />
        {lots.length > 0 && (
          <Card padded={false} title="Lots" aside={<a className="link text-sm" href={href('reports', ['gains'], h.accountId ? { account: h.accountId } : {})}>Gains and income</a>}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Bought</th><th>Held</th><th className="t-right">Shares</th><th className="t-right">Cost per share</th><th className="t-right">Cost</th><th className="t-right">Value</th><th className="t-right">Gain</th></tr></thead>
                <tbody>
                  {lots.slice(0, moreLots ? undefined : 12).map((l) => (
                    <tr key={l.key}>
                      <td className="inv-nowrap num">{l.acquired ? fmtDate(l.acquired) : <>Not known<span className="hint">{isPosition(l.activityId) ? 'Tracked from' : 'Arrived'} {fmtDate(l.arrived)}</span></>}</td>
                      <td className="text-2 inv-nowrap">{TERMS[l.term]}</td><td className="t-right">{shareText(l.quantity)}</td>
                      {l.cost === null ? <><td className="t-right text-3">Not known</td><td className="t-right text-3">Not known</td></> : <><td className="t-right text-2"><Masked>{priceText(roundCost(l.cost / Number(l.quantity)))}</Masked></td><td className="t-right"><Money value={l.cost} /></td></>}
                      <td className="t-right"><Money value={l.value} /></td><td className="t-right">{l.gain === null ? <span className="text-3">Not known</span> : <Money value={l.gain} tone="auto" sign="always" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {lots.length > 12 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setMoreLots(!moreLots)}>{moreLots ? 'Show fewer' : `Show all ${plural(lots.length, 'lot')}`}</Button></div>}
            <p className="inv-foot hint">Long term is more than a year. {NOT_TAX_ADVICE}</p>
          </Card>
        )}
        <StatedShares holding={h} data={data} />
        <div className="grid grid-main">
          <Card padded={false} className="inv-prices" title="Activity" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen({ kind: 'add', type: 'buy' })}>Add activity</Button>}>
            {rows.length ? <ActivityRows rows={rows} data={data} onOpen={(entry) => setOpen({ kind: 'entry', entry: entry as EntryRow })} single />
              : <EmptyState compact title="No activity yet" action={<Button onClick={() => setOpen({ kind: 'add', type: 'buy' })}>Record a purchase</Button>}>Record what you bought to see its value and gain.</EmptyState>}
          </Card>
          <Card padded={false} title="Price history" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen({ kind: 'price' })}>Add</Button>} className="inv-prices">
            {prices.length ? (
              <>
                <table className="table">
                  <thead><tr><th>Date</th><th className="t-right">Price</th><th className="t-right">Change</th><th aria-label="Edit" /></tr></thead>
                  <tbody>
                    {prices.slice(0, morePrices ? undefined : 8).map((x, i) => {
                      const before = prices[i + 1] && adjust(prices[i + 1])
                      const now = adjust(x)
                      return (
                        <tr key={x.date}>
                          <td className="inv-nowrap num">{fmtDate(x.date)}</td><td className="t-right"><Masked>{priceText(x.price)}</Masked></td>
                          <td className={`t-right ${!before || now === before ? 'text-3' : now > before ? 'text-positive' : 'text-negative'}`}>{before ? pct(now / before - 1, 1) : ''}</td>
                          <td className="t-right"><IconButton size="sm" label={`Edit price on ${fmtDate(x.date)}`} icon={<Pencil size={15} />} onClick={() => setOpen({ kind: 'price', price: x })} /></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {prices.length > 8 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setMorePrices(!morePrices)}>{morePrices ? 'Show fewer' : `Show all ${plural(prices.length, 'price')}`}</Button></div>}
              </>
            ) : <EmptyState compact title="No prices yet">Until you add one, the price of your last activity is used.</EmptyState>}
          </Card>
        </div>
      </div>
      {open?.kind === 'edit' && <HoldingDialog holding={h} onClose={() => setOpen(null)} />}
      {open?.kind === 'add' && <ActivityDialog holdingId={h.id} kind={open.type} onClose={() => setOpen(null)} />}
      {open?.kind === 'entry' && <ActivityDialog original={open.entry.trade ?? open.entry.activity} onClose={() => setOpen(null)} />}
      {open?.kind === 'price' && <PriceDialog holding={h} original={open.price} onClose={() => setOpen(null)} />}
    </div>
  )
}
