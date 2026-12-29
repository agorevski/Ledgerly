import { ArrowLeft, FileUp, History as Clock, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { href, navigate, useLedgerData } from '@/app'
import { fmtDate, fromDate } from '@/core/dates'
import { useLedger } from '@/core/store'
import type { ImportBatch, SourceRecord } from '@/core/types'
import type { FileFormat } from '@/integrations/formats'
import { applyRollback, auditTrail, batchRecords, MANUAL, previewRollback, type ImportAudit, type KeepReason, type RollbackDecision, type RollbackPlan } from '@/integrations/pipeline'
import { Badge, Button, Checkbox, Dialog, EmptyState, Segmented, Select, toast, usePrivacy, type Tone } from '@/ui'
import { FORMAT_LABEL, type SourceRow } from './logic'
import { described, Facts, FileGlyph, Line, Notes, Notice, Original, plural, WindowList } from './parts'
import { Differences, Outcome } from './Report'

const when = (at: number) => `${fmtDate(fromDate(new Date(at)))}, ${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(at)}`
const STATUS: Record<ImportBatch['status'], [string, Tone] | null> = { applied: null, 'rolled-back': ['Undone', 'neutral'], 'partly-rolled-back': ['Partly undone', 'warning'] }
const useSourceName = () => {
  const connections = useLedger((s) => s.connections)
  return (b: ImportBatch) => b.fileName ?? (b.connectionId === MANUAL ? 'Rows from review' : connections.find((c) => c.id === b.connectionId)?.name ?? 'Removed connection')
}
const formatName = (b: ImportBatch) => (b.kind === 'sync' ? 'Sync' : b.format ? FORMAT_LABEL[b.format as FileFormat] ?? b.format : 'File')

export function HistoryList() {
  const { importBatches, accounts } = useLedgerData()
  const nameOf = useSourceName()
  const rows = useMemo(() => [...importBatches].sort((a, b) => b.createdAt - a.createdAt), [importBatches])
  if (!rows.length) return <section className="card"><EmptyState icon={<Clock size={22} />} title="No imports yet" action={<Button variant="primary" icon={<FileUp size={16} />} onClick={() => navigate(href('import'))}>Import files</Button>}>Every import is listed here with its original rows, and can be undone.</EmptyState></section>
  return (
    <section className="card" aria-label="Past imports">
      <WindowList
        rows={rows} height={74} tall={86} label="Past imports" keyOf={(b) => b.id} className="im-history"
        render={(b) => {
          const status = STATUS[b.status]
          const c = b.counts
          return (
            <a className="im-line" href={href('import', ['history', b.id])}>
              <FileGlyph name={b.fileName ?? ''} />
              <span className="grow im-line-main">
                <span className="truncate strong">{nameOf(b)}</span>
                <span className="hint truncate">{[when(b.createdAt), b.accountIds.map((id) => accounts.find((a) => a.id === id)?.name).filter(Boolean).slice(0, 3).join(', ')].filter(Boolean).join(' · ')}</span>
                <span className="hint truncate">{[`${c.created.toLocaleString('en-US')} added`, c.updated && `${c.updated.toLocaleString('en-US')} updated`, c.duplicates && `${c.duplicates.toLocaleString('en-US')} already here`, c.review && `${c.review.toLocaleString('en-US')} kept for review`, c.rejected && `${c.rejected.toLocaleString('en-US')} left out`].filter(Boolean).join(', ')}</span>
              </span>
              {status ? <Badge tone={status[1]}>{status[0]}</Badge> : <Badge>{formatName(b)}</Badge>}
            </a>
          )
        }}
      />
    </section>
  )
}

const OUTCOMES: Record<SourceRecord['outcome'], [string, Tone]> = {
  created: ['Added', 'positive'], updated: ['Updated', 'info'], matched: ['Matched', 'info'], duplicate: ['Already here', 'neutral'], review: ['Waiting for review', 'warning'], rejected: ['Left out', 'negative'], removed: ['Removed', 'neutral'],
}

/** What a stored record says, whatever became of it. */
const summary = (r: SourceRecord): { title: string; date?: string; row?: SourceRow } => {
  const applied = r.applied as { row?: { payee?: string; description?: string; date?: string; kind?: string }; item?: SourceRow } | undefined
  if (applied?.item && typeof applied.item === 'object') { const d = described(r.kind, applied.item); return { title: d.title, date: d.date } }
  const day = applied?.row?.date ?? /\|(\d{4}-\d\d-\d\d)\|/.exec(r.fingerprint)?.[1]
  const o = r.original
  const words = o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o as Record<string, unknown>).filter(([k, v]) => typeof v === 'string' && /desc|payee|name|memo|symbol|action|merchant|security|text/i.test(k) && v).map(([, v]) => v as string).slice(0, 2).join(' · ') : typeof o === 'string' ? o : ''
  return { title: applied?.row?.payee || words || applied?.row?.description || { transaction: 'Transaction', activity: 'Investment activity', balance: 'Balance', holding: 'Holding', retirement: 'Plan details' }[r.kind], date: day }
}

