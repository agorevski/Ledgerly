import { ArrowRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { todayISO } from '@/core/dates'
import { newId, useLedger } from '@/core/store'
import type { Account, AccountKind, Cents } from '@/core/types'
import { plural } from '@/core/text'
import type { AccountChoice, PlannedAccount } from '@/integrations/pipeline'
import { ACCOUNT_KIND_ICON, Button, Icon, MoneyInput, Segmented, Select, TextField } from '@/ui'
import { KIND_LABEL } from '../accounts/shared'
import { accountOption, byOrder } from '../transactions/shared'
import { chooseAccounts, patchJob, type Job } from './flow'
import { Notes, Notice } from './parts'

const KINDS: AccountKind[] = ['checking', 'savings', 'credit', 'investment', 'loan', 'cash']
type Tax = NonNullable<Account['taxTreatment']> | ''
interface Draft { how: 'use' | 'create' | 'ignore' | null; use: string; name: string; kind: AccountKind | ''; institution: string; start: Cents | null; tax: Tax }

const generic = (name: string) => !name || /\.[a-z0-9]{2,5}$/i.test(name)

export function Accounts({ job }: { job: Job }) {
  const plan = job.draft!
  const accounts = useLedger((s) => s.accounts)
  const usable = useMemo(() => accounts.filter((a) => !a.archived && a.kind !== 'asset').sort(byOrder), [accounts])
  const asked = plan.accounts.filter((a) => job.asked.includes(a.key))
  const settled = plan.accounts.filter((a) => a.rows && !job.asked.includes(a.key))
  const [tried, setTried] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(asked.map((a) => {
    const before = job.choices[a.key]
    const bank = a.info.institution?.name ?? plan.source.institution?.name ?? ''
    const fits = usable.filter((x) => !a.info.kind || x.kind === a.info.kind)
    const use = before && 'use' in before ? before.use : a.accountId && usable.some((x) => x.id === a.accountId) ? a.accountId : a.suggestions[0]?.accountId ?? ''
    return [a.key, {
      how: before ? ('use' in before ? 'use' : 'create' in before ? 'create' : 'ignore') : use ? 'use' : usable.length && fits.length ? null : 'create', use,
      name: before && 'create' in before ? before.create.name ?? '' : generic(a.info.name) ? '' : a.info.name, kind: before && 'create' in before ? before.create.kind : a.info.kind ?? '',
      institution: before && 'create' in before ? before.create.institution ?? '' : bank, start: before && 'create' in before ? before.create.openingBalance ?? null : null, tax: before && 'create' in before ? before.create.taxTreatment ?? '' : '',
    } satisfies Draft]
  })))
  const problem = (d: Draft) => (d.how === null ? 'Choose what to do with these rows' : d.how === 'use' && !d.use ? 'Choose an account' : d.how === 'create' && !d.name.trim() ? 'Enter a name' : d.how === 'create' && !d.kind ? 'Choose a type' : null)
  const next = () => {
    setTried(true)
    if (asked.some((a) => problem(drafts[a.key]))) return
    const choices = Object.fromEntries(asked.map((a): [string, AccountChoice] => {
      const d = drafts[a.key]
      if (d.how === 'ignore') return [a.key, { ignore: true }]
      if (d.how === 'use') return [a.key, { use: d.use }]
      return [a.key, { create: { id: newId(), kind: d.kind as AccountKind, name: d.name.trim(), institution: d.institution.trim(), ...(d.start !== null ? { openingBalance: d.start, openingDate: firstDay(job, a.key) } : {}), ...(d.kind === 'investment' && d.tax ? { taxTreatment: d.tax } : {}) } }]
    }))
    void chooseAccounts(job.id, choices)
  }
  return (
    <section className="card im-card">
      <header className="im-head"><div className="grow"><h2 className="section-title">{asked.length === 1 ? 'Which account is this?' : 'Which accounts are these?'}</h2><p className="text-2 truncate">{job.name}</p></div></header>
      <div className="im-body">
        {job.error && <Notice tone="error"><p>{job.error}</p></Notice>}
        {asked.map((a) => <Choice key={a.key} place={a} alone={asked.length === 1} unnamed={job.unnamed.includes(a.key)} file={job.name} draft={drafts[a.key]} usable={usable} error={tried ? problem(drafts[a.key]) : null} onChange={(p) => setDrafts((all) => ({ ...all, [a.key]: { ...all[a.key], ...p } }))} />)}
        {settled.length > 0 && <p className="hint">{settled.map((a) => `${a.info.name} goes into ${accounts.find((x) => x.id === a.accountId)?.name ?? 'the same account as before'}`).join('. ')}.</p>}
      </div>
      <footer className="im-foot">
        {job.origin === 'file' && <Button variant="ghost" onClick={() => patchJob(job.id, { stage: job.statement?.recognised ? 'statement' : 'preview' })}>Back</Button>}
        <span className="grow" />
        <Button variant="primary" icon={<ArrowRight size={17} aria-hidden />} onClick={next}>Continue</Button>
      </footer>
    </section>
  )
}

