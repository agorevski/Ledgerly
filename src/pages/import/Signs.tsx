import { ArrowRight } from 'lucide-react'
import { useId, useState } from 'react'
import type { AmountSign } from '@/integrations/formats/signs'
import { Button, Money } from '@/ui'
import { KIND_LABEL } from '../accounts/shared'
import { answerSigns, patchJob, type Job } from './flow'
import type { SignExample } from './signs'
import './signs.css'

const CHOICES: { value: AmountSign; label: string }[] = [
  { value: 'signed', label: 'A minus means money you spent' },
  { value: 'inverted', label: 'A minus means money you got back or paid in' },
]

/** The same rows read both ways, so that the answer needs no knowledge of file formats. */
export function SignChoice({ examples, value, error, onChange }: { examples: SignExample[]; value: AmountSign | null; error?: string | null; onChange: (v: AmountSign) => void }) {
  const id = useId()
  return (
    <fieldset className="im-signs" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="strong">Which one is right for these rows?</legend>
      <div>
        {CHOICES.map((c) => (
          <label key={c.value} className={value === c.value ? 'is-on' : ''}>
            <span className="im-signs-head"><input type="radio" name={id} checked={value === c.value} aria-invalid={!!error || undefined} onChange={() => onChange(c.value)} /><span className="strong">{c.label}</span></span>
            {examples.map((e, i) => {
              const into = e.amount > 0 === (c.value === 'signed')
              return <span key={i} className="im-signs-row"><span className="grow truncate" title={e.text}>{e.text}</span><Money value={e.amount} /><span className={into ? 'text-positive' : 'text-2'}>{into ? 'money in' : 'money out'}</span></span>
            })}
          </label>
        ))}
      </div>
      {error && <p id={`${id}-error`} className="field-error" role="alert">{error}</p>}
    </fieldset>
  )
}

/** Asked when the chosen account does not fit the way the amounts were read. Nothing is saved before the answer. */
export function Signs({ job }: { job: Job }) {
  const q = job.signs!
  const [value, setValue] = useState<AmountSign | null>(null)
  const [tried, setTried] = useState(false)
  const next = () => { setTried(true); if (value) void answerSigns(job.id, value) }
  return (
    <section className="card im-card">
      <header className="im-head"><div className="grow"><h2 className="section-title">Which amounts are money you spent?</h2><p className="text-2 truncate">{job.name}</p></div></header>
      <div className="im-body">
        <p>These rows go into {q.account}, a {KIND_LABEL[q.kind].toLowerCase()} account. The file does not show clearly which of them are money in and which are money out.</p>
        <SignChoice examples={q.examples} value={value} error={tried && !value ? 'Choose one, so that spending is not counted as income' : null} onChange={setValue} />
      </div>
      <footer className="im-foot">
        <Button variant="ghost" onClick={() => patchJob(job.id, { stage: job.asked.length ? 'accounts' : 'preview' })}>Back</Button>
        <Button variant="primary" icon={<ArrowRight size={17} aria-hidden />} onClick={next}>Continue</Button>
      </footer>
    </section>
  )
}
