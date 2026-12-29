import { ArrowRight, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { fmtDate } from '@/core/dates'
import { plural } from '@/core/text'
import { Badge, Button, EmptyState, Money, Segmented } from '@/ui'
import { patchJob, planJob, readJob, removeJob, type Job } from './flow'
import { FORMAT_LABEL, ROW_KINDS, rowsOf, type RowKind } from './logic'
import { described, FileGlyph, Line, Notes, Notice, WindowList } from './parts'
import { Found, foundText } from './Start'

export const KIND_TABS: Record<RowKind, string> = { transaction: 'Transactions', activity: 'Investment activity', holding: 'Holdings', balance: 'Balances', retirement: 'Plan details' }

export function Preview({ job }: { job: Job }) {
  const batch = job.batch!
  const found = useMemo(() => ROW_KINDS.filter((k) => rowsOf(batch, k).length), [batch])
  const [picked, setKind] = useState<RowKind | null>(null)
  const [only, setOnly] = useState<'all' | 'warnings'>('all')
  const kind = picked && found.includes(picked) ? picked : found[0]
  const all = useMemo(() => (kind ? rowsOf(batch, kind).map((row) => ({ row, d: described(kind, row) })) : []), [batch, kind])
  const flagged = useMemo(() => all.filter((r) => r.row.warnings?.length || r.row.confidence !== undefined), [all])
  const rows = only === 'warnings' && flagged.length ? flagged : all
  const names = useMemo(() => new Map(batch.accounts.map((a) => [a.externalId, a.name])), [batch])
  const sums = useMemo(() => batch.transactions.reduce((s, t) => (t.amount > 0 ? { ...s, into: s.into + t.amount } : { ...s, out: s.out - t.amount }), { into: 0, out: 0 }), [batch])
  const dates = useMemo(() => all.reduce<[string, string] | null>((m, { d }) => (m ? [d.date < m[0] ? d.date : m[0], d.date > m[1] ? d.date : m[1]] : [d.date, d.date]), null), [all])
  const askOrder = job.inspection?.format.value === 'qif' && !job.read.dateOrder && job.inspection.issues.some((i) => i.code === 'date-order')
  const total = found.reduce((n, k) => n + rowsOf(batch, k).length, 0)
  const order = (dateOrder: 'mdy' | 'dmy') => { patchJob(job.id, (j) => ({ read: { ...j.read, dateOrder } })); void readJob(job.id) }

  return (
    <section className="card im-card">
      <header className="im-head">
        <FileGlyph name={job.name} />
        <div className="grow"><h2 className="section-title truncate">{job.name}</h2><p className="text-2 truncate">{foundText(job)}</p></div>
        {job.inspection && <Badge>{FORMAT_LABEL[job.inspection.format.value]}</Badge>}
      </header>
      <div className="im-body">
        {job.error && <Notice tone="error"><p>{job.error}</p></Notice>}
        <Found job={job} />
        {job.inspection?.preset && <Notice><p>The columns fit a {job.inspection.preset.name} layout described by its users. It is not verified, so please compare a few rows with the original.</p></Notice>}
        {askOrder && (
          <Notice tone="warning" title="Which comes first in the dates?">
            <div className="row-wrap im-gap"><Button size="sm" onClick={() => order('mdy')}>Month first</Button><Button size="sm" onClick={() => order('dmy')}>Day first</Button></div>
          </Notice>
        )}
        <Notes list={batch.warnings} />
        {total > 0 && kind ? (
          <>
            <div className="im-toolbar">
              {found.length > 1
                ? <Segmented label="Kind of record" size="sm" value={kind} onChange={(k) => { setKind(k); setOnly('all') }} options={found.map((k) => ({ value: k, label: `${KIND_TABS[k]} ${rowsOf(batch, k).length.toLocaleString('en-US')}` }))} />
                : <span className="strong">{plural(all.length, 'row')}</span>}
              {dates && <span className="text-2">{fmtDate(dates[0])}{dates[1] !== dates[0] && ` to ${fmtDate(dates[1])}`}</span>}
              {kind === 'transaction' && <span className="text-2">In <Money value={sums.into} className="strong" />, out <Money value={sums.out} className="strong" /></span>}
              <span className="grow" />
              {flagged.length > 0 && flagged.length < all.length && <Segmented label="Rows shown" size="sm" value={only} onChange={setOnly} options={[{ value: 'all', label: 'All' }, { value: 'warnings', label: `With notes ${flagged.length.toLocaleString('en-US')}` }]} />}
            </div>
            <WindowList
              key={kind + only} rows={rows} height={56} tall={62} label="Rows found in the file" keyOf={(_, i) => String(i)}
              render={({ row, d }) => (
                <Line
                  d={d} sub={[row.warnings?.[0], ...d.detail, batch.accounts.length > 1 ? names.get(row.account ?? '') : ''].filter(Boolean).join(' · ')}
                  badge={row.confidence !== undefined ? <Badge tone="warning">Check later</Badge> : row.warnings?.length ? <span className="text-warning" title={row.warnings.join(' ')}><TriangleAlert size={16} aria-label="Has a note" /></span> : undefined}
                />
              )}
            />
          </>
        ) : <EmptyState compact title="No records were found">{job.inspection?.mapping ? 'Go back to the columns and check what each one holds.' : 'The file could be read, but it holds nothing that can be imported.'}</EmptyState>}
        <Unread errors={batch.errors} />
      </div>
      <footer className="im-foot">
        {job.inspection?.mapping ? <Button variant="ghost" onClick={() => patchJob(job.id, { stage: 'mapping' })}>Change columns</Button> : <Button variant="ghost" onClick={() => removeJob(job.id)}>Leave this file out</Button>}
        <span className="grow" />
        <Button variant="primary" disabled={(!total && !batch.errors.length) || askOrder} icon={<ArrowRight size={17} aria-hidden />} onClick={() => void planJob(job.id)}>Looks right</Button>
      </footer>
    </section>
  )
}

export function Unread({ errors }: { errors: { message: string; location?: { row?: number; page?: number } }[] }) {
  if (!errors.length) return null
  return (
    <details className="im-found">
      <summary>{plural(errors.length, 'row')} could not be read and will be left out</summary>
      <ul className="im-errors">
        {errors.slice(0, 200).map((e, i) => <li key={i}>{e.location?.page ? `Page ${e.location.page}: ` : e.location?.row ? `Line ${e.location.row}: ` : ''}{e.message}</li>)}
        {errors.length > 200 && <li>And {(errors.length - 200).toLocaleString('en-US')} more. The import history keeps all of them.</li>}
      </ul>
    </details>
  )
}
