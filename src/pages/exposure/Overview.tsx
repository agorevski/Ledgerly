import { ArrowRight, BookOpenCheck, ChevronRight, CircleAlert, Download, Pencil, TriangleAlert } from 'lucide-react'
import { useMemo, useState, type CSSProperties } from 'react'
import { fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import type { ExposureDimension } from '@/core/types'
import { findReference } from '@/data/exposure'
import type { Answer, FileProblem } from '@/data/exposure-live'
import type { ExposureView } from '@/engine'
import { Button, Card, MerchantAvatar, Money, Stat } from '@/ui'
import { plural } from '../accounts/shared'
import { answer, breaches, classifyLabel, LIMIT_VIEWS, knownSlices, knownText, isSimilar, nameOf, rowsOf, type Breach } from './logic'
import { fundCosts, fundOverlaps, overlapAnswer, OverlapList } from './funds'
import { colorsFor, MiniBars, StackedBar, type PageContext, type Part } from './parts'
import { PublishDialog, RefreshButton, ReviewDialog, useReferences, useRefresh } from './Publish'
import { andList, currentHoldings, oldReport } from './published'
import { internationalText, marketParts } from './regions'
import { DIMENSIONS, VIEWS } from './views'

const LIMIT_WORD = { company: 'company', sector: 'sector', country: 'country' }
export function BreachList({ list }: { list: Breach[] }) {
  return (
    <ul className="exp-breaches">
      {list.map((b) => (
        <li key={`${b.view}-${b.key}`} className="wl-note tone-warning">
          <CircleAlert size={17} aria-hidden />
          <span><b>{b.label}</b> is {pct(b.share, 1)} of this view, above your {b.limit}% limit for one {LIMIT_WORD[b.view]}.</span>
        </li>
      ))}
    </ul>
  )
}

export function Overview({ ctx }: { ctx: PageContext }) {
  const { report, data } = ctx
  const over = useMemo(() => breaches(report, ctx.limits), [report, ctx.limits])
  const holdings = report.breakdowns.assetClass.slices.flatMap((s) => s.sources.map((x) => x.id)).filter((id) => data.holdings.some((h) => h.id === id))
  const untouched = holdings.length > 0 && holdings.every((id) => !data.holdings.find((h) => h.id === id)!.exposure)
  return (
    <article>
      <header className="page-head exp-head">
        <div className="exp-heading"><h2>Overview</h2><p>What your money is really in, looking through funds to what they hold.</p></div>
        <div className="exp-tools">{ctx.filter}</div>
      </header>
      <div className="stack">
        {untouched && <Todo ctx={ctx} first />}
        <Card className="exp-total">
          <div>
            <div className="stat-label">{ctx.account ? ctx.account.name : ctx.scope === 'investments' ? 'Investments' : 'Everything you own'}</div>
            <div className="figure figure-xl"><Money value={report.total} /></div>
            {report.debts > 0 && <p className="stat-sub"><Money value={report.debts} precision="whole" /> of debt is left out.</p>}
          </div>
          <Stat label="Region classified" value={knownSlices(report.breakdowns.region).length ? knownText(report.breakdowns.region.classified) : 'None yet'} sub={report.breakdowns.region.classified < 0.9995 ? 'The rest shows as unknown' : 'Nothing unknown'} />
          <Stat label="Over your limits" value={over.length ? plural(over.length, 'warning') : LIMIT_VIEWS.some((v) => knownSlices(report.breakdowns[v]).length) ? 'None' : 'Unknown'} sub={<a className="link" href={ctx.to('concentration')}>Review limits</a>} />
        </Card>
        {over.length > 0 && <BreachList list={over.slice(0, 3)} />}
        <PublishedCard ctx={ctx} />
        <div className="grid grid-2">
          <Tile ctx={ctx} view="company" title="Largest companies" />
          <OverlapTile ctx={ctx} />
          <MarketTile ctx={ctx} />
          <Tile ctx={ctx} view="country" title="Countries" />
          <Tile ctx={ctx} view="sector" title="Top sectors" />
          <Tile ctx={ctx} view="industry" title="Industries" />
          <Pair ctx={ctx} title="Company size and style" views={['marketCap', 'style']} />
          <Tile ctx={ctx} view="currency" title="Currencies" />
          <Pair ctx={ctx} title="Bond quality and maturity" views={['creditQuality', 'maturity']} />
          <CostTile ctx={ctx} />
          <Tile ctx={ctx} view="taxTreatment" title="Tax treatment" />
          <Pair ctx={ctx} title="Accounts and institutions" views={['account', 'institution']} />
        </div>
        {!untouched && report.unclassified.length > 0 && <Todo ctx={ctx} />}
      </div>
    </article>
  )
}

const KEEP = 4
const useRows = (ctx: PageContext, view: ExposureView) => {
  const b = ctx.report.breakdowns[view]
  return useMemo(() => {
    const rows = rowsOf(b, VIEWS.find((v) => v.id === view)!.many, KEEP)
    return { rows, colors: colorsFor(view, rows, ctx.data), known: knownSlices(b).length > 0 }
  }, [b, view, ctx.data])
}

function Tile({ ctx, view, title }: { ctx: PageContext; view: ExposureView; title: string }) {
  const { rows, colors, known } = useRows(ctx, view)
  return (
    <Card title={title} href={ctx.to(view)}>
      <p className="exp-say">{answer(view, ctx.report, ctx.data)}</p>
      {known ? <MiniBars rows={rows} colors={colors} /> : <a className="link" href={ctx.to(view)}>See what is missing</a>}
    </Card>
  )
}

const PartKey = ({ parts }: { parts: Part[] }) => (
  <ul className="exp-key">
    {parts.map((p) => <li key={p.key}><i aria-hidden className={`exp-dot ${p.unknown ? 'is-unknown' : ''}`} style={{ '--c': p.color } as CSSProperties} /><span className="truncate">{p.label}</span><b className="num">{pct(p.share, 1)}</b></li>)}
  </ul>
)

/** Two related questions that share a tile, each with its own link. */
function Pair({ ctx, title, views }: { ctx: PageContext; title: string; views: [ExposureView, ExposureView] }) {
  return <Card title={title}><div className="exp-pairs">{views.map((v) => <PairPart key={v} ctx={ctx} view={v} />)}</div></Card>
}
function PairPart({ ctx, view }: { ctx: PageContext; view: ExposureView }) {
  const { rows, colors } = useRows(ctx, view)
  const label = VIEWS.find((v) => v.id === view)!.label
  const parts = rows.map((r) => ({ key: r.key, label: r.kind === 'na' ? 'Not applicable' : r.label, share: r.share, color: colors.get(r.key), unknown: r.kind === 'unknown' }))
  return (
    <section>
      <h3><a className="exp-sublink" href={ctx.to(view)}>{label}<ChevronRight size={15} aria-hidden /></a></h3>
      <p className="exp-say">{answer(view, ctx.report, ctx.data)}</p>
      {parts.length > 0 && <><StackedBar label={label} parts={parts} /><PartKey parts={parts} /></>}
    </section>
  )
}

function MarketTile({ ctx }: { ctx: PageContext }) {
  const parts = marketParts(ctx.report)
  const { rows, colors, known } = useRows(ctx, 'region')
  return (
    <Card title="US, developed and emerging" href={ctx.to('region')}>
      <p className="exp-say">{answer('region', ctx.report, ctx.data)} {internationalText(ctx.report)}</p>
      <StackedBar label="US, developed and emerging markets" parts={parts} />
      <PartKey parts={parts} />
      {known ? <div className="exp-gap"><MiniBars rows={rows.filter((r) => r.kind === 'known').slice(0, 3)} colors={colors} /></div> : <a className="link" href={ctx.to('region')}>See what is missing</a>}
    </Card>
  )
}

function OverlapTile({ ctx }: { ctx: PageContext }) {
  const list = fundOverlaps(ctx.report, ctx.data)
  return (
    <Card title="Fund overlap" href={ctx.to('overlap')}>
      <p className="exp-say">{overlapAnswer(list)}</p>
      {list.length > 0 && <OverlapList list={list.slice(0, 3)} data={ctx.data} />}
    </Card>
  )
}

function CostTile({ ctx }: { ctx: PageContext }) {
  const { annual, ratio, covered } = ctx.report.costs
  const top = fundCosts(ctx.data, ctx.today, ctx.account?.id).filter((f) => f.ratio !== undefined).slice(0, KEEP)
  return (
    <Card title="Fund costs" href={ctx.to('costs')}>
      {ratio === null ? <p className="exp-say">No fund costs are known yet. Add the expense ratio of each fund to see what they take.</p> : (
        <>
          <p className="exp-say">Your funds cost about <Money value={annual} precision="whole" /> a year, which is {pct(ratio, 2)} of what is in them.{covered < 0.9995 && ` Costs are known for ${knownText(covered)} of their value.`}</p>
          <ul className="exp-costlist list-lined">
            {top.map((f) => <li key={f.holding.id}><MerchantAvatar name={nameOf(f.holding)} color={f.holding.color} size="sm" /><span className="grow truncate">{nameOf(f.holding)}{isSimilar(f.holding) && <span className="text-warning text-sm"> similar fund</span>}</span><span className="text-3 num">{pct(f.ratio!, 2)}</span><Money value={Math.round(f.cost)} /></li>)}
          </ul>
        </>
      )}
    </Card>
  )
}

const label = (d: ExposureDimension) => DIMENSIONS.find((x) => x.id === d)!.label.toLowerCase()
const missingText = (missing: ExposureDimension[]) => {
  const names = missing.map(label)
  if (names.length > 3) return `Missing ${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
  return `Missing ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ` : ''}${names.at(-1)}`
}

/** Brings in newer fund data. */
function PublishedCard({ ctx: { data, today } }: { ctx: PageContext }) {
  const { busy, refresh } = useRefresh(today)
  const [open, setOpen] = useState<'publish' | { outcome: Answer<FileProblem[]> } | null>(null)
  const holdings = useMemo(() => currentHoldings(data, today), [data, today])
  const similar = [...new Set(holdings.filter(isSimilar).map(nameOf))]
  const old = [...new Set(holdings.flatMap((h) => {
    const report = oldReport(h.exposure, today)
    return report ? [`${nameOf(h)} (${report.form} for the period ending ${fmtDate(report.period)})`] : []
  }))]
  if (!holdings.length) return null
  const close = () => setOpen(null)
  return (
    <Card className="exp-published">
      <div className="grow">
        <h2 className="card-title">Published fund data</h2>
        <p className="hint">Update all asks an AI tool on this computer for the latest figures. New figures are read as they are saved. Refresh shows which of your holdings can use them.</p>
        {similar.length > 0 && <p className="hint exp-similar"><TriangleAlert size={15} aria-hidden /><span>{andList(similar)} {similar.length === 1 ? 'uses' : 'use'} figures of a similar fund, not {similar.length === 1 ? 'its' : 'their'} own.</span></p>}
        {old.length > 0 && <p className="hint exp-similar"><TriangleAlert size={15} aria-hidden /><span>{andList(old)} {old.length === 1 ? 'uses an annual report' : 'use annual reports'} more than a year old, so the figures may be out of date. Newer ones are probably available: choose Update all, then Refresh.</span></p>}
      </div>
      <div className="row-wrap">
        <Button size="sm" icon={<Download size={15} aria-hidden />} onClick={() => setOpen('publish')}>Update all</Button>
        <RefreshButton busy={busy} onClick={() => void refresh().then((outcome) => setOpen({ outcome }))} />
      </div>
      {open === 'publish' && <PublishDialog holdings={holdings} onClose={close} />}
      {open && open !== 'publish' && <ReviewDialog data={data} today={today} outcome={open.outcome} onClose={close} />}
    </Card>
  )
}

/** Holdings that still have unknown parts, and a quick way to fill in the ones we have published data for. */
function Todo({ ctx, first }: { ctx: PageContext; first?: boolean }) {
  const { data, report } = ctx
  const [review, setReview] = useState(false)
  useReferences()
  const list = report.unclassified.flatMap((u) => {
    const holding = data.holdings.find((h) => h.id === u.holdingId)
    return holding ? [{ holding, missing: u.missing, reference: holding.exposure ? undefined : findReference(holding.symbol) }] : []
  })
  const ready = list.filter((x) => x.reference)
  const similar = ready.filter((x) => x.reference!.basis === 'similar-fund')
  const oldest = ready.map((x) => x.reference!.asOf).filter((d) => d !== undefined).sort()[0]
  return (
    <Card padded={false} title={first ? 'Start by classifying your holdings' : 'Still to classify'} aside={!first && plural(list.length, 'holding')}>
      <p className="exp-todo-intro text-2">
        {first
          ? 'Ledgerly does not know what your holdings contain until you say. Until then they show as unknown.'
          : 'These holdings have parts that show as unknown.'}
        {ready.length > 0 && ` Published breakdowns are available for ${ready.length === 1 ? 'one of them' : `${ready.length} of them`}${oldest ? `, the oldest dated ${fmtDate(oldest)}` : ''}.`}
        {similar.length > 0 && <> <b>For {andList([...new Set(similar.map((x) => nameOf(x.holding)))])}, the figures are those of a similar fund.</b></>}
      </p>
      {ready.length > 0 && <div className="exp-todo-fill"><Button variant={first ? 'primary' : 'secondary'} size="sm" icon={<BookOpenCheck size={16} aria-hidden />} onClick={() => setReview(true)}>Review published data for {plural(ready.length, 'holding')}</Button></div>}
      <ul className="exp-todo list-lined">
        {list.map(({ holding: h, missing, reference }) => (
          <li key={h.id} className="list-row">
            <MerchantAvatar name={h.symbol || h.name} color={h.color} />
            <span className="grow"><span className="strong truncate exp-block">{h.symbol || h.name}</span><span className="hint">{data.accounts.find((a) => a.id === h.accountId)?.name}. {h.exposure ? <>{missingText(missing)}{isSimilar(h) && <span className="text-warning">. Uses figures of a similar fund</span>}{oldReport(h.exposure, ctx.today) && <span className="text-warning">. Uses an annual report more than a year old</span>}</> : reference ? reference.basis === 'similar-fund' ? <span className="text-warning">Figures of a similar fund available</span> : 'Published breakdown available' : 'Nothing entered yet'}</span></span>
            <Button size="sm" icon={h.exposure ? <Pencil size={14} aria-hidden /> : <ArrowRight size={14} aria-hidden />} aria-label={`${classifyLabel(h)} ${h.symbol || h.name}`} onClick={() => ctx.classify(h.id)}>{classifyLabel(h)}</Button>
          </li>
        ))}
      </ul>
      {review && <ReviewDialog data={data} today={ctx.today} only={ready.map((x) => x.holding.id)} onClose={() => setReview(false)} />}
    </Card>
  )
}
