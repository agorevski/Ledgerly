import { create } from 'zustand'
import { del, newId, put, useLedger } from '@/core/store'
import type { ImportTemplate, Institution } from '@/core/types'
import { getProvider, type SourceBatch } from '@/integrations/core'
import { createTemplate, LIMITS, type ColumnMapping, type ImportError, type Inspection, type ReadOptions } from '@/integrations/formats'
import type { AmountSign } from '@/integrations/formats/signs'
import type { PdfProgress, PdfReview } from '@/integrations/pdf/types'
import {
  applyImport, MANUAL, planImport, planReview, type AccountChoice, type Decision, type Decisions, type ImportPlan, type ImportReport, type ImportSource,
} from '@/integrations/pipeline'
import type { ManualImportProvider } from '@/integrations/providers/manual'
import { dateOrderOf, isUnnamed, nameAccounts, needsMapping, settleStatement, type Fixes, type Mark } from './logic'
import { signDoubt, type SignQuestion } from './signs'

export type Stage =
  | 'queued' | 'inspecting' | 'failed' | 'found' | 'mapping' | 'reading' | 'password' | 'statement' | 'preview'
  | 'accounts' | 'signs' | 'checking' | 'check' | 'saving' | 'report' | 'review' | 'done'

export interface Job {
  id: string
  origin: 'file' | 'held'
  name: string
  size: number
  bytes?: Uint8Array
  hash?: string
  stage: Stage
  error?: string
  /** Shown on the check screen, for example when the ledger changed in the meantime. */
  notice?: string
  progress?: { text: string; ratio?: number }

  inspection?: Inspection
  read: ReadOptions
  /** Found by the first look at the file, before the user changed any column. */
  institution?: Pick<Institution, 'name' | 'kind'> & { presetId?: string }
  mapped: boolean
  /** The user has said which amounts are money in and which are money out. */
  signsKnown?: boolean
  /** The open question about that, for the account the user chose. */
  signs?: SignQuestion
  remember: boolean
  layoutName: string

  password?: string
  statement?: PdfReview
  marks: Record<string, Mark>
  fixes: Fixes

  /** As the reader returned it. */
  raw?: SourceBatch
  /** With the user's confirmations, before unnamed accounts are filed. */
  batch?: SourceBatch
  source?: ImportSource
  unnamed: string[]
  choices: Record<string, AccountChoice>
  /** The plan before accounts were chosen, for the account screen. */
  draft?: ImportPlan
  asked: string[]
  plan?: ImportPlan
  items: Record<string, Decision>
  openings: NonNullable<Decisions['openings']>
  report?: ImportReport
}

interface Flow { jobs: Job[]; currentId: string | null; presetId: string | null; note: string | null }
export const useFlow = create<Flow>(() => ({ jobs: [], currentId: null, presetId: null, note: null }))

export const jobById = (id: string) => useFlow.getState().jobs.find((j) => j.id === id)
export const patchJob = (id: string, patch: Partial<Job> | ((j: Job) => Partial<Job>)) =>
  useFlow.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...(typeof patch === 'function' ? patch(j) : patch) } : j)) }))

const MAX_FILES = 25
const newJob = (name: string, size: number, origin: Job['origin'] = 'file'): Job => ({
  id: newId(), origin, name, size, stage: 'queued', read: {}, mapped: false, remember: true, layoutName: '', marks: {}, fixes: {}, unnamed: [], choices: {}, asked: [], items: {}, openings: {},
})

/* Running work that can be cancelled */

const running = new Map<string, AbortController>()
export const cancelJob = (id: string) => running.get(id)?.abort()
const wasCancelled = (e: unknown) => (e as { code?: string })?.code === 'cancelled' || (e as Error)?.name === 'AbortError'
const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong while reading this file.')

