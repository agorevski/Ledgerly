import { ArrowLeft, ListOrdered, Pencil, Plus, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, setQuery, usePageTitle, useRange, useRoute, useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { del } from '@/core/store'
import type { ActivityKind, LedgerData } from '@/core/types'
import { bookRows, cashDuplicates, investmentBook, type Entry, type EntryRow, type Issue } from '@/engine'
import { Badge, Button, Card, EmptyState, IconButton, Masked, Money, Select, toastUndo } from '@/ui'
import { save } from '../accounts/actions'
import { inOrder, plural } from '../accounts/shared'
import { ActivityDialog } from './ActivityDialog'
import { nameOf } from './dialogs'
import { detailOf, issueText, KINDS, kindLabel, shareText, usePriceText } from './parts'

const PAGE = 100

/** `single` leaves out the holding and shows what was held after each row. */
export function ActivityRows({ rows, data, onOpen, single = false }: { rows: Entry[]; data: LedgerData; onOpen: (e: Entry) => void; single?: boolean }) {
  const priceText = usePriceText()
  const [limit, setLimit] = useState(single ? 25 : PAGE)
  const holdings = useMemo(() => new Map(data.holdings.map((h) => [h.id, h])), [data.holdings])
  const accounts = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name])), [data.accounts])
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Date</th><th>Type</th>{!single && <th>Holding</th>}<th className="t-right">Shares</th><th className="t-right">Price</th><th className="t-right">Fee</th><th className="t-right">Cash</th>{single && <th className="t-right">Held after</th>}<th aria-label="Edit" /></tr></thead>
          <tbody>
            {rows.slice(0, limit).map((e) => {
              const row = e as Partial<EntryRow>
              const h = e.holdingId ? holdings.get(e.holdingId) : undefined
              const detail = detailOf(e)
              return (
                <tr key={e.id}>
                  <td className="inv-nowrap num">{fmtDate(e.date)}</td>
                  <td><Badge tone={KINDS[e.kind].tone}>{kindLabel(e)}</Badge>{detail && <span className="hint truncate inv-block inv-detail" title={detail}>{detail}</span>}</td>
                  {!single && <td>{h ? <a className="wl-link strong" href={href('investments', h.id)}>{nameOf(h)}</a> : <span className="text-3">Cash</span>}<span className="hint truncate inv-block inv-detail">{accounts.get(e.accountId)}</span></td>}
                  <td className="t-right">{row.shares && !row.shares.isZero() ? `${row.shares.gt(0) ? '' : '−'}${shareText(row.shares.abs().toString())}` : ''}</td>
                  <td className="t-right">{e.price && !['dividend', 'interest', 'split'].includes(e.kind) ? <Masked>{priceText(e.price.toNumber())}</Masked> : ''}</td><td className="t-right text-3">{e.fee ? <Money value={e.fee} /> : ''}</td>
                  <td className="t-right">{e.cash ? <Money value={e.cash} tone="income" sign="always" /> : <span className="text-3">None</span>}</td>
                  {single && <td className="t-right text-2">{row.held ? shareText(row.held.toString()) : ''}</td>}
                  <td className="t-right"><IconButton size="sm" label={`Edit ${kindLabel(e).toLowerCase()} on ${fmtDate(e.date)}`} icon={<Pencil size={15} />} onClick={() => onOpen(e)} /></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setLimit(limit + PAGE * 2)}>Show more ({(rows.length - limit).toLocaleString('en-US')} left)</Button></div>}
    </>
  )
}

