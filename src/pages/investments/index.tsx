import { ArrowDown, ArrowUp, Clock, Ellipsis, Info, Pencil, Plus, RefreshCw, ShoppingCart, Tag, Trash2, TrendingUp } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, setQuery, useLedgerData, useMedia, useRange, useRoute, useToday } from '@/app'
import { Donut, Legend, LineChart } from '@/charts'
import { fmtDate } from '@/core/dates'
import { money, money0, pct } from '@/core/money'
import type { ActivityKind, AssetClass, LedgerData } from '@/core/types'
import { plural } from '@/core/text'
import { investmentBook, investmentReturn, investmentSeries, portfolio, type Position } from '@/engine'
import { Badge, Button, Card, CategoryIcon, EmptyState, IconButton, Masked, Menu, MerchantAvatar, Money, ProgressBar, Segmented, Stat, Tooltip, usePrivacy } from '@/ui'
import { baseDate, stepFor } from '../accounts/logic'
import { Change, EstimateNote, TrackedNote } from '../accounts/shared'
import { ActivityDialog } from './ActivityDialog'
import { BulkPrices, deleteHolding, HoldingDialog } from './dialogs'
import { ActivityPage } from './History'
import { HoldingDetail } from './Holding'
import { staleFor } from './logic'
import { CLASSES, roundCost, shareText, usePriceText } from './parts'
import './investments.css'

export default function InvestmentsPage() {
  const { path } = useRoute()
  const data = useLedgerData()
  if (!path[0]) return <Overview data={data} />
  if (path[0] === 'activity') return <ActivityPage data={data} />
  const holding = data.holdings.find((h) => h.id === path[0])
  return holding ? <HoldingDetail key={holding.id} holding={holding} data={data} /> : (
    <div className="page wl-page"><EmptyState icon={<TrendingUp size={20} />} title="This holding does not exist" action={<Button onClick={() => navigate(href('investments'))}>See all investments</Button>}>It may have been deleted.</EmptyState></div>
  )
}

type Split = 'byClass' | 'byHolding' | 'byAccount'
type Sort = 'name' | 'value' | 'gain'
type Open = { kind: 'prices' } | { kind: 'edit'; position: Position } | { kind: 'activity'; holdingId?: string; type?: ActivityKind } | null

