import { ArrowRight, Check, Wand2 } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { hideNumbers } from '@/core/money'
import type { ActivityKind } from '@/core/types'
import { plural } from '@/core/text'
import { actionKey, ENCODINGS, FIELD_LABELS, fieldsFor, REQUIRED, type ColumnMapping, type DataCategory, type Field } from '@/integrations/formats'
import { matchTitles } from '@/integrations/formats/fields'
import { Masked, usePrivacy, Button, DatePicker, Select, Switch, TextField } from '@/ui'
import { KINDS } from '../investments/parts'
import { confirmMapping, patchJob, remap, removeJob, type Job } from './flow'
import { Notice } from './parts'
import { SignChoice } from './SignsStep'
import { examplesOf, hasSigns } from './signs'
import { CATEGORY_LABEL, Found } from './Start'

const ORDERS = [{ value: 'mdy', label: 'Month, day, year' }, { value: 'dmy', label: 'Day, month, year' }, { value: 'ymd', label: 'Year, month, day' }] as const
const SIGNS: { value: ColumnMapping['sign']; label: string; description: string }[] = [
  { value: 'signed', label: 'Minus means money out', description: 'Read the amounts as they are written' },
  { value: 'inverted', label: 'Minus means money in', description: 'For card files that list purchases as positive' },
  { value: 'type-column', label: 'Another column says debit or credit', description: 'Needs the "Debit or credit" column' },
  { value: 'by-action', label: 'The action decides', description: 'A purchase takes money out, a sale brings it in' },
]
const DELIMITERS = [{ value: ',', label: 'Comma' }, { value: ';', label: 'Semicolon' }, { value: '\t', label: 'Tab' }, { value: '|', label: 'Vertical bar' }]
const NONE = ''