export function BatchDetail({ id }: { id: string }) {
  const batch = useLedger((s) => s.importBatches.find((b) => b.id === id))
  const accounts = useLedger((s) => s.accounts)
  const nameOf = useSourceName()
  const [records, setRecords] = useState<SourceRecord[] | null>(null)
  const [audit, setAudit] = useState<{ at: number; action: string; detail?: unknown }[]>([])
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<SourceRecord['outcome'] | ''>('')
  const [open, setOpen] = useState<SourceRecord | null>(null)
  const [undoing, setUndoing] = useState(false)
  useEffect(() => {
    let gone = false
    Promise.all([batchRecords(id), auditTrail(id)]).then(([r, a]) => {
      if (gone) return
      setRecords(r.sort((x, y) => (x.location?.page ?? 0) - (y.location?.page ?? 0) || (x.location?.row ?? 0) - (y.location?.row ?? 0)))
      setAudit(a)
    }, () => { if (!gone) setFailed(true) })
    return () => { gone = true }
    // A rollback changes the status, and with it the records.
  }, [id, batch?.status])
  const counts = useMemo(() => { const m = new Map<string, number>(); for (const r of records ?? []) m.set(r.outcome, (m.get(r.outcome) ?? 0) + 1); return m }, [records])
  const back = <a className="btn btn-ghost btn-md im-back" href={href('import', ['history'])}><ArrowLeft size={17} aria-hidden /><span>All imports</span></a>
  if (!batch) return <>{back}<section className="card"><EmptyState title="This import is not in the history">It may belong to another ledger, or a backup from before it was restored.</EmptyState></section></>
  const shown = filter ? records?.filter((r) => r.outcome === filter) : records
  const report = (audit.find((a) => a.action === 'import.applied')?.detail as ImportAudit | undefined)?.report
  const status = STATUS[batch.status]
  const hidden = batch.counts.duplicates - (counts.get('duplicate') ?? 0) - (counts.get('matched') ?? 0)
  return (
    <>
      {back}
      <section className="card im-card">
        <header className="im-head">
          <FileGlyph name={batch.fileName ?? ''} />
          <div className="grow"><h2 className="section-title truncate" title={nameOf(batch)}>{nameOf(batch)}</h2><p className="text-2">{when(batch.createdAt)}</p></div>
          {status && <Badge tone={status[1]}>{status[0]}</Badge>}
          {batch.status !== 'rolled-back' && <Button icon={<Undo2 size={16} aria-hidden />} onClick={() => setUndoing(true)}>Undo import</Button>}
        </header>
        <div className="im-body">
          <Outcome report={report ?? { counts: batch.counts, matched: 0, declined: 0 }} />
          <Facts items={[
            ['Source', formatName(batch)], ['Accounts', batch.accountIds.map((a) => accounts.find((x) => x.id === a)?.name).filter(Boolean).join(', ') || 'None'],
            !!batch.fileHash && ['File fingerprint', <span key="h" className="im-hash" title={batch.fileHash}>{batch.fileHash.slice(0, 16)}…</span>],
          ]} />
          {report && <Differences report={{ conflicts: report.conflicts, quantities: [] }} />}
          <Notes tone="info" list={batch.warnings} />
          {audit.filter((a) => a.action === 'import.rolled-back').map((a) => { const d = a.detail as { removed: number; restored: number; kept: unknown[] }; return <Notice key={a.at}><p>Undone on {when(a.at)}: {d.removed} removed, {d.restored} put back, {d.kept.length} kept.</p></Notice> })}
          {failed ? <Notice tone="error"><p>The rows of this import could not be read. Reload the page and try again.</p></Notice> : !records ? <p className="text-2" role="status">Loading the rows</p> : (
            <>
              <div className="im-toolbar">
                <h3 className="grow">Rows</h3>
                <Select className="im-filter" label="Show" hideLabel value={filter} onChange={setFilter} options={[{ value: '', label: `All rows, ${records.length.toLocaleString('en-US')}` }, ...(Object.keys(OUTCOMES) as SourceRecord['outcome'][]).filter((o) => counts.get(o)).map((o) => ({ value: o, label: `${OUTCOMES[o][0]}, ${counts.get(o)!.toLocaleString('en-US')}` }))]} />
              </div>
              {hidden > 0 && <p className="hint">{plural(hidden, 'row')} matched an earlier import exactly, so {hidden === 1 ? 'it was' : 'they were'} not stored a second time.</p>}
              {shown!.length > 0 && (
                <WindowList
                  key={filter} rows={shown!} height={56} tall={62} label="Rows of this import" keyOf={(r) => r.id}
                  render={(r) => {
                    const s = summary(r)
                    const [text, tone] = OUTCOMES[r.outcome]
                    const at = r.location?.page ? `Page ${r.location.page}` : r.location?.row ? `Line ${r.location.row}` : ''
                    return (
                      <button type="button" className="im-line" onClick={() => setOpen(r)}>
                        <span className="im-line-date num">{at}</span>
                        <span className="grow im-line-main"><span className="truncate strong">{s.title}</span><span className="hint truncate">{[s.date && fmtDate(s.date), r.message].filter(Boolean).join(' · ')}</span></span>
                        <Badge tone={tone}>{text}</Badge>
                      </button>
                    )
                  }}
                />
              )}
            </>
          )}
        </div>
      </section>
      {open && <RecordDialog record={open} onClose={() => setOpen(null)} />}
      {undoing && <Rollback batch={batch} name={nameOf(batch)} onClose={() => setUndoing(false)} />}
    </>
  )
}

