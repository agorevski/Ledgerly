import { ArrowRight, Check, FileUp, RotateCcw, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { plural } from '@/core/text'
import { href, navigate } from '@/app'
import { PRESETS, presetById } from '@/integrations/formats'
import { Badge, Button, IconButton, ProgressBar, Select, TextField } from '@/ui'
import { addFiles, forgetLayout, nextJob, openJob, removeJob, reset, retryJob, patchJob, readJob, cancelJob, useFlow, type Job } from './flow'
import { ACCEPT, FORMAT_LABEL } from './logic'
import { FileGlyph, Notice } from './parts'
import type { DataCategory } from '@/integrations/formats'

export const CATEGORY_LABEL: Record<DataCategory, string> = {
  transactions: 'Bank or card transactions', activity: 'Investment activity', holdings: 'Holdings', balances: 'Balances', retirement: 'Retirement plan data',
}
const GROUPS: Record<string, string> = { brokerage: 'Investments', retirement: 'Investments', bank: 'Banks and cards', card: 'Banks and cards', other: 'Any other file' }
const RANK = ['Banks and cards', 'Investments', 'Any other file']

export function Start() {
  const presetId = useFlow((s) => s.presetId)
  const preset = presetById(presetId ?? undefined)
  return (
    <section className="card card-pad im-start">
      <div className="im-start-head">
        <h2 className="section-title">Add bank, card and investment files</h2>
        <p className="text-2">Files are read on this device and never uploaded. Nothing is saved until you have checked it.</p>
      </div>
      <Select
        className="im-preset" label="Where are the files from?" value={presetId ?? ''} searchable
        options={[
          { value: '', label: 'Detect it for me' },
          ...[...PRESETS].sort((a, b) => RANK.indexOf(GROUPS[a.kind]) - RANK.indexOf(GROUPS[b.kind])).map((p) => ({ value: p.id, label: p.name, group: GROUPS[p.kind] })),
        ]}
        onChange={(v) => useFlow.setState({ presetId: v || null })}
        hint={!preset || preset.kind === 'other' ? 'Optional. The file itself usually says enough.'
          : preset.evidence === 'community' ? `Ledgerly knows a ${preset.name} column layout that its users have described publicly. It has not been checked against a real export, so look over the preview.`
            : `Ledgerly has no layout for ${preset.name}. It works out the columns from their titles, and you can correct them.`}
      />
      <Drop />
      <p className="hint im-formats">CSV, Excel, OFX, QFX, QIF, JSON and PDF statements, including scans. Several files at once are fine.</p>
    </section>
  )
}

function Drop({ small }: { small?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <>
      <button
        type="button" className={`im-drop ${over ? 'is-over' : ''} ${small ? 'is-small' : ''}`} onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void addFiles([...e.dataTransfer.files]) }}
      >
        <FileUp size={small ? 18 : 28} strokeWidth={1.6} aria-hidden />
        <span className="strong">{small ? 'Add more files' : 'Choose files, or drop them here'}</span>
      </button>
      <input ref={input} type="file" hidden multiple accept={ACCEPT} aria-label="Files to import" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(list) }} />
    </>
  )
}

export const foundText = (job: Job): string => {
  const i = job.inspection
  if (!i) return ''
  if (i.format.value === 'pdf') return 'PDF statement'
  const contains = i.contains.length ? i.contains : i.category ? [i.category.value] : []
  return [i.institution?.value.name, contains.map((c, n) => (n ? CATEGORY_LABEL[c].toLowerCase() : CATEGORY_LABEL[c])).join(', ')].filter(Boolean).join(' · ')
}

/** What was found in a file, and why. */
export function Found({ job }: { job: Job }) {
  const i = job.inspection
  if (!i) return null
  const sure = (c: number) => (c >= 0.9 ? null : <Badge tone="warning">{c >= 0.6 ? 'Probably' : 'A guess'}</Badge>)
  return (
    <details className="im-found">
      <summary>How this file was recognised</summary>
      <dl>
        <div><dt>File type</dt><dd><b>{FORMAT_LABEL[i.format.value]}</b> {sure(i.format.confidence)}<span className="hint">{i.format.reason}</span></dd></div>
        <div><dt>Institution</dt><dd>{i.institution ? <><b>{i.institution.value.name}</b> {sure(i.institution.confidence)}<span className="hint">{i.institution.reason}</span></> : <><b>Not recognised</b><span className="hint">Neither the file nor its name mentions one. This changes nothing about the import.</span></>}</dd></div>
        {i.category && <div><dt>Contents</dt><dd><b>{i.contains.map((c) => CATEGORY_LABEL[c]).join(', ') || CATEGORY_LABEL[i.category.value]}</b> {sure(i.category.confidence)}<span className="hint">{i.category.reason}</span></dd></div>}
        {i.template && <div><dt>Layout</dt><dd><b>{i.template.name}</b><span className="hint">Saved when you imported a file like this before. <button type="button" className="link" onClick={() => void forgetLayout(job.id)}>Forget it</button></span></dd></div>}
        {i.preset && <div><dt>Layout</dt><dd><b>{i.preset.name}</b> <Badge>Not verified</Badge><span className="hint">This layout comes from public descriptions by its users, not from a real export. Check the preview.</span></dd></div>}
      </dl>
    </details>
  )
}