function Overview({ data }: { data: LedgerData }) {
  const today = useToday()
  const privacy = usePrivacy()
  const { query } = useRoute()
  const [range, setRange] = useRange('investments', 'last-12-months')
  const [split, setSplit] = useState<Split>('byClass')
  const [active, setActive] = useState<string | null>(null)
  const [open, setOpen] = useState<Open>(null)
  const adding = query.get('add')
  const accounts = data.accounts.filter((a) => a.kind === 'investment')
  const usable = accounts.some((a) => !a.archived)
  const end = range.end > today ? today : range.end
  const now = useMemo(() => portfolio(data, today), [data, today])
  const series = useMemo(() => {
    const from = baseDate(data, range.start, end, (a) => a.kind === 'investment')
    return investmentSeries(data, from, end, stepFor(from, end))
  }, [data, range.start, end])
  const result = useMemo(() => investmentReturn(data, range.start, end), [data, range.start, end])
  const stale = now.positions.filter((p) => staleFor(p, today) !== null)
  const period = range.preset === 'custom' ? 'in this period' : range.label.toLowerCase()

  if (!accounts.length) return (
    <div className="page wl-page">
      <EmptyState icon={<TrendingUp size={20} />} title="Track what you have invested" action={<Button variant="primary" icon={<Plus size={17} />} onClick={() => navigate(href('accounts', [], { add: 'investment' }))}>Add investment account</Button>}>
        Add a brokerage, retirement or crypto account first. Then add your holdings and update their prices whenever you like.
      </EmptyState>
    </div>
  )

  const color = (key: string) => (key === 'cash' ? '#7d8590' : split === 'byClass' ? CLASSES[key as AssetClass]?.color : split === 'byHolding' ? data.holdings.find((h) => h.id === key)?.color : data.accounts.find((a) => a.id === key)?.color) ?? '#7d8590'
  const slices = now.allocation[split].map((s) => ({ ...s, color: color(s.key) }))
  const add = () => (usable ? setQuery({ add: 'new' }) : navigate(href('accounts', [], { add: 'investment' })))
  return (
    <div className="page wl-page">
      <HeaderControls><RangePicker value={range} onChange={setRange} /></HeaderControls>
      <div className="stack">
        <div className="grid grid-main">
          <Card>
            <div className="wl-hero">
              <div>
                <div className="stat-label">Portfolio value</div>
                <div className="figure figure-xl"><Money value={now.total} /></div>
                {result.gain === null
                  ? <span className="text-3">Gain not known, {period}. {result.knownFrom && `Prices are only known from ${fmtDate(result.knownFrom)}.`}</span>
                  : <Change value={result.gain}>gain, {period}</Change>}
                <TrackedNote value={result.tracked}>. It was there before, so it is not counted as a gain.</TrackedNote>
              </div>
              <Legend items={[{ key: 'v', label: 'Value', color: 'var(--accent)', shape: 'line' }, { key: 'c', label: 'Put in or newly tracked', color: 'var(--text-3)', shape: 'dashed' }]} />
            </div>
            <LineChart
              label="Portfolio value" height={250} hideValues={privacy} formatValue={money}
              series={[
                { key: 'value', name: 'Value', points: series.map((p) => ({ date: p.date, value: p.value, estimated: p.estimated })), color: 'var(--accent)', area: true, endDot: true },
                { key: 'in', name: 'Put in or newly tracked', points: series.map((p) => ({ date: p.date, value: p.contributed })), color: 'var(--text-3)', dashed: true },
              ]}
            />
            {series.some((p) => p.estimated) && <EstimateNote />}
            <div className="wl-strip">
              <Stat
                label={<Tooltip label={`${result.label}, ${period}. Money you add or take out is weighted by how long it was invested, so it does not count as a gain or loss.`}><button type="button" className="inv-info">Return<Info size={14} aria-hidden /></button></Tooltip>}
                value={result.ratio === null ? (result.unknown ? 'Not known' : 'Not enough data') : <span className={result.ratio > 0 ? 'text-positive' : result.ratio < 0 ? 'text-negative' : ''}>{result.ratio > 0 ? '+' : ''}{pct(result.ratio, 1)}</span>}
                sub={result.unknown === 'prices' ? (result.knownFrom ? `Prices are only known from ${fmtDate(result.knownFrom)}` : 'Prices at the start are not known') : result.unknown ? 'Some of it was first tracked during this period' : result.annualised !== null ? `${pct(result.annualised, 1)} a year, day-weighted (Modified Dietz)` : 'Day-weighted (Modified Dietz)'}
              />
              <Stat label="Unrealized gain" value={<Money value={now.unrealised} tone="auto" precision="whole" />} sub={now.basis !== 'known' ? 'Only where the cost is known' : now.costBasis ? `${pct(now.unrealised / now.costBasis, 1)} on cost` : 'Nothing held'} />
              <Stat label="Realized gain" value={<Money value={now.realised} tone="auto" precision="whole" />} sub={now.realisedComplete ? 'From sales so far' : 'Only where the cost is known'} />
              <Stat label="Cash" value={<Money value={now.cash} tone={now.cash < 0 ? 'negative' : undefined} precision="whole" />} sub={now.total > 0 ? `${pct(now.cash / now.total, 1)} of portfolio` : undefined} />
            </div>
          </Card>
          <Card title="Allocation" className="inv-allocation">
            <Segmented block size="sm" label="Allocation by" value={split} onChange={setSplit} options={[{ value: 'byClass', label: 'Type' }, { value: 'byHolding', label: 'Holding' }, { value: 'byAccount', label: 'Account' }]} />
            {slices.length ? (
              <>
                <Donut items={slices} label="Allocation" size={196} hideValues={privacy} formatValue={money0} activeKey={active} onActiveChange={setActive} total={now.total} />
                <ul className="inv-slices">
                  {slices.map((s) => (
                    <li key={s.key} className={active && active !== s.key ? 'is-dim' : ''} onPointerEnter={() => setActive(s.key)} onPointerLeave={() => setActive(null)}>
                      <span className="legend truncate" style={{ '--c': s.color } as React.CSSProperties}><span className="truncate">{s.label}</span></span>
                      <Money value={s.value} precision="whole" className="text-3" /><b className="num">{pct(s.share, 1)}</b>
                    </li>
                  ))}
                </ul>
              </>
            ) : <EmptyState compact title="Nothing to show yet">Add a holding or some cash.</EmptyState>}
          </Card>
        </div>
        <Holdings
          positions={now.positions} cash={now.cash} total={now.total} data={data} stale={stale.length}
          onAdd={add} onOpen={setOpen}
        />
      </div>
      {adding && usable && <HoldingDialog accountId={adding} onClose={() => setQuery({ add: null })} />}
      {open?.kind === 'prices' && <BulkPrices onClose={() => setOpen(null)} />}
      {open?.kind === 'edit' && <HoldingDialog holding={open.position.holding} onClose={() => setOpen(null)} />}
      {open?.kind === 'activity' && <ActivityDialog holdingId={open.holdingId} kind={open.type} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Holdings({ positions, cash, total, data, stale, onAdd, onOpen }: {
  positions: Position[]; cash: number; total: number; data: LedgerData; stale: number; onAdd: () => void; onOpen: (o: Open) => void
}) {
  const today = useToday()
  const narrow = useMedia('(max-width: 760px)')
  const priceText = usePriceText()
  const [sort, setSort] = useState<{ by: Sort; up: boolean }>({ by: 'value', up: false })
  const [sold, setSold] = useState(false)
  const past = positions.filter((p) => !p.shares)
  // A holding without activity is new rather than sold, so it stays in the main list.
  const book = investmentBook(data)
  const traded = new Set([...book.holdings].flatMap(([id, s]) => (s.rows.length ? [id] : [])))
  const closed = past.filter((p) => traded.has(p.holding.id))
  const label = (p: Position) => p.holding.symbol || p.holding.name
  const rows = positions.filter((p) => sold || !closed.includes(p)).sort((a, b) => {
    const n = sort.by === 'name' ? label(a).localeCompare(label(b)) : sort.by === 'value' ? a.value - b.value : a.unrealised - b.unrealised
    return sort.up ? n : -n
  })
  const weight = (v: number) => (total > 0 ? v / total : 0)
  const menu = (p: Position) => (
    <Menu
      label={`${label(p)} actions`} trigger={<IconButton size="sm" label={`Actions for ${label(p)}`} icon={<Ellipsis size={17} />} />}
      items={[
        { label: 'Buy', icon: <ShoppingCart size={16} />, onSelect: () => onOpen({ kind: 'activity', holdingId: p.holding.id, type: 'buy' }) },
        { label: 'Sell', icon: <Tag size={16} />, disabled: !p.shares, onSelect: () => onOpen({ kind: 'activity', holdingId: p.holding.id, type: 'sell' }) },
        { label: 'Edit', icon: <Pencil size={16} />, onSelect: () => onOpen({ kind: 'edit', position: p }) },
        'separator',
        { label: 'Delete', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => void deleteHolding(p.holding) },
      ]}
    />
  )
  const head = (by: Sort, text: string, right = true) => (
    <th className={right ? 't-right' : ''} aria-sort={sort.by === by ? (sort.up ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="th-sort" onClick={() => setSort({ by, up: sort.by === by ? !sort.up : by === 'name' })}>{text}{sort.by === by && (sort.up ? <ArrowUp size={14} aria-hidden /> : <ArrowDown size={14} aria-hidden />)}</button>
    </th>
  )
  const priceNote = (p: Position) => {
    const days = staleFor(p, today)
    if (days === null) return p.priceDate ? <span className="hint">{fmtDate(p.priceDate)}</span> : null
    return <span className="hint text-warning inv-stale"><Clock size={13} aria-hidden />{days === Infinity ? 'No price yet' : `${days} days old`}</span>
  }
  return (
    <section className="card" aria-label="Holdings">
      <div className="inv-bar">
        <h2 className="card-title">Holdings</h2>
        <nav className="inv-links" aria-label="More about your investments"><a className="link" href={href('investments', 'activity')}>Activity</a><a className="link" href={href('reports', ['gains'])}>Gains and income</a></nav>
        {stale > 0 && <Badge tone="warning" icon={<Clock />}>{plural(stale, 'price needs', 'prices need')} updating</Badge>}
        <span className="grow" />
        <div className="inv-actions">
          {positions.some((p) => p.shares) && <Button size="sm" icon={<RefreshCw size={15} />} onClick={() => onOpen({ kind: 'prices' })}>Update prices</Button>}
          <Button size="sm" onClick={() => onOpen({ kind: 'activity' })}>Add activity</Button>
          <Button size="sm" icon={<Plus size={16} />} onClick={onAdd}>Add holding</Button>
        </div>
      </div>
      {!positions.length ? (
        <EmptyState compact icon={<TrendingUp size={20} />} title="No holdings yet" action={<Button icon={<Plus size={17} />} onClick={onAdd}>Add holding</Button>}>Add a fund, stock or coin, with the shares you own and what you paid.</EmptyState>
      ) : narrow ? (
        <ul className="inv-list list-lined">
          {rows.map((p) => (
            <li key={p.holding.id}>
              <a className="list-row" href={href('investments', p.holding.id)}>
                <MerchantAvatar name={label(p)} color={p.holding.color} />
                <span className="grow"><span className="strong truncate inv-block">{label(p)}</span><span className="hint">{shareText(p.shares)} at <Masked>{priceText(p.price)}</Masked></span>{staleFor(p, today) !== null && priceNote(p)}</span>
                <span className="wl-end"><Money value={p.value} className="strong" /><span className="hint">{p.basis === 'unknown' ? 'Gain not known' : <><Money value={p.unrealised} tone="auto" sign="always" precision="whole" />{p.unrealisedRatio !== null && ` (${pct(p.unrealisedRatio, 1)})`}</>}</span></span>
              </a>
              {menu(p)}
            </li>
          ))}
          <li className="inv-cash"><span className="grow">Cash<span className="hint">{pct(weight(cash), 1)} of portfolio</span></span><Money value={cash} className="strong" /></li>
        </ul>
      ) : (
        <div className="table-wrap">
          <table className="table inv-table">
            <thead><tr>{head('name', 'Holding', false)}<th className="t-right">Shares</th><th className="t-right">Average cost</th><th className="t-right">Price</th>{head('value', 'Value')}{head('gain', 'Gain')}<th>Weight</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.holding.id} className="row-click" onClick={() => navigate(href('investments', p.holding.id))}>
                  <td><span className="row"><MerchantAvatar name={label(p)} color={p.holding.color} /><span className="inv-name"><a className="wl-link strong truncate" href={href('investments', p.holding.id)} onClick={(e) => e.stopPropagation()}>{label(p)}</a><span className="hint truncate">{p.holding.name}</span></span></span></td>
                  <td className="t-right">{shareText(p.shares)}</td>
                  <td className="t-right text-2">{!p.shares ? '' : p.basis === 'unknown' ? 'Not known' : <><Masked>{priceText(roundCost(p.averageCost))}</Masked>{p.basis === 'partial' && <span className="hint">Where known</span>}</>}</td>
                  <td className="t-right">{p.price ? <Masked>{priceText(p.price)}</Masked> : ''}{priceNote(p)}</td>
                  <td className="t-right strong"><Money value={p.value} /></td>
                  <td className="t-right">{p.shares && p.basis === 'unknown' ? <span className="text-3">Not known</span> : p.shares ? <><Money value={p.unrealised} tone="auto" sign="always" />{p.unrealisedRatio !== null && <span className="hint">{p.unrealisedRatio > 0 ? '+' : ''}{pct(p.unrealisedRatio, 1)}</span>}</> : traded.has(p.holding.id) ? <><Money value={p.realised} tone="auto" sign="always" /><span className="hint">Realized</span></> : ''}</td>
                  <td><span className="inv-weight"><ProgressBar value={weight(p.value)} size="sm" color={p.holding.color} label={`${label(p)} weight`} /><span className="num text-2">{pct(weight(p.value), 1)}</span></span></td>
                  <td className="t-right" onClick={(e) => e.stopPropagation()}>{menu(p)}</td>
                </tr>
              ))}
              <tr><td colSpan={4}><span className="row"><CategoryIcon category={{ icon: 'banknote', color: '#7d8590' }} /><span className="strong">Cash</span></span></td><td className="t-right strong"><Money value={cash} /></td><td /><td><span className="inv-weight"><ProgressBar value={weight(cash)} size="sm" color="#7d8590" label="Cash weight" /><span className="num text-2">{pct(weight(cash), 1)}</span></span></td><td /></tr>
            </tbody>
          </table>
        </div>
      )}
      {closed.length > 0 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setSold(!sold)}>{sold ? 'Hide sold holdings' : `Show ${plural(closed.length, 'sold holding')}`}</Button></div>}
    </section>
  )
}