function RecordDialog({ record: r, onClose }: { record: SourceRecord; onClose: () => void }) {
  const data = useLedgerData()
  const hidden = usePrivacy()
  const [text] = OUTCOMES[r.outcome]
  const t = data.transactions.find((x) => x.id === r.targetId)
  const a = data.activities.find((x) => x.id === r.targetId)
  const h = data.holdings.find((x) => x.id === r.targetId)
  const from = data.sourceAccounts.find((s) => s.id === r.sourceAccountId)
  const gone = r.targetId && !t && !a && !h && (r.kind === 'transaction' || r.kind === 'activity')
  return (
    <Dialog
      open onClose={onClose} title={summary(r).title} description={r.message} size="lg"
      footer={<>{t && <a className="btn btn-ghost btn-md" href={href('transactions', [], { q: t.payee, from: t.date, to: t.date, account: t.accountId })}>Find it in transactions</a>}{(a?.holdingId || h) && <a className="btn btn-ghost btn-md" href={href('investments', a?.holdingId ?? h!.id)}>Open the holding</a>}<span className="grow" /><Button variant="primary" onClick={onClose}>Close</Button></>}
    >
      <div className="stack-sm">
        <Facts items={[['Result', text], !!from && ['Source account', from.name], ['Place', r.location?.page ? `Page ${r.location.page}` : r.location?.row ? `Line ${r.location.row}` : 'Not known'], !!r.externalId && ['Reference', r.externalId]]} />
        {t && <Line d={{ date: t.date, title: t.payee || 'Transaction', detail: [t.type === 'transfer' ? 'Transfer' : data.categories.find((c) => c.id === t.categoryId)?.name ?? 'No category'], amount: t.type === 'expense' ? -t.amount : t.amount }} />}
        {gone && <p className="hint">The entry this became was deleted or joined with another since.</p>}
        <h3>Original values</h3>
        <Original value={r.original} hidden={hidden} />
      </div>
    </Dialog>
  )
}

const WHY: Record<KeepReason, string> = {
  edited: 'You changed it', reconciled: 'It is reconciled', 'other-source': 'Another import or connection also has it', 'maybe-other': 'A later import may also have it', 'in-use': 'Something else uses it', 'changed-since': 'It changed again since',
}
const TABLE: Partial<Record<string, string>> = { transactions: 'Transaction', activities: 'Investment activity', accounts: 'Account', holdings: 'Holding', balanceSnapshots: 'Balance', retirementDetails: 'Plan details' }

