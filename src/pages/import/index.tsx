import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { href, usePageTitle, useRoute } from '@/app'
import { useLedger } from '@/core/store'
import { heldRows } from '@/integrations/pipeline'
import { Button, confirm } from '@/ui'
import { Accounts } from './Accounts'
import { Check } from './Check'
import { Corrections } from './Corrections'
import { removeJob, useFlow, type Job, type Stage } from './flow'
import { BatchDetail, HistoryList } from './History'
import './import.css'
import { Mapping } from './Mapping'
import { Preview } from './Preview'
import { Report } from './Report'
import { Failed, FileList, Password, Start, Working } from './Start'
import { Signs } from './SignsStep'
import { Statement } from './Statement'
import { Waiting } from './Waiting'
import '../transactions/transactions.css'

export default function ImportPage() {
  const { path, query } = useRoute()
  const batches = useLedger((s) => s.importBatches)
  const [waiting, setWaiting] = useState(0)
  useEffect(() => {
    let gone = false
    heldRows().then((r) => { if (!gone) setWaiting(r.length) }, () => undefined)
    return () => { gone = true }
  }, [batches])
  const view = path[0] === 'history' ? 'history' : path[0] === 'review' ? 'review' : 'files'
  usePageTitle(view === 'history' ? 'Import history' : view === 'review' ? 'Waiting for review' : null)
  return (
    <div className="page im-page-root">
      <nav className="im-nav" aria-label="Import">
        <a href={href('import')} aria-current={view === 'files' ? 'page' : undefined}>Import files</a>
        {(waiting > 0 || view === 'review') && <a href={href('import', ['review'])} aria-current={view === 'review' ? 'page' : undefined}>Waiting for review{waiting > 0 && ` (${waiting.toLocaleString('en-US')})`}</a>}
        <a href={href('import', ['history'])} aria-current={view === 'history' ? 'page' : undefined}>History</a>
      </nav>
      {view === 'history' ? (path[1] ? <BatchDetail key={path[1]} id={path[1]} /> : <HistoryList />) : view === 'review' ? <Waiting connection={query.get('connection') ?? undefined} /> : <Wizard />}
    </div>
  )
}

const STEPS = ['File', 'Columns', 'Preview', 'Account', 'Check', 'Import', 'Review'] as const
const AT: Partial<Record<Stage, number>> = { inspecting: 0, queued: 0, found: 0, password: 0, reading: 0, mapping: 1, statement: 2, preview: 2, accounts: 3, signs: 3, checking: 4, check: 4, saving: 5, report: 5, review: 6 }

function Steps({ job }: { job: Job }) {
  const at = AT[job.stage] ?? 0
  // Steps with nothing to decide are not shown at all.
  const used = STEPS.map((name, i) => ({ name: i === 2 && job.statement ? 'Compare' : name, i })).filter(({ i }) => (i === 1 ? !!job.inspection?.mapping && (job.mapped || at === 1) : i === 3 ? at <= 3 || job.asked.length > 0 : job.origin === 'held' ? i > 2 : true))
  const n = used.findIndex((s) => s.i === at)
  return (
    <ol className="im-steps" aria-label="Steps">
      {used.map((s, k) => <li key={s.i} className={k < n ? 'is-done' : k === n ? 'is-now' : ''} aria-current={k === n ? 'step' : undefined}>{s.name}</li>)}
    </ol>
  )
}

function Wizard() {
  const { jobs, currentId } = useFlow()
  const job = jobs.find((j) => j.id === currentId)
  const top = useRef<HTMLDivElement>(null)
  const place = `${currentId}|${job?.stage}`
  const before = useRef(place)
  useEffect(() => {
    if (before.current === place) return
    before.current = place
    window.scrollTo(0, 0)
    top.current?.focus({ preventScroll: true })
  }, [place])
  const stop = async () => {
    if (!job) return
    if (await confirm({ title: `Stop importing ${job.name}?`, message: 'Nothing from this file has been saved.', confirmLabel: 'Stop', cancelLabel: 'Keep going' })) removeJob(job.id)
  }
  const saved = job && (job.stage === 'report' || job.stage === 'review' || job.stage === 'saving')
  const files = jobs.filter((j) => j.origin === 'file' && j.stage !== 'failed')
  return (
    <div ref={top} tabIndex={-1} className="im-wizard">
      {job && (
        <div className="im-bar">
          <Steps job={job} />
          <span className="grow" />
          {files.length > 1 && <span className="text-2">File {files.indexOf(job) + 1} of {files.length}</span>}
          {!saved && <Button size="sm" variant="ghost" icon={<X size={15} aria-hidden />} onClick={() => void stop()}>Stop</Button>}
        </div>
      )}
      {!jobs.length ? <Start /> : !job ? (jobs.length === 1 && (jobs[0].stage === 'inspecting' || jobs[0].stage === 'queued') ? <Working job={jobs[0]} title={`Looking at ${jobs[0].name}`} /> : <FileList />) : <Screen key={job.id + job.stage} job={job} />}
    </div>
  )
}

function Screen({ job }: { job: Job }) {
  switch (job.stage) {
    case 'mapping': return <Mapping job={job} />
    case 'reading': return <Working job={job} title={`Reading ${job.name}`} />
    case 'password': return <Password job={job} />
    case 'failed': return <Failed job={job} />
    case 'statement': return <Statement job={job} />
    case 'preview': return <Preview job={job} />
    case 'accounts': return <Accounts job={job} />
    case 'signs': return <Signs job={job} />
    case 'checking': return <Working job={job} title="Comparing with your ledger" />
    case 'check': return <Check job={job} />
    case 'saving': return <Working job={job} title={`Importing ${job.name}`} />
    case 'report': return <Report job={job} />
    case 'review': return <Corrections job={job} />
    default: return <FileList />
  }
}