/** What the engine could not work out, each with a way to fix it. */
export function Issues({ issues, data, onOpen }: { issues: Issue[]; data: LedgerData; onOpen: (e: Entry) => void }) {
  const [all, setAll] = useState(false)
  if (!issues.length) return null
  const rows = new Map(bookRows(investmentBook(data)).map((e) => [e.id, e]))
  return (
    <Card title="Needs your attention">
      <ul className="inv-issues list-lined">
        {issues.slice(0, all ? undefined : 5).map((i, n) => {
          const e = rows.get(i.entryId)
          const h = data.holdings.find((x) => x.id === i.holdingId)
          return (
            <li key={`${i.entryId} ${i.code} ${n}`}>
              <TriangleAlert size={17} className="text-warning" aria-hidden />
              <span className="grow"><span className="strong">{[e && kindLabel(e), h && nameOf(h), fmtDate(i.date)].filter(Boolean).join(', ')}</span><span className="hint inv-block">{issueText(i)}</span></span>
              {e && <Button size="sm" onClick={() => onOpen(e)}>Open</Button>}
            </li>
          )
        })}
      </ul>
      {issues.length > 5 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${issues.length}`}</Button>}
    </Card>
  )
}

/** Activities that also exist as ordinary transactions, so their cash counts twice. */
export function Duplicates({ data, accountId }: { data: LedgerData; accountId?: string }) {
  const list = useMemo(() => cashDuplicates(data, accountId), [data, accountId])
  if (!list.length) return null
  const remove = (ids: string[]) => {
    save('Delete duplicate transactions', ids.map((id) => del('transactions', id)))
    toastUndo(`${plural(ids.length, 'transaction')} deleted`)
  }
  return (
    <Card title="Possibly counted twice">
      <p className="text-2">{list.length === 1 ? 'This looks' : 'These look'} the same as an ordinary transaction in the same account. If so, delete the transaction, so that the cash counts once.</p>
      <ul className="inv-issues list-lined">
        {list.slice(0, 10).map(({ entry: e, transactionId }) => {
          const t = data.transactions.find((x) => x.id === transactionId)!
          return (
            <li key={e.id}>
              <span className="grow"><span className="strong">{kindLabel(e)}, {fmtDate(e.date)}</span><span className="hint inv-block">Transaction “{t.payee || 'Transfer'}”, {fmtDate(t.date)}{t.type === 'transfer' && ', a transfer between two accounts. Delete the activity instead if the other account is right.'}</span></span>
              <Money value={t.amount} />
              {t.type === 'transfer' ? <Button size="sm" onClick={() => navigate(href('accounts', e.accountId))}>Open account</Button> : <Button size="sm" onClick={() => remove([t.id])}>Delete transaction</Button>}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

export function ActivityPage({ data }: { data: LedgerData }) {
  usePageTitle('Investment activity')
  const today = useToday()
  const { query } = useRoute()
  const [range, setRange] = useRange('investments', 'last-12-months')
  const [open, setOpen] = useState<Entry | 'new' | null>(null)
  const accounts = inOrder(data.accounts.filter((a) => a.kind === 'investment'))
  const accountId = accounts.find((a) => a.id === query.get('account'))?.id
  const kind = query.get('kind') as ActivityKind | null
  const book = useMemo(() => investmentBook(data), [data])
  const everything = useMemo(() => bookRows(book).filter((e) => !accountId || e.accountId === accountId).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)), [book, accountId])
  // A running range also shows what is dated after today.
  const last = range.end === today ? '9999' : range.end
  const rows = everything.filter((e) => e.date >= range.start && e.date <= last && (!kind || e.kind === kind))
  const present = (Object.keys(KINDS) as ActivityKind[]).filter((k) => k === kind || everything.some((e) => e.kind === k))
  return (
    <div className="page wl-page">
      <HeaderControls><RangePicker value={range} onChange={setRange} /></HeaderControls>
      <a href={href('investments')} className="wl-back"><ArrowLeft size={16} aria-hidden />Investments</a>
      <div className="stack">
        <Issues issues={book.issues.filter((i) => !accountId || i.accountId === accountId)} data={data} onOpen={setOpen} />
        <Duplicates data={data} accountId={accountId} />
        <section className="card" aria-label="Activity">
          <div className="inv-filters">
            <h2 className="card-title">Activity</h2>
            <span className="text-3">{plural(rows.length, 'entry', 'entries')}</span>
            <span className="grow" />
            <Select label="Account" hideLabel value={accountId ?? ''} onChange={(v) => setQuery({ account: v || null })} options={[{ value: '', label: 'All accounts' }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]} />
            <Select label="Type" hideLabel searchable={false} value={kind ?? ''} onChange={(v) => setQuery({ kind: v || null })} options={[{ value: '', label: 'All types' }, ...present.map((k) => ({ value: k, label: KINDS[k].label }))]} />
            <Button size="sm" icon={<Plus size={16} />} disabled={!accounts.length} onClick={() => setOpen('new')}>Add activity</Button>
          </div>
          {rows.length ? <ActivityRows rows={rows} data={data} onOpen={setOpen} key={`${accountId} ${kind} ${range.start}`} /> : (
            <EmptyState compact icon={<ListOrdered size={20} />} title={everything.length ? 'Nothing in this period' : 'No activity yet'}>
              {everything.length ? 'Pick a longer date range or another type.' : 'Purchases, sales, dividends, contributions and company events show up here.'}
            </EmptyState>
          )}
        </section>
      </div>
      {open && <ActivityDialog original={open === 'new' ? undefined : open.trade ?? open.activity} accountId={accountId} onClose={() => setOpen(null)} />}
    </div>
  )
}