function Rollback({ batch, name, onClose }: { batch: ImportBatch; name: string; onClose: () => void }) {
  const [decisions, setDecisions] = useState<Record<string, RollbackDecision>>({})
  const [plan, setPlan] = useState<RollbackPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<'preview' | 'saving' | 'done'>('preview')
  useEffect(() => {
    if (state !== 'preview') return
    let gone = false
    previewRollback(batch.id, decisions).then((p) => { if (!gone) { setPlan(p); setError(null) } }, (e: Error) => { if (!gone) setError(e.message) })
    return () => { gone = true }
  }, [batch.id, decisions, state])
  const apply = async () => {
    setState('saving')
    try { setPlan(await applyRollback(batch.id, decisions)); setState('done') } catch (e) { setError((e as Error).message); setState('preview') }
  }
  const asked = plan?.items.filter((i) => i.reasons.length) ?? []
  const free = asked.filter((i) => !(i.reasons.length === 1 && i.reasons[0] === 'in-use' && i.table !== 'activities'))
  if (state === 'done' && plan) {
    return (
      <Dialog open onClose={onClose} title="Import undone" footer={<Button variant="primary" onClick={() => { onClose(); toast({ message: 'The import stays in the history for reference', tone: 'info' }) }}>Close</Button>}>
        <div className="stack-sm" role="status">
          <Facts items={[['Removed', plan.removed.toLocaleString('en-US')], ['Put back as before', plan.restored.toLocaleString('en-US')], ['Kept', plan.kept.toLocaleString('en-US')]]} />
          <Notes list={plan.warnings} />
          <p className="text-2">You can import the same file again at any time.</p>
        </div>
      </Dialog>
    )
  }
  const list = (items: RollbackPlan['items'], act?: (i: RollbackPlan['items'][number]) => ReactNode) => (
    <WindowList
      rows={items} height={56} tall={62} label="Entries" keyOf={(i) => i.table + i.id}
      render={(i) => <div className="im-line"><span className="grow im-line-main"><span className="truncate strong">{i.label}</span><span className="hint truncate">{[TABLE[i.table] ?? 'Record', { created: 'was added', changed: 'was changed', removed: 'was removed' }[i.did], i.reasons.map((r) => WHY[r]).join('. ')].filter(Boolean).join(' · ')}</span></span>{act?.(i)}</div>}
    />
  )
  return (
    <Dialog
      open onClose={() => { if (state !== 'saving') onClose() }} title="Undo this import?" description={name} size="lg"
      footer={<><Button disabled={state === 'saving'} onClick={onClose}>Cancel</Button><Button variant="danger" disabled={!plan || state === 'saving'} onClick={() => void apply()}>{state === 'saving' ? 'Undoing' : 'Undo import'}</Button></>}
    >
      <div className="stack-sm">
        {error && <Notice tone="error"><p>{error}</p></Notice>}
        {!plan && !error && <p className="text-2" role="status">Working out what would change</p>}
        {plan && (
          <>
            <Facts items={[['Will be removed', plan.removed.toLocaleString('en-US')], ['Will be put back as before', plan.restored.toLocaleString('en-US')], ['Will be kept', plan.kept.toLocaleString('en-US')]]} />
            {asked.length > 0 && (
              <>
                <h3>These were used or changed after the import</h3>
                <p className="hint">They are kept unless you choose otherwise. Your changes to an entry are lost if you remove it.</p>
                {free.length > 1 && <Checkbox checked={free.every((i) => i.decision === 'undo')} indeterminate={free.some((i) => i.decision === 'undo')} label="Undo all of these as well" onChange={(v) => setDecisions(v ? Object.fromEntries(free.map((i) => [i.id, 'undo' as const])) : {})} />}
                {list(asked, (i) => free.includes(i)
                  ? <Segmented size="sm" label={`What to do with ${i.label}`} value={decisions[i.id] ?? i.decision} onChange={(v) => setDecisions((d) => ({ ...d, [i.id]: v }))} options={[{ value: 'keep', label: 'Keep' }, { value: 'undo', label: i.did === 'created' ? 'Remove' : 'Put back' }]} />
                  : <Badge>Kept</Badge>)}
              </>
            )}
            {plan.items.length > asked.length && <details className="im-found"><summary>{plural(plan.items.length - asked.length, 'entry', 'entries')} that can be undone safely</summary>{list(plan.items.filter((i) => !i.reasons.length))}</details>}
            <Notes list={plan.warnings} />
          </>
        )}
      </div>
    </Dialog>
  )
}
