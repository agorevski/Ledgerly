import { ArrowRight, CircleCheckBig, ListChecks } from 'lucide-react'
import { href, navigate, useLedgerData } from '@/app'
import { fmtDate } from '@/core/dates'
import { useLedger } from '@/core/store'
import { plural } from '@/core/text'
import type { ImportReport } from '@/integrations/pipeline'
import { Button, Masked, useMoneyText } from '@/ui'
import { Balances } from './Check'
import { finishJob, nextJob, patchJob, useFlow, type Job } from './flow'
import { Facts, Notes, Notice } from './parts'
import { Unread } from './Preview'

const FIELD: Record<string, string> = { date: 'date', payee: 'name', amount: 'amount', type: 'direction', accountId: 'account', toAccountId: 'other account', notes: 'notes', status: 'status', cash: 'cash', quantity: 'shares', price: 'price', authorizedDate: 'purchase date', checkNumber: 'check number' }

export function Report({ job }: { job: Job }) {
  const r = job.report!
  const jobs = useFlow((s) => s.jobs)
  const next = nextJob(job.id)
  const uncategorised = useUncategorised(r)
  const records = r.transactionIds.length + r.activityIds.length
  return (
    <section className="card im-card">
      <div className="im-body im-report">
        <div className="im-report-head" role="status">
          <CircleCheckBig size={34} strokeWidth={1.6} aria-hidden />
          <h2>{r.counts.created || r.counts.updated ? `${plural(r.counts.created + r.counts.updated, 'row')} imported` : 'Nothing new was added'}</h2>
          <p className="text-2">{job.name}{jobs.length > 1 ? `, file ${jobs.indexOf(job) + 1} of ${jobs.length}` : ''}</p>
        </div>
        <Outcome report={r} />
        {r.reviewIds.length > 0 && <Notice title={`${plural(r.reviewIds.length, 'row')} kept for review`} action={<Button size="sm" onClick={() => { finishJob(job.id); navigate(href('import', ['review'])) }}>Review now</Button>}><p>They are not part of your balances until you decide.</p></Notice>}
        <Balances report={r} />
        <Differences report={r} />
        <Unread errors={r.rejected} />
        <Notes tone="info" list={r.warnings} />
      </div>
      <footer className="im-foot">
        {r.batchId && <Button variant="ghost" onClick={() => { finishJob(job.id); navigate(href('import', ['history', r.batchId!])) }}>Details and undo</Button>}
        <span className="grow" />
        {records > 0 && <Button icon={<ListChecks size={17} aria-hidden />} onClick={() => patchJob(job.id, { stage: 'review' })}>{uncategorised ? `Choose categories for ${uncategorised.toLocaleString('en-US')}` : 'Look through them'}</Button>}
        <Button variant="primary" icon={next && <ArrowRight size={17} aria-hidden />} onClick={() => finish(job)}>{next ? 'Next file' : 'Done'}</Button>
      </footer>
    </section>
  )
}
export const finish = (job: Job) => {
  const last = !nextJob(job.id)
  const r = job.report!
  finishJob(job.id)
  if (last) navigate(r.activityIds.length > r.transactionIds.length ? href('investments') : href('transactions'))
}

export const useUncategorised = (r: Pick<ImportReport, 'transactionIds'>) => {
  const transactions = useLedger((s) => s.transactions)
  const mine = new Set(r.transactionIds)
  return transactions.reduce((n, t) => n + Number(mine.has(t.id) && t.type !== 'transfer' && !t.categoryId && !t.splits?.length), 0)
}

export function Outcome({ report: r }: { report: Pick<ImportReport, 'counts' | 'matched' | 'declined'> & Partial<Pick<ImportReport, 'transfers' | 'possibleTransfers'>> }) {
  const n = (x: number) => x.toLocaleString('en-US')
  const c = r.counts
  return (
    <Facts items={[
      ['Rows in the file', n(c.processed)], ['Added', n(c.created)], c.updated > 0 && ['Updated', n(c.updated)], c.duplicates - r.matched > 0 && ['Already imported, skipped', n(c.duplicates - r.matched)],
      r.matched > 0 && ['Matched to entries you had', n(r.matched)], c.review > 0 && ['Kept for review', n(c.review)], r.declined > 0 && ['Left out by you', n(r.declined)], c.rejected - r.declined > 0 && ['Could not be read or used', n(c.rejected - r.declined)],
      c.removed > 0 && ['Removed', n(c.removed)], !!r.transfers && ['Joined as transfers', n(r.transfers)], !!r.possibleTransfers?.length && ['Possible transfers kept apart', n(r.possibleTransfers.length)],
    ]} />
  )
}

/** Where the file and the ledger do not say the same, and which one was kept. */
export function Differences({ report: r }: { report: Pick<ImportReport, 'conflicts' | 'quantities'> }) {
  const data = useLedgerData()
  const { money } = useMoneyText()
  if (!r.conflicts.length && !r.quantities.length) return null
  const show = (field: string, v: unknown) => v === undefined || v === null || v === '' ? 'nothing' : field === 'amount' || field === 'cash' ? money(v as number) : field === 'date' || field === 'authorizedDate' ? fmtDate(v as string) : /ccountId$/.test(field) ? data.accounts.find((a) => a.id === v)?.name ?? 'another account' : String(v)
  const name = (id: string) => data.transactions.find((t) => t.id === id)?.payee ?? data.activities.find((a) => a.id === id)?.description ?? 'An entry'
  return (
    <details className="im-found" open={r.conflicts.length + r.quantities.length < 6}>
      <summary>{plural(r.conflicts.length + r.quantities.length, 'difference')} between the file and your ledger</summary>
      <ul className="im-errors">
        {r.quantities.map((q) => { const h = data.holdings.find((x) => x.id === q.holdingId); return <li key={q.holdingId + q.date}><b>{h?.symbol || h?.name || 'A holding'}</b>: the file states {q.stated} shares for {fmtDate(q.date)}, and the recorded activity gives {q.calculated}. The activity was kept.</li> })}
        {r.conflicts.slice(0, 100).map((c, i) => <li key={i}><b>{name(c.targetId)}</b>: the {FIELD[c.field] ?? c.field} you have (<Masked>{show(c.field, c.yours)}</Masked>) was kept. The file says <Masked>{show(c.field, c.theirs)}</Masked>.</li>)}
      </ul>
    </details>
  )
}