export function Mapping({ job }: { job: Job }) {
  const i = job.inspection!
  const m = i.mapping!
  const table = i.table!
  const hidden = usePrivacy()
  const id = useId()
  const [tried, setTried] = useState(false)
  const [code, setCode] = useState<string | null>(null)
  const set = (patch: Partial<ColumnMapping>) => void remap(job.id, { mapping: { ...m, ...patch } })
  const setField = (column: number, field: Field | '') => {
    const columns = Object.fromEntries(Object.entries(m.columns).filter(([f, c]) => c !== column && f !== field)) as ColumnMapping['columns']
    if (field) columns[field] = column
    // Another column of amounts has signs of its own.
    const moved = !job.signsKnown && columns.amount !== m.columns.amount
    set({ columns, ...(moved ? { unsure: [...new Set([...(m.unsure ?? []), 'sign' as const])] } : {}) })
  }
  const setSign = (sign: ColumnMapping['sign']) => {
    patchJob(job.id, { signsKnown: true })
    set({ sign, unsure: m.unsure?.filter((u) => u !== 'sign') })
  }
  // Kept in place after the answer, so that it can be seen and changed.
  const [asksSigns, setAsksSigns] = useState(false)
  const signsOpen = !!m.unsure?.includes('sign') && hasSigns(m)
  if (signsOpen && !asksSigns && i.issues.some((x) => x.code === 'sign')) setAsksSigns(true)
  const examples = useMemo(() => (hasSigns(m) ? examplesOf(i) : []), [i, m])
  const setCategory = (category: DataCategory) => {
    const titles = m.headerRow >= 0 ? table.headers : []
    const allowed = fieldsFor(category)
    const kept = Object.fromEntries(Object.entries(m.columns).filter(([f]) => allowed.includes(f as Field)))
    const found = titles.length ? matchTitles(titles, category) : {}
    const { asOf: _a, actions: _x, ...rest } = m
    void remap(job.id, { mapping: { ...rest, category, columns: Object.keys(found).length ? found : kept, sign: category === 'activity' || (category === 'transactions' && m.sign !== 'by-action') ? m.sign : 'signed', ...(category === 'transactions' && !job.signsKnown ? { unsure: [...new Set([...(m.unsure ?? []), 'sign' as const])] } : {}) } })
  }
  const auto = m.headerRow >= 0 ? matchTitles(table.headers, m.category) : {}
  const missing = REQUIRED[m.category].filter((any) => !any.some((f) => m.columns[f] !== undefined || ((f === 'date' || f === 'asOf') && m.asOf)))
  const needsDate = i.issues.some((x) => x.code === 'as-of')
  // Recognised by nothing but still only a suggestion: the user's confirmation settles these.
  const blocking = missing.length > 0 || needsDate || signsOpen
  const fields = fieldsFor(m.category)
  const hasAmounts = m.columns.amount !== undefined
  const next = () => { setTried(true); if (!blocking) void confirmMapping(job.id) }
  return (
    <section className="card im-card" aria-labelledby={id}>
      <header className="im-head">
        <div className="grow"><h2 id={id} className="section-title">Check the columns</h2><p className="text-2 truncate">{job.name}, {plural(table.rowCount, 'row')}</p></div>
      </header>
      <div className="im-body">
        {job.error && <Notice tone="error"><p>{job.error}</p></Notice>}
        {i.issues.filter((x) => x.code !== 'account' && x.code !== 'as-of' && !(x.code === 'sign' && asksSigns) && !(x.code === 'columns' && x.blocking && missing.length)).map((x) => <Notice key={x.code + x.message} tone="warning"><p>{x.message}</p></Notice>)}
        {asksSigns && hasSigns(m) && (
          <div className="stack-sm">
            <h3>Which amounts are money you spent?</h3>
            <p className="text-2">The file does not show clearly which amounts are money in and which are money out.</p>
            <SignChoice examples={examples} value={signsOpen ? null : m.sign} error={tried && signsOpen ? 'Choose one, so that spending is not counted as income' : null} onChange={setSign} />
          </div>
        )}
        <div className="im-options">
          <Select label="What this file lists" value={m.category} searchable={false} options={(Object.keys(CATEGORY_LABEL) as DataCategory[]).map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))} onChange={setCategory} />
          {table.sheets && table.sheets.length > 1 && <Select label="Sheet" value={table.sheet} options={table.sheets.map((s) => ({ value: s, label: s }))} onChange={(sheet) => void remap(job.id, { read: { sheet, section: undefined } })} />}
          {table.sections.length > 1 && (
            <Select
              label="Table in the file" value={String(table.section)} hint="Import the file again to read another one."
              options={table.sections.map((s) => ({ value: String(s.index), label: s.title, description: `Line ${s.line}, ${plural(s.rows, 'row')}` }))} onChange={(v) => void remap(job.id, { read: { section: Number(v) } })}
            />
          )}
          <Select label="Order of dates" value={m.dateOrder} options={[...ORDERS]} onChange={(dateOrder) => set({ dateOrder })} />
          <Select label="Decimal mark" value={m.decimal} options={[{ value: '.', label: 'Point, 1,234.56' }, { value: ',', label: 'Comma, 1.234,56' }]} onChange={(decimal) => set({ decimal })} />
          {hasAmounts && m.category !== 'holdings' && m.category !== 'balances' && <Select label="Money in and out" value={m.sign} options={SIGNS} onChange={setSign} />}
          {(m.category === 'holdings' || needsDate || m.asOf) && m.columns.asOf === undefined && (
            <DatePicker label="Values are for" value={m.asOf ?? null} onChange={(asOf) => set({ asOf })} error={tried && needsDate ? 'Enter the date the file was made for' : undefined} hint={m.asOf ? undefined : 'The file does not say'} />
          )}
        </div>

        <div className="im-table-wrap" data-scroll tabIndex={0} role="group" aria-label="Columns and sample rows">
          <table className="im-table">
            <thead>
              <tr>
                {table.headers.map((h, c) => {
                  const field = (Object.entries(m.columns).find(([, at]) => at === c)?.[0] ?? '') as Field | ''
                  const matched = field && auto[field] === c
                  return (
                    <th key={c} className={field ? 'is-used' : ''} scope="col">
                      <Select<Field | ''>
                        label={`Use column ${h} as`} hideLabel value={field} searchable
                        options={[{ value: NONE, label: 'Not used' }, ...fields.map((f) => ({ value: f, label: FIELD_LABELS[f], description: m.columns[f] !== undefined && m.columns[f] !== c ? `Now ${table.headers[m.columns[f]!]}` : undefined }))]}
                        onChange={(v) => setField(c, v)}
                      />
                      <span className="im-title truncate" title={h}>{h}</span>
                      <span className="im-match">{matched ? <><Wand2 size={12} aria-hidden />Matched by title</> : field ? <><Check size={12} aria-hidden />{job.mapped ? 'Set by you' : 'Suggested'}</> : ' '}</span>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {table.sample.slice(0, 8).map((row, r) => <tr key={r}>{table.headers.map((_, c) => <td key={c} className={Object.values(m.columns).includes(c) ? '' : 'is-off'}><Masked>{hidden ? hideNumbers(row[c] ?? '') : row[c]}</Masked></td>)}</tr>)}
            </tbody>
          </table>
        </div>
        {missing.length > 0 && <p className={tried ? 'field-error' : 'hint'} role={tried ? 'alert' : undefined}>Still needed: {missing.map((any) => any.slice(0, 3).map((f) => FIELD_LABELS[f].toLowerCase()).join(' or ')).join('; ')}.</p>}

        {(table.unknownActions.length > 0 || Object.keys(m.actions ?? {}).length > 0) && (
          <fieldset className="im-actions">
            <legend className="strong">What do these actions mean?</legend>
            <p className="hint">Leave one open if you are not sure. Its rows then wait for you to check them.</p>
            {[...new Set([...Object.keys(m.actions ?? {}), ...table.unknownActions])].slice(0, 50).map((text) => {
              const key = actionKey(text)
              return (
                <div key={text}>
                  <span className="grow">{text}</span>
                  <Select<ActivityKind | ''>
                    label={`Meaning of ${text}`} hideLabel value={m.actions?.[key] ?? ''} searchable
                    options={[{ value: '', label: 'Not sure' }, ...(Object.keys(KINDS) as ActivityKind[]).map((k) => ({ value: k, label: KINDS[k].label, description: KINDS[k].description, group: KINDS[k].group }))]}
                    onChange={(v) => { const { [key]: _old, ...rest } = m.actions ?? {}; set({ actions: v ? { ...rest, [key]: v } : rest }) }}
                  />
                </div>
              )
            })}
          </fieldset>
        )}

        <div className="im-remember">
          <Switch label="Remember this layout" description="The next file with these columns skips this step." checked={job.remember} onChange={(remember) => patchJob(job.id, { remember })} />
          {job.remember && <TextField label="Name of the layout" value={job.layoutName} maxLength={60} onChange={(layoutName) => patchJob(job.id, { layoutName })} />}
        </div>
        <details className="im-found">
          <summary>More ways to read this file</summary>
          <div className="im-options">
            <Select label="Column titles" value={m.headerRow >= 0 ? 'yes' : 'no'} options={[{ value: 'yes', label: 'The file has titles' }, { value: 'no', label: 'There are no titles' }]} onChange={(v) => set({ headerRow: v === 'no' ? -1 : 0 })} />
            {table.encoding && <Select label="Character set" value={table.encoding} options={[...new Set([table.encoding, ...ENCODINGS])].map((e) => ({ value: e, label: e }))} hint="Change this if letters look wrong." onChange={(encoding) => void remap(job.id, { read: { encoding } })} />}
            {table.delimiter && <Select label="Columns are separated by" value={table.delimiter} options={DELIMITERS} onChange={(delimiter) => void remap(job.id, { read: { delimiter } })} />}
            <TextField
              label="Currency" value={code ?? m.currency ?? ''} maxLength={3} placeholder="From the file" hint="Three letters, only if the amounts are in another currency." onBlur={() => setCode(null)}
              onChange={(v) => {
                const next = v.toUpperCase().replace(/[^A-Z]/g, '')
                const { currency: _c, ...rest } = m
                setCode(next)
                if (!next || next.length === 3) void remap(job.id, { mapping: next ? { ...rest, currency: next } : rest })
              }}
            />
          </div>
        </details>
        <Found job={job} />
      </div>
      <footer className="im-foot">
        <Button variant="ghost" onClick={() => removeJob(job.id)}>Leave this file out</Button><span className="grow" />
        <Button variant="primary" icon={<ArrowRight size={17} aria-hidden />} onClick={next}>Columns are right</Button>
      </footer>
    </section>
  )
}