/** A balance the user states holds before the first row of the file. */
const firstDay = (job: Job, key: string) => {
  const b = job.draft!.batch
  const only = b.accounts.length === 1 ? b.accounts[0].externalId : ''
  const dates = [...b.transactions, ...b.activities, ...b.balances.filter((x) => x.role === 'opening')].filter((r) => (r.account ?? only) === key).map((r) => r.date)
  return dates.reduce((m, d) => (d < m ? d : m), dates[0] ?? todayISO())
}

function Choice({ place: a, unnamed, alone, file, draft: d, usable, error, onChange }: {
  place: PlannedAccount; unnamed: boolean; alone: boolean; file: string; draft: Draft; usable: Account[]; error: string | null; onChange: (patch: Partial<Draft>) => void
}) {
  const suggestion = a.suggestions.find((s) => s.accountId === d.use)
  const suggested = new Set(a.suggestions.map((s) => s.accountId))
  const start = d.kind === 'credit' || d.kind === 'loan' ? 'Balance before the first row, negative if you owe' : d.kind === 'investment' ? 'Cash before the first row' : 'Balance before the first row'
  return (
    <fieldset className="im-choice">
      <legend className={alone && unnamed ? 'sr-only' : ''}>{unnamed ? file : a.info.name}{a.info.mask && !a.info.name.includes(a.info.mask) ? ` ••${a.info.mask}` : ''}</legend>
      <p className="text-2">{unnamed ? 'The file does not say which account it belongs to. ' : ''}{plural(a.rows, 'row')}{a.info.kind ? `, ${KIND_LABEL[a.info.kind].toLowerCase()} account` : ''}.</p>
      <Segmented
        label={`What to do with ${a.info.name || 'these rows'}`} value={d.how ?? ('' as 'use')} onChange={(how) => onChange({ how })}
        options={[{ value: 'use', label: 'Existing account', disabled: !usable.length }, { value: 'create', label: 'New account' }, { value: 'ignore', label: 'Not now' }]}
      />
      {d.how === 'use' && (
        <Select
          label="Account" value={d.use || null} placeholder="Choose an account" error={error}
          options={[...usable.filter((x) => suggested.has(x.id)).map((x) => accountOption(x, 'Suggested')), ...usable.filter((x) => !suggested.has(x.id)).map((x) => accountOption(x, suggested.size ? 'Others' : undefined))]}
          hint={suggestion ? `Suggested: ${suggestion.reasons.join('. ').toLowerCase()}.` : undefined} onChange={(use) => onChange({ use })}
        />
      )}
      {d.how === 'create' && (
        <div className="form-grid">
          <TextField label="Name" value={d.name} maxLength={60} placeholder="For example, Everyday checking" error={error === 'Enter a name' ? error : undefined} onChange={(name) => onChange({ name })} />
          <Select label="Type" value={d.kind || null} placeholder="Choose a type" error={error === 'Choose a type' ? error : undefined} options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k], icon: <Icon name={ACCOUNT_KIND_ICON[k]} /> }))} onChange={(kind) => onChange({ kind })} />
          <TextField label="Bank or provider" value={d.institution} maxLength={60} placeholder="Optional" onChange={(institution) => onChange({ institution })} />
          <MoneyInput label={start} value={d.start} allowNegative placeholder="Unknown" hint="Leave empty to work it out from balances in the file. If there are none, it stays unknown." onChange={(v) => onChange({ start: v })} />
          {d.kind === 'investment' && (
            <Select
              className="span" label="Tax treatment" value={d.tax} searchable={false} onChange={(tax) => onChange({ tax })}
              options={[{ value: '', label: 'Not set' }, { value: 'taxable', label: 'Taxable' }, { value: 'tax-deferred', label: 'Tax-deferred, such as a traditional 401(k)' }, { value: 'tax-free', label: 'Tax-free, such as a Roth account' }]}
            />
          )}
        </div>
      )}
      {d.how === 'ignore' && <p className="hint">These rows are kept under Waiting for review, and you can bring them in whenever you like.</p>}
      {d.how === null && error && <p className="field-error" role="alert">{error}</p>}
      <Notes list={d.how === 'use' && d.use === a.accountId ? a.warnings : []} />
    </fieldset>
  )
}