/** One task per file. A newer one replaces the older, whose result is then ignored. */
const task = async (id: string, work: (signal: AbortSignal) => Promise<Partial<Job>>, onError: (e: unknown) => Partial<Job>, onCancel: Partial<Job>) => {
  running.get(id)?.abort()
  const stop = new AbortController()
  running.set(id, stop)
  let patch: Partial<Job>
  try { patch = await work(stop.signal) } catch (e) { patch = wasCancelled(e) || stop.signal.aborted ? onCancel : onError(e) }
  if (running.get(id) !== stop) return
  running.delete(id)
  patchJob(id, { progress: undefined, ...patch })
}
const shout = (id: string, text: string, ratio?: number) => patchJob(id, { progress: { text, ...(ratio === undefined ? {} : { ratio }) } })

/* Files */

const manual = () => getProvider(MANUAL) as Promise<ManualImportProvider>
const hashOf = async (bytes: Uint8Array) => {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const readOptions = (job: Job): ReadOptions => {
  const { importTemplates, settings } = useLedger.getState()
  const presetId = useFlow.getState().presetId ?? (job.mapped ? job.institution?.presetId : undefined)
  return { fallbackDateOrder: dateOrderOf(settings.locale), templates: importTemplates, ...(presetId ? { presetId } : {}), ...job.read }
}
const fileOf = (job: Job) => ({ name: job.name, bytes: job.bytes! })

const inspect = (id: string) => task(id, async (signal) => {
  let job = jobById(id)!
  patchJob(id, { stage: 'inspecting', error: undefined })
  if (!job.hash) {
    const hash = await hashOf(job.bytes!)
    const twin = useFlow.getState().jobs.find((j) => j.id !== id && j.hash === hash && j.stage !== 'done')
    if (twin) return { hash, stage: 'failed', error: `This is the same file as ${twin.name}, so it was left out.` }
    patchJob(id, { hash })
    job = jobById(id)!
  }
  const inspection = await (await manual()).inspect(fileOf(job), { read: readOptions(job), signal })
  return { stage: 'found', inspection, layoutName: inspection.template?.name ?? inspection.institution?.value.name ?? job.name.replace(/\.[^.]*$/, ''), ...(inspection.institution ? { institution: inspection.institution.value } : {}) }
}, (e) => ({ stage: 'failed', error: messageOf(e) }), { stage: 'failed', error: 'Reading this file was stopped.' })

export const addFiles = async (files: File[]) => {
  if (!files.length) return
  const before = useFlow.getState().jobs.filter((j) => j.stage !== 'done')
  const taken = files.slice(0, Math.max(0, MAX_FILES - before.length))
  const added = taken.map((f) => ({ file: f, job: newJob(f.name, f.size) }))
  useFlow.setState((s) => ({
    jobs: [...s.jobs, ...added.map((a) => a.job)], currentId: null,
    note: taken.length < files.length ? `Only ${MAX_FILES} files can be imported at a time. ${files.length - taken.length} were left out.` : null,
  }))
  for (const { file, job } of added) {
    if (!jobById(job.id)) continue
    if (file.size > LIMITS.textBytes) { patchJob(job.id, { stage: 'failed', error: 'The file is larger than 50 MB. Export a shorter date range and try again.' }); continue }
    try { patchJob(job.id, { bytes: new Uint8Array(await file.arrayBuffer()) }) } catch { patchJob(job.id, { stage: 'failed', error: 'The browser could not open this file. Choose it again.' }); continue }
    await inspect(job.id)
  }
  // A single file needs no list.
  const only = useFlow.getState().jobs
  if (only.length === 1 && !useFlow.getState().currentId && only[0].stage === 'found') openJob(only[0].id)
}

export const openJob = (id: string) => {
  const job = jobById(id)
  if (!job) return
  useFlow.setState({ currentId: id })
  if (job.stage !== 'found') return
  if (job.origin === 'held') return void afterPlan(id, job.draft!)
  if (needsMapping(job.inspection!) && !job.mapped) patchJob(id, { stage: 'mapping' })
  else void readJob(id)
}

/** The next file that is ready to be looked at. */
export const nextJob = (after?: string) => useFlow.getState().jobs.find((j) => j.id !== after && j.stage !== 'done' && j.stage !== 'failed' && j.stage !== 'report' && j.stage !== 'review')
export const finishJob = (id: string) => {
  // The bytes and rows are no longer needed; the report stays until the user starts again.
  patchJob(id, { stage: 'done', bytes: undefined, raw: undefined, batch: undefined, draft: undefined, plan: undefined, password: undefined, statement: undefined })
  const next = nextJob(id)
  if (next) openJob(next.id)
  else reset()
}
export const removeJob = (id: string) => {
  cancelJob(id)
  running.delete(id)
  useFlow.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id), currentId: s.currentId === id ? null : s.currentId }))
}
export const reset = () => {
  for (const c of running.values()) c.abort()
  running.clear()
  useFlow.setState({ jobs: [], currentId: null, note: null })
}

