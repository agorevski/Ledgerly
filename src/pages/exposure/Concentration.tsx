import { CircleCheck, Pencil } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href } from '@/app'
import { pct } from '@/core/money'
import { Button, Card, EmptyState, MerchantAvatar, Money, ProgressBar, TextField } from '@/ui'
import { numberText, parseNumber } from '../accounts/logic'
import { breaches, DEFAULT_LIMITS, knownText, knownSlices, LIMIT_VIEWS, isSimilar, nameOf, ownershipText, rowsOf, type LimitView } from './logic'
import { fundCosts, fundOverlaps, overlapAnswer, OverlapList } from './funds'
import { sentence } from './Breakdown'
import { BreachList } from './Overview'
import { colorsFor, SliceTable, type PageContext } from './parts'

export function Concentration({ ctx }: { ctx: PageContext }) {
  return (
    <article>
      <header className="page-head exp-head">
        <div className="exp-heading"><h2>Concentration</h2><p>Where a lot depends on one thing, and what your funds cost.</p></div>
        <div className="exp-tools">{ctx.filter}</div>
      </header>
      <div className="stack">
        <LimitsCard ctx={ctx} />
        <Companies ctx={ctx} />
        <Overlap ctx={ctx} />
        <Costs ctx={ctx} />
      </div>
    </article>
  )
}

/** Overlap and costs also have a page of their own, so each is one click away. */
export function OverlapPage({ ctx }: { ctx: PageContext }) {
  return (
    <article>
      <header className="page-head exp-head">
        <div className="exp-heading"><h2>Fund overlap</h2><p>How much of two funds is really the same companies.</p></div>
        <div className="exp-tools">{ctx.filter}</div>
      </header>
      <div className="stack"><p className="exp-answer">{overlapAnswer(fundOverlaps(ctx.report, ctx.data))}</p><Overlap ctx={ctx} /></div>
    </article>
  )
}
export function CostsPage({ ctx }: { ctx: PageContext }) {
  const { annual, ratio } = ctx.report.costs
  return (
    <article>
      <header className="page-head exp-head">
        <div className="exp-heading"><h2>Fund costs</h2><p>What your funds take each year, in money and as a percentage.</p></div>
        <div className="exp-tools">{ctx.filter}</div>
      </header>
      <div className="stack">
        {ratio !== null && <p className="exp-answer">Your funds cost about <Money value={annual} precision="whole" /> a year, which is {pct(ratio, 2)} of what is in them.</p>}
        <Costs ctx={ctx} />
      </div>
    </article>
  )
}

const LIMIT_LABEL: Record<LimitView, string> = { company: 'Single company', sector: 'Single sector', country: 'Single country' }

function LimitsCard({ ctx }: { ctx: PageContext }) {
  const { report, limits, setLimits } = ctx
  // Remounts the fields so they show the restored values.
  const [resets, setResets] = useState(0)
  const over = breaches(report, limits)
  const checked = LIMIT_VIEWS.some((v) => limits[v] !== null && knownSlices(report.breakdowns[v]).length > 0)
  const changed = LIMIT_VIEWS.some((v) => limits[v] !== DEFAULT_LIMITS[v])
  return (
    <Card title="Your limits" aside={changed && <Button size="sm" variant="ghost" onClick={() => { setLimits(DEFAULT_LIMITS); setResets(resets + 1) }}>Reset</Button>}>
      {over.length > 0 ? <BreachList list={over} /> : checked && (
        <p className="wl-note tone-positive"><CircleCheck size={17} aria-hidden /><span>Nothing we know about is over your limits.</span></p>
      )}
      <div className="exp-limits">
        {LIMIT_VIEWS.map((v) => <Limit key={`${v}-${resets}`} ctx={ctx} view={v} />)}
      </div>
      <p className="hint">The starting values are only there to be changed. They are not advice.</p>
    </Card>
  )
}

function Limit({ ctx, view }: { ctx: PageContext; view: LimitView }) {
  const limit = ctx.limits[view]
  const [text, setText] = useState(limit === null ? '' : numberText(limit))
  const b = ctx.report.breakdowns[view]
  const top = knownSlices(b)[0]
  const n = parseNumber(text)
  const error = text.trim() && (n === null || n <= 0 || n > 100) ? 'Enter a limit from 1 to 100.' : null
  const change = (t: string) => {
    setText(t)
    const v = parseNumber(t)
    if (!t.trim()) ctx.setLimits({ ...ctx.limits, [view]: null })
    else if (v !== null && v > 0 && v <= 100) ctx.setLimits({ ...ctx.limits, [view]: v })
  }
  const over = !!top && limit !== null && top.share * 100 > limit
  return (
    <div className="exp-limit">
      <a className="stat-label wl-link" href={ctx.to(view)}>{LIMIT_LABEL[view]}</a>
      <div className="exp-limit-top"><span className="figure figure-md">{top ? pct(top.share, 1) : 'Unknown'}</span><span className="text-2 truncate">{top?.label ?? 'Nothing classified yet'}</span></div>
      <ProgressBar value={top?.share ?? 0} pace={limit === null ? undefined : limit / 100} label={`Largest ${view}`} tone={over ? 'warning' : 'accent'} valueText={top ? `${top.label}, ${pct(top.share, 1)}${limit === null ? '' : `, limit ${limit}%`}` : 'Unknown'} />
      <TextField label="Warn me above" value={text} onChange={change} error={error} suffix="%" inputMode="decimal" placeholder="Off" />
    </div>
  )
}