/** Several files, or one that could not be read. */
export function FileList() {
  const { jobs, note } = useFlow()
  const busy = jobs.some((j) => j.stage === 'inspecting' || j.stage === 'queued')
  const next = nextJob()
  const left = jobs.filter((j) => j.stage === 'found').length
  return (
    <section className="card im-card">
      <header className="im-head">
        <div className="grow"><h2 className="section-title">{busy ? 'Looking at your files' : plural(jobs.length, 'file')}</h2><p className="text-2">{busy ? 'This takes a moment.' : 'They are checked one after another, so that transfers between accounts are found.'}</p></div>
        <Button variant="ghost" onClick={reset}>Start over</Button>
      </header>
      <div className="im-body">
        {note && <Notice tone="warning"><p>{note}</p></Notice>}
        <ul className="im-files">
          {jobs.map((j) => (
            <li key={j.id}>
              <FileGlyph name={j.name} />
              <div className="grow">
                <p className="strong truncate" title={j.name}>{j.name}</p>
                <p className={`hint ${j.stage === 'failed' ? 'text-negative' : ''}`}>{j.stage === 'failed' ? j.error : j.stage === 'done' ? 'Finished' : j.inspection ? foundText(j) : 'Waiting'}</p>
                {j.stage !== 'failed' && j.stage !== 'done' && j.inspection && <Found job={j} />}
              </div>
              {j.stage === 'done' ? <Badge tone="positive" icon={<Check size={14} />}>Done</Badge> : j.inspection && <Badge>{FORMAT_LABEL[j.inspection.format.value]}</Badge>}
              {j.stage === 'failed' && j.bytes && !/same file/.test(j.error ?? '') && <IconButton size="sm" label={`Try ${j.name} again`} icon={<RotateCcw size={16} />} onClick={() => void retryJob(j.id)} />}
              {j.stage !== 'done' && <IconButton size="sm" label={`Remove ${j.name}`} icon={<X size={16} />} onClick={() => removeJob(j.id)} />}
            </li>
          ))}
        </ul>
        <Drop small />
      </div>
      <footer className="im-foot">
        <span className="grow" />
        {!busy && !next ? (jobs.some((j) => j.stage === 'done') && <Button variant="primary" onClick={() => { reset(); navigate(href('transactions')) }}>Done</Button>) : <Button variant="primary" disabled={busy || !next} icon={<ArrowRight size={17} aria-hidden />} onClick={() => next && openJob(next.id)}>{left > 1 ? 'Check the first file' : 'Continue'}</Button>}
      </footer>
    </section>
  )
}

export function Working({ job, title }: { job: Job; title: string }) {
  const p = job.progress
  return (
    <section className="card card-pad im-working" role="status">
      <h2 className="section-title">{title}</h2>
      <p className="text-2">{p?.text ?? 'One moment'}</p>
      <ProgressBar value={p?.ratio ?? 0.04} label={title} size="lg" valueText={p?.text} />
      <Button onClick={() => cancelJob(job.id)}>Cancel</Button>
    </section>
  )
}

export function Password({ job }: { job: Job }) {
  const [value, setValue] = useState('')
  return (
    <section className="card card-pad im-working">
      <h2 className="section-title">This PDF needs a password</h2>
      <p className="text-2">Banks often use part of an account number or a date of birth. The password is used only to open {job.name} and is not stored.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (value) { patchJob(job.id, { password: value }); void readJob(job.id) } }}>
        <TextField label="Password" type="password" value={value} onChange={setValue} error={job.error} autoFocus autoComplete="off" />
        <div className="row"><Button onClick={() => removeJob(job.id)}>Leave this file out</Button><Button type="submit" variant="primary" disabled={!value}>Open</Button></div>
      </form>
    </section>
  )
}

export function Failed({ job }: { job: Job }) {
  return (
    <section className="card card-pad im-working">
      <h2 className="section-title">{job.name} could not be read</h2>
      <p className="text-2" role="alert">{job.error}</p>
      <p className="hint">Nothing was saved. Most banks also offer the same data in another format, such as CSV or OFX.</p>
      <div className="row-wrap"><Button onClick={() => removeJob(job.id)}>Choose another file</Button>{job.bytes && <Button variant="primary" onClick={() => void retryJob(job.id)}>Try again</Button>}</div>
    </section>
  )
}