/* Columns */

/** Looks at the table again after the user changed how it is read. */
export const remap = (id: string, change: { mapping?: ColumnMapping; read?: Partial<ReadOptions> }) => {
  const job = jobById(id)
  if (!job) return Promise.resolve()
  const { mapping: _m, ...rest } = job.read
  // Another sheet or table starts again from what is found there.
  const read: ReadOptions = change.mapping ? { ...job.read, mapping: change.mapping } : { ...rest, ...change.read }
  patchJob(id, (j) => ({ read, mapped: !!change.mapping, ...(change.mapping ? {} : { signsKnown: false }), error: undefined, ...(change.mapping && j.inspection ? { inspection: { ...j.inspection, mapping: change.mapping } } : {}) }))
  return task(id, async (signal) => ({ inspection: await (await manual()).inspect(fileOf(jobById(id)!), { read: readOptions(jobById(id)!), signal }) }), (e) => ({ error: messageOf(e) }), {})
}
export const confirmMapping = async (id: string) => {
  const job = jobById(id)
  const mapping = job?.inspection?.mapping
  if (!mapping) return
  const { unsure: _u, ...sure } = mapping
  patchJob(id, (j) => ({ mapped: true, read: { ...j.read, mapping: sure }, inspection: { ...j.inspection!, mapping: sure } }))
  await readJob(id)
}

/* Reading */

const STAGES: Record<PdfProgress['stage'], (p: PdfProgress) => string> = {
  loading: () => 'Opening the statement reader', reading: (p) => `Reading page ${p.page} of ${p.pages}`,
  recognising: (p) => `Recognising the scanned text on page ${p.page} of ${p.pages}. This can take a minute.`, analysing: () => 'Working out what the lines mean',
}
export const readJob = (id: string) => {
  const back = jobById(id)?.stage === 'mapping' ? 'mapping' as const : 'found' as const
  patchJob(id, { stage: 'reading', error: undefined, progress: { text: 'Reading the file' } })
  return task(id, async (signal) => {
    const job = jobById(id)!
    const raw = await (await manual()).readFile(fileOf(job), {
      read: readOptions(job), signal,
      pdf: { ...(job.password ? { password: job.password } : {}), onProgress: (p: PdfProgress) => { if (!signal.aborted) shout(id, STAGES[p.stage](p), p.ratio) } },
    })
    const { review, ...batch } = raw
    const statement = review as PdfReview | undefined
    return {
      raw: batch, batch, statement, marks: {}, fixes: {}, items: {}, openings: {}, choices: {}, stage: statement?.recognised ? 'statement' : 'preview',
      unnamed: batch.accounts.filter((a) => isUnnamed(a, job.inspection)).map((a) => a.externalId),
    }
  }, (e): Partial<Job> => {
    const code = (e as { code?: string }).code
    if (code === 'needs-mapping' && (e as ImportError).inspection) return { stage: 'mapping', inspection: (e as ImportError).inspection }
    if (code === 'password-required') return { stage: 'password' }
    if (code === 'password-incorrect') return { stage: 'password', password: undefined, error: messageOf(e) }
    return { stage: 'failed', error: messageOf(e) }
  }, back === 'mapping' ? { stage: 'mapping' } : { stage: 'failed', error: 'Reading this file was stopped.' })
}
export const retryJob = (id: string) => (jobById(id)?.inspection ? readJob(id) : inspect(id).then(() => { if (jobById(id)?.stage === 'found') openJob(id) }))

/* Accounts, duplicates, saving */