function Companies({ ctx }: { ctx: PageContext }) {
  const b = ctx.report.breakdowns.company
  const rows = useMemo(() => rowsOf(b, 'companies'), [b])
  const colors = useMemo(() => colorsFor('company', rows, ctx.data), [rows, ctx.data])
  const known = knownSlices(b).length > 0
  return (
    <Card padded={false} title="Largest companies, looking through funds" href={ctx.to('company')} aside={<span className="text-sm">{knownText(b.classified)} identified</span>}>
      {known
        ? <SliceTable ctx={ctx} rows={rows} base={b.base} colors={colors} nameLabel="Company" shareLabel="Share" caption="Largest companies" detail={(r) => sentence(ownershipText(r, ctx.data))} total={false} />
        : <EmptyState compact title="No companies known yet">Classify a share, or list the top holdings of a fund from its fact sheet.</EmptyState>}
      {known && b.classified < 0.9995 && <p className="hint exp-note">Funds usually publish only their largest holdings, so the real share of a company can be higher than shown.</p>}
    </Card>
  )
}

function Overlap({ ctx }: { ctx: PageContext }) {
  const list = fundOverlaps(ctx.report, ctx.data)
  const [all, setAll] = useState(false)
  return (
    <Card title="Overlap between funds">
      {list.length ? (
        <>
          <OverlapList list={all ? list : list.slice(0, 6)} data={ctx.data} />
          {list.length > 6 && <div className="exp-more"><Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</Button></div>}
          <p className="hint exp-gap">The part of two funds that sits in the same companies. It is a minimum, because it only counts companies listed for both.</p>
        </>
      ) : <EmptyState compact title="No overlap found">It can only be measured when companies are listed for at least two of your funds.</EmptyState>}
    </Card>
  )
}

function Costs({ ctx }: { ctx: PageContext }) {
  const { report, data, today, account } = ctx
  const { annual, ratio, covered } = report.costs
  const funds = useMemo(() => fundCosts(data, today, account?.id), [data, today, account?.id])
  return (
    <Card title="Fund costs" padded={false}>
      {funds.length ? (
        <>
          <div className="exp-cost-head">
            <div><div className="figure figure-lg">{ratio === null ? 'Unknown' : <Money value={annual} />}</div><div className="stat-sub">a year at today’s value</div></div>
            <div><div className="figure figure-lg">{ratio === null ? 'Unknown' : pct(ratio, 2)}</div><div className="stat-sub">weighted average{covered < 0.9995 && ratio !== null ? `, known for ${knownText(covered)} of value` : ''}</div></div>
          </div>
          <div className="table-wrap">
            <table className="table exp-costs">
              <caption className="sr-only">Cost of each fund</caption>
              <thead><tr><th scope="col">Fund</th><th scope="col" className="t-right">Expense ratio</th><th scope="col" className="t-right">Cost a year</th></tr></thead>
              <tbody>
                {funds.map((f) => (
                  <tr key={f.holding.id}>
                    <td><span className="row"><MerchantAvatar name={nameOf(f.holding)} color={f.holding.color} size="sm" /><a className="wl-link truncate" href={href('investments', f.holding.id)}>{nameOf(f.holding)}</a>{isSimilar(f.holding) && <span className="text-warning text-sm">Similar fund</span>}</span></td>
                    <td className="t-right">{f.ratio === undefined ? <span className="text-3">Unknown</span> : pct(f.ratio, 2)}</td>
                    <td className="t-right">{f.ratio === undefined ? <Button size="sm" icon={<Pencil size={14} aria-hidden />} aria-label={`Add the cost of ${nameOf(f.holding)}`} onClick={() => ctx.classify(f.holding.id)}>Add</Button> : <Money value={Math.round(f.cost)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint exp-note">Funds take this from their returns, so it never appears as a transaction. Trading and advice fees are not included.</p>
        </>
      ) : <EmptyState compact title="No funds here">Costs appear once you hold a fund and enter its expense ratio.</EmptyState>}
    </Card>
  )
}