const PLAN_TEXT = { checking: 'Checking the rows', comparing: 'Comparing with what you already have', classifying: 'Choosing categories', saving: 'Preparing the records' }
const report = (id: string, signal: AbortSignal) => (p: { step: keyof typeof PLAN_TEXT; done: number; total: number }) => { if (!signal.aborted) shout(id, PLAN_TEXT[p.step], p.total ? p.done / p.total : undefined) }

const afterPlan = (id: string, draft: ImportPlan) => {
  const job = jobById(id)!
  const asked = draft.accounts.filter((a) => a.rows && (draft.undecided.includes(a.key) || job.unnamed.includes(a.key))).map((a) => a.key)
  patchJob(id, asked.length ? { draft, asked, stage: 'accounts' } : { draft, asked, ...checked(job, draft) })
}
/** Rows the user left out while checking a statement. */
const skipped = (job: Job): Record<string, Decision> => Object.fromEntries(Object.entries(job.marks).filter(([, m]) => m === 'skip').map(([k]) => [k, { do: 'skip' as const }]))

/** The plan goes to the check screen, unless the kind of account contradicts how the amounts were read. */
const checked = (job: Job, plan: ImportPlan): Partial<Job> => {
  const signs = job.signsKnown ? null : signDoubt(job.inspection, plan, useLedger.getState().accounts)
  return { plan, items: skipped(job), openings: {}, notice: undefined, ...(signs ? { signs, stage: 'signs' } : { signs: undefined, stage: 'check' }) }
}

export const planJob = async (id: string) => {
  const job = jobById(id)!
  const from = job.stage
  const batch = job.statement ? settleStatement(job.raw!, job.marks, job.fixes) : job.batch!
  const { presetId: _p, ...institution } = job.institution ?? { name: '', kind: 'other' as const }
  const source: ImportSource = job.source ?? {
    connectionId: MANUAL, kind: 'file', fileName: job.name, ...(job.hash ? { fileHash: job.hash } : {}), ...(job.inspection ? { format: job.inspection.format.value } : {}), ...(institution.name ? { institution } : {}),
  }
  patchJob(id, { stage: 'checking', batch, source, error: undefined, notice: undefined })
  let draft: ImportPlan | undefined
  await task(id, async (signal) => { draft = await planImport(batch, source, {}, { signal, onProgress: report(id, signal) }); return {} }, (e) => ({ stage: from, error: messageOf(e) }), { stage: from })
  if (draft && jobById(id)?.stage === 'checking') afterPlan(id, draft)
}

export const chooseAccounts = async (id: string, given: Record<string, AccountChoice>) => {
  const job = jobById(id)!
  const base = job.draft!
  const named = nameAccounts(base.batch, { ...base.choices, ...given }, new Set(job.unnamed), (accountId) => {
    const made = Object.values(given).find((c) => 'create' in c && c.create.id === accountId)
    return made && 'create' in made ? made.create.name : useLedger.getState().accounts.find((a) => a.id === accountId)?.name
  })
  patchJob(id, { stage: 'checking', choices: given, error: undefined })
  await task(id, async (signal) => {
    const plan = await planImport(named.batch, base.source, named.choices, { signal, onProgress: report(id, signal) })
    return checked(jobById(id)!, plan)
  }, (e) => ({ stage: 'accounts', error: messageOf(e) }), { stage: 'accounts' })
}

/** Reads the file again if the amounts run the other way, and files the rows as chosen before. */
export const answerSigns = async (id: string, sign: AmountSign) => {
  const job = jobById(id)!
  const { unsure: _u, ...mapping } = job.inspection!.mapping!
  if (mapping.sign === sign) return patchJob(id, { signsKnown: true, signs: undefined, stage: 'check' })
  patchJob(id, { stage: 'checking', error: undefined })
  let batch: SourceBatch | undefined
  const turned = { ...mapping, sign }
  await task(id, async (signal) => {
    const { review: _r, ...raw } = await (await manual()).readFile(fileOf(job), { read: { ...readOptions(job), mapping: turned }, signal })
    batch = raw
    return { raw, batch, read: { ...job.read, mapping: turned }, inspection: { ...job.inspection!, mapping: turned }, mapped: true, signsKnown: true, signs: undefined }
  }, (e) => ({ stage: 'preview', error: messageOf(e) }), { stage: 'signs' })
  if (!batch || jobById(id)?.stage !== 'checking') return
  const { asked, choices } = job
  patchJob(id, { stage: 'preview' })
  await planJob(id)
  if (asked.length && jobById(id)?.stage === 'accounts') await chooseAccounts(id, choices)
}

export const decide = (id: string, changes: Record<string, Decision | null>) => patchJob(id, (j) => {
  const items = { ...j.items }
  for (const [k, d] of Object.entries(changes)) if (d) items[k] = d
  else delete items[k]
  return { items }
})

const rememberLayout = async (job: Job) => {
  const i = job.inspection
  if (!i?.table || !i.mapping || !i.signature || !job.remember) return
  const { importTemplates, commit } = useLedger.getState()
  const known = importTemplates.find((t) => t.id === i.template?.id) ?? importTemplates.find((t) => t.signature === i.signature)
  const now = Date.now()
  const template: ImportTemplate = known && !job.mapped ? { ...known, lastUsedAt: now } : createTemplate({
    id: known?.id ?? newId(), name: job.layoutName.trim() || job.name, mapping: i.mapping, headers: i.table.headers, signature: i.signature, now, ...(job.institution?.presetId ? { presetId: job.institution.presetId } : {}),
  })
  await commit('Remember file layout', [put('importTemplates', template)], { undoable: false })
}

/** Reads this file again as if its layout had never been saved. */
export const forgetLayout = async (id: string) => {
  const template = jobById(id)?.inspection?.template
  if (!template) return
  await useLedger.getState().commit('Forget file layout', [del('importTemplates', template.id)]).catch(() => undefined)
  patchJob(id, { mapped: false, signsKnown: false, read: {}, institution: undefined })
  const open = useFlow.getState().currentId === id
  await inspect(id)
  if (open && jobById(id)?.stage === 'found') openJob(id)
}

export const saveJob = async (id: string) => {
  const job = jobById(id)!
  patchJob(id, { stage: 'saving', error: undefined, notice: undefined, progress: { text: 'Checking everything once more' } })
  await task(id, async (signal): Promise<Partial<Job>> => {
    const result = await applyImport(job.plan!, { items: job.items, openings: job.openings }, { signal, onProgress: report(id, signal) })
    if (result.status === 'applied') {
      // The import itself is safe by now; a layout that could not be kept is only a convenience lost.
      await rememberLayout(job).catch(() => undefined)
      return { stage: 'report', report: result.report }
    }
    if (result.status === 'changed') {
      const items = { ...job.items }
      for (const k of result.keys) delete items[k]
      return { stage: 'check', plan: result.plan, items, openings: {}, notice: 'Your ledger changed while you were deciding, so nothing was saved yet. Check the rows again, then import.' }
    }
    const n = result.missing.items.length
    return { stage: 'check', notice: n ? `${n === 1 ? 'One row needs' : `${n} rows need`} an amount or another choice before this can be saved.` : 'Answer the questions below, then import.' }
  }, (e) => ({ stage: 'check', error: messageOf(e) }), { stage: 'check', notice: 'The import was stopped. Nothing was saved.' })
}

/* Rows kept from earlier imports */

export const openHeld = async (ids: string[]) => {
  // Rows of several files can be decided together, so the batch does not carry the name of one of them.
  const plans = await planReview(ids)
  const { connections } = useLedger.getState()
  const jobs = plans.map(({ source: { fileName: _f, ...source }, ...rest }) => ({ ...rest, source })).map((plan): Job => ({
    ...newJob(plan.source.connectionId === MANUAL ? 'Rows from files' : connections.find((c) => c.id === plan.source.connectionId)?.name ?? 'Rows from a connection', 0, 'held'),
    stage: 'found', draft: plan, batch: plan.batch, source: plan.source, unnamed: plan.batch.accounts.filter((a) => isUnnamed(a)).map((a) => a.externalId),
  }))
  if (!jobs.length) return false
  useFlow.setState((s) => ({ jobs: [...s.jobs.filter((j) => j.origin === 'file' && j.stage !== 'done'), ...jobs], currentId: null }))
  openJob(jobs[0].id)
  return true
}
