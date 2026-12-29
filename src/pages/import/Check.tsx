import { ArrowRight, Check as Tick, Scale } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hideNumbers } from '@/core/money'
import { fmtDate } from '@/core/dates'
import { useLedger } from '@/core/store'
import { fmtStampDate, plural } from '@/core/text'
import { dec } from '@/engine'
import { messageOf, previewImport, type Decision, type ImportPlan, type ImportPreview, type PlanItem, type Reason, type Reconciliation } from '@/integrations/pipeline'
import { Badge, Button, Checkbox, EmptyState, Masked, Money, Segmented, useMoneyText, usePrivacy } from '@/ui'
import { useLedgerData } from '@/app'
import { OpeningNote } from '../transactions/OpeningNote'
import { undecided } from '../transactions/opening'
import { Compare, useTarget } from './Compare'
import { decide, patchJob, removeJob, saveJob, type Job } from './flow'
import { groupItems, needsCash, needsDirection, outcomeOf, possibleTransfers, sourceRow, type Group } from './logic'
import { described, Line, Notes, Notice, WindowList } from './parts'

const REASON: Partial<Record<Reason, string>> = {
  uncertain: 'not read with certainty', possible: 'possibly the same as an entry you have', 'transfer-side': 'possibly part of a transfer you have', 'pending-posted': 'possibly the final version of a pending entry', future: 'dated in the future',
  'new-id': 'identical to an imported row, with another reference', 'repeated-id': 'sharing one reference', 'amount-changed': 'with a changed amount', 'two-sources': 'found in two sources', 'missing-cash': 'without an effect on cash', currency: 'in another currency', direction: 'that do not say which way the shares went',
  'balance-conflict': 'where another balance is recorded', edited: 'you changed since', reconciled: 'already reconciled', linked: 'also known from elsewhere',
}
const targetOf = (i: PlanItem) => i.candidates?.[0]?.id ?? i.target?.id

/** The last look before anything is saved: what is new, what is already there and what needs a decision. */
export function Check({ job }: { job: Job }) {
  const plan = job.plan!
  const { items, openings } = job
  const groups = useMemo(() => groupItems(plan), [plan])
  const transfers = useMemo(() => possibleTransfers(plan), [plan])
  const [tab, setTab] = useState<Group>(groups.review.length ? 'review' : groups.import.length ? 'import' : groups.skip.length ? 'skip' : 'problem')
  const [outlook, setOutlook] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const stop = new AbortController()
    setBusy(true)
    const t = setTimeout(() => {
      previewImport(plan, { items, openings }, { signal: stop.signal }).then(
        (o) => { if (!stop.signal.aborted) { setOutlook(o); setProblem(null); setBusy(false) } },
        (e: unknown) => { if (!stop.signal.aborted) { setProblem((e as Error).message); setBusy(false) } },
      )
    }, 200)
    return () => { clearTimeout(t); stop.abort() }
  }, [plan, items, openings])

  const tally = useMemo(() => {
    const n = { import: 0, match: 0, skip: 0, later: 0, problem: plan.batch.errors.length }
    for (const i of plan.items) n[outcomeOf(i, items[i.key])]++
    return n
  }, [plan, items])
  const open = groups.review.filter((i) => !items[i.key]).length
  const set = (changes: Record<string, Decision | null>) => decide(job.id, changes)
  const questions = outlook?.openings ?? []
  const save = () => {
    setTried(true)
    if (undecided(questions, openings)) {
      requestAnimationFrame(() => top.current?.querySelector<HTMLElement>('.tx-opening [aria-invalid]')?.focus())
      return
    }
    void saveJob(job.id)
  }
  const size = (n: number) => n.toLocaleString('en-US')
  const bad = groups.problem.length + plan.batch.errors.length
  const tabs = ([['review', `Needs review${open ? ` ${size(open)}` : ''}`, groups.review.length], ['import', `To import ${size(groups.import.length)}`, groups.import.length], ['skip', `Already here ${size(groups.skip.length)}`, groups.skip.length], ['problem', `Cannot import ${size(bad)}`, bad]] as const)
    .filter(([, , n]) => n).map(([value, label]) => ({ value: value as Group, label }))
  const back = () => patchJob(job.id, { stage: job.asked.length ? 'accounts' : job.statement?.recognised ? 'statement' : 'preview' })
  const gaps = (outlook?.report.quantities ?? []).flatMap((q) => {
    const same = plan.items.filter((i) => i.kind === 'holding' && plan.batch.holdings[i.index].date === q.date && dec(plan.batch.holdings[i.index].quantity)?.eq(q.stated))
    return same.length === 1 ? [{ ...q, item: same[0] }] : []
  })
  const leaves = groups.import.filter((i) => { const d = items[i.key]; return d?.do === 'import' && d.position }).filter((i) => !gaps.some((g) => g.item === i))

  return (
    <section className="card im-card">
      <header className="im-head"><div className="grow"><h2 className="section-title">{groups.review.length || transfers.length || questions.length ? 'A few things to check' : 'Ready to import'}</h2><p className="text-2 truncate">{job.name}</p></div></header>
      <div className="im-body" ref={top}>
        {job.error && <Notice tone="error"><p>{job.error}</p></Notice>}
        {problem && <Notice tone="error"><p>{problem}</p></Notice>}
        {job.notice && <Notice tone="warning"><p>{job.notice}</p></Notice>}
        {plan.sameFile && <Notice title={`You imported this same file on ${fmtStampDate(plan.sameFile.createdAt)}`}><p>{tally.import ? `${plural(tally.import, 'row')} will be added all the same, because the chosen account does not have ${tally.import === 1 ? 'it' : 'them'}. If you imported this file into another account, go back and choose that one.` : 'Rows that are already here are skipped, so nothing is added twice.'}</p></Notice>}

        <dl className="im-tally" aria-live="polite">
          <div><dt>Will be imported</dt><dd>{tally.import.toLocaleString('en-US')}</dd></div>
          <div><dt>Already here or left out</dt><dd>{(tally.skip + tally.match).toLocaleString('en-US')}</dd></div>
          <div className={tally.later ? 'is-open' : ''}><dt>Kept for review</dt><dd>{tally.later.toLocaleString('en-US')}</dd></div>
          {tally.problem > 0 && <div className="is-bad"><dt>Cannot be imported</dt><dd>{tally.problem.toLocaleString('en-US')}</dd></div>}
        </dl>

        {questions.length > 0 && <div className="stack-sm"><h3>How should earlier entries count?</h3><OpeningNote plans={questions} choices={openings} onChange={(o) => patchJob(job.id, { openings: o as Job['openings'] })} tried={tried} /></div>}
        {transfers.length > 0 && <Transfers plan={plan} list={transfers} items={items} onSet={set} />}
        {(gaps.length > 0 || leaves.length > 0) && (
          <div className="stack-sm">
            <h3>Share counts that do not agree</h3>
            {[...gaps.map((g) => ({ item: g.item, text: `The file states ${g.stated} shares, but the recorded activity adds up to ${g.calculated}.` })), ...leaves.map((item) => ({ item, text: 'The share count will be set to what the file states.' }))].map(({ item, text }) => {
              const d = items[item.key]
              return (
                <div key={item.key} className="im-question">
                  <div className="grow"><p className="strong">{described('holding', plan.batch.holdings[item.index]).title}</p><p className="hint">{text}</p></div>
                  <Segmented size="sm" label="Which count to use" value={d?.do === 'import' && d.position === 'set' ? 'set' : 'leave'} onChange={(position) => set({ [item.key]: { do: 'import', position } })} options={[{ value: 'leave', label: 'Keep the activity' }, { value: 'set', label: 'Use the file' }]} />
                </div>
              )
            })}
          </div>
        )}

        {outlook && outlook.report.accounts.length > 0 && <Balances report={outlook.report} open={outlook.missing.openings} />}

        {tabs.length > 0 && (
          <>
            {tabs.length > 1 ? <Segmented label="Rows" value={tab} onChange={setTab} className="im-tabs" options={tabs} /> : tabs.length === 1 && <h3>{tabs[0].label}</h3>}
            {tab === 'review' && groups.review.length > 0 && <Review plan={plan} list={groups.review} items={items} onSet={set} />}
            {tab === 'import' && <Incoming plan={plan} list={groups.import} items={items} onSet={set} />}
            {tab === 'skip' && <Skipped plan={plan} list={groups.skip} items={items} onSet={set} />}
            {tab === 'problem' && <Problems plan={plan} list={groups.problem} />}
          </>
        )}
        {groups.ignored > 0 && <p className="hint">{plural(groups.ignored, 'row')} of accounts you left out will be kept under Waiting for review.</p>}
        <Notes tone="info" list={(outlook?.report.warnings ?? []).filter((w) => !plan.batch.warnings.includes(w))} />
      </div>
      <footer className="im-foot">
        <Button variant="ghost" onClick={job.origin === 'held' && !job.asked.length ? () => removeJob(job.id) : back}>Back</Button>
        <span className="text-2 grow t-right">{open > 0 && `${plural(open, 'undecided row')} will be kept for later.`}</span>
        <Button variant="primary" disabled={busy && !outlook} icon={<ArrowRight size={17} aria-hidden />} onClick={save}>{tally.import ? `Import ${plural(tally.import, 'row')}` : 'Finish'}</Button>
      </footer>
    </section>
  )
}

export function Balances({ report, open = [] }: { report: Pick<ImportPreview['report'], 'accounts' | 'reconciliations'>; /** Accounts whose balance depends on an answer that is still missing. */ open?: string[] }) {
  return (
    <ul className="im-balances">
      {report.accounts.map((a) => (
        <li key={a.accountId}>
          <span className="grow"><span className="strong">{a.name}</span> {a.isNew && <Badge tone="accent">New</Badge>}{!a.startKnown && <span className="hint">The starting balance is unknown, so this counts only what was imported.</span>}</span>
          <span className="im-change">{!a.isNew && <><Money value={a.before} className="text-3" /><ArrowRight size={14} aria-label="becomes" /></>}{open.includes(a.accountId) ? <span className="text-3">Depends on your answer</span> : <Money value={a.after} className="strong" />}</span>
          {report.reconciliations.filter((r) => !open.includes(a.accountId) && r.accountId === a.accountId).map((r, i) => <Agreement key={i} r={r} />)}
        </li>
      ))}
    </ul>
  )
}

function Agreement({ r }: { r: Reconciliation }) {
  const hidden = usePrivacy()
  const { money } = useMoneyText()
  if (!r.difference) return <p className="im-agree text-positive"><Tick size={15} aria-hidden />Agrees with the balance of <Masked>{money(r.stated)}</Masked> stated for {fmtDate(r.date)}</p>
  return (
    <div className="im-agree is-off">
      <p className="text-warning"><Scale size={15} aria-hidden /><Masked>The file states {money(r.stated)} for {fmtDate(r.date)}, and Ledgerly has {money(r.calculated)}. The difference is {money(Math.abs(r.difference))}.</Masked></p>
      {r.causes.slice(0, 3).map((c) => <p key={c.text} className="hint"><Masked>{hidden ? hideNumbers(c.text) : c.text}</Masked></p>)}
    </div>
  )
}

interface ListProps { plan: ImportPlan; list: PlanItem[]; items: Record<string, Decision>; onSet: (changes: Record<string, Decision | null>) => void }
const lineOf = (plan: ImportPlan, i: PlanItem) => { const row = sourceRow(plan.batch, i); return row && described(i.kind, row) }

function Transfers({ plan, list, items, onSet }: ListProps) {
  const target = useTarget()
  const accounts = useLedger((s) => s.accounts)
  const [all, setAll] = useState(false)
  const name = (id: string | undefined) => accounts.find((a) => a.id === id)?.name ?? plan.accounts.find((a) => a.accountId === id)?.account?.name ?? 'another account'
  const byKey = useMemo(() => new Map(plan.items.map((i) => [i.key, i])), [plan])
  const pick = (i: PlanItem, joined: boolean) => {
    const t = i.transfer!
    onSet({ [i.key]: joined ? { do: 'pair', with: t.key ?? t.target!.id } : { do: 'import' }, ...(t.key && byKey.get(t.key)?.action === 'create' ? { [t.key]: joined ? null : { do: 'import' } } : {}) })
  }
  const shown = all ? list : list.slice(0, 5)
  return (
    <div className="stack-sm">
      <div className="between"><h3>Money moved between your accounts?</h3>{list.length > 2 && <span className="row"><Button size="sm" onClick={() => onSet(Object.fromEntries(list.map((i) => [i.key, { do: 'pair' as const, with: i.transfer!.key ?? i.transfer!.target!.id }])))}>All are transfers</Button></span>}</div>
      <p className="hint">A transfer is counted once, and as neither income nor spending.</p>
      <div className={all ? 'im-scroll' : 'stack-sm'}>
        {shown.map((i) => {
          const d = lineOf(plan, i)!
          const twin = i.transfer!.key ? byKey.get(i.transfer!.key) : undefined
          const o = twin ? lineOf(plan, twin) : target(i.transfer!.target, i.transfer!.accountId)
          const answer = items[i.key]?.do
          return (
            <div key={i.key} className="im-question">
              <div className="grow">
                <p><b>{d.title}</b> in {name(i.accountId)} on {fmtDate(d.date)}</p>
                <p><b>{o?.title}</b> in {name(i.transfer!.accountId)}{o ? ` on ${fmtDate(o.date)}` : ''}</p>
                {i.transfer!.others > 0 && <p className="hint">{plural(i.transfer!.others, 'other row')} with this amount could also fit.</p>}
              </div>
              <Money value={Math.abs(d.amount ?? 0)} className="strong" />
              <Segmented size="sm" label={`Is ${d.title} a transfer`} value={answer === 'pair' ? 'pair' : answer === 'import' ? 'apart' : ('' as 'pair')} onChange={(v) => pick(i, v === 'pair')} options={[{ value: 'pair', label: 'One transfer' }, { value: 'apart', label: 'Two entries' }]} />
            </div>
          )
        })}
      </div>
      {list.length > 5 && !all && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {list.length}</Button>}
    </div>
  )
}

const OUTCOME = { import: ['Import', 'positive'], match: ['Same entry', 'info'], skip: ['Left out', 'neutral'], later: ['For later', 'warning'], problem: ['Not possible', 'negative'] } as const

function Review({ plan, list, items, onSet }: ListProps) {
  const [active, setActive] = useState(() => list.find((i) => !items[i.key])?.key ?? list[0].key)
  const item = list.find((i) => i.key === active) ?? list[0]
  const target = useTarget()
  const groups = useMemo(() => {
    const m = new Map<Reason, PlanItem[]>()
    for (const i of list) if (!items[i.key] && i.reason) { const l = m.get(i.reason); if (l) l.push(i); else m.set(i.reason, [i]) }
    return [...m].filter(([, l]) => l.length > 1)
  }, [list, items])
  const all = (l: PlanItem[], d: (i: PlanItem) => Decision) => onSet(Object.fromEntries(l.map((i) => [i.key, d(i)])))
  const same = (i: PlanItem): Decision => ({ do: 'match', targetId: targetOf(i)! })
  const choose = (d: Decision | null) => {
    onSet({ [item.key]: d })
    const at = list.indexOf(item)
    const next = [...list.slice(at + 1), ...list.slice(0, at)].find((i) => !items[i.key])
    if (d && next) setActive(next.key)
  }
  return (
    <div className="stack-sm">
      {groups.map(([reason, l]) => {
        const pairs = l.every(targetOf) && reason !== 'uncertain'
        return (
          <div key={reason} className="im-bulk">
            <span className="grow">{l.length.toLocaleString('en-US')} rows {REASON[reason] ?? messageOf(reason).toLowerCase()}</span>
            {pairs && reason !== 'balance-conflict' && l.every((i) => i.kind !== 'removal') && <Button size="sm" onClick={() => all(l, same)}>All are the same</Button>}
            {!l.some((i) => needsCash(plan, i) || needsDirection(i) === 'choose') && l.every((i) => i.kind !== 'removal') && <Button size="sm" onClick={() => all(l, (i) => (reason === 'uncertain' && targetOf(i) ? same(i) : { do: 'import' }))}>{reason === 'balance-conflict' ? 'Use the new ones' : pairs ? 'All are separate' : 'Import all'}</Button>}
            <Button size="sm" variant="ghost" onClick={() => all(l, () => ({ do: 'skip' }))}>Leave all out</Button>
          </div>
        )
      })}
      <div className="im-review">
        <WindowList
          rows={list} height={58} label="Rows to decide" keyOf={(i) => i.key} className="is-picker"
          render={(i) => {
            const d = lineOf(plan, i) ?? (() => { const t = target(i.target, i.accountId); return { date: t?.date ?? plan.today, title: t?.title ?? 'Removed entry', detail: [], amount: t?.amount } })()
            const [text, tone] = OUTCOME[outcomeOf(i, items[i.key])]
            return <button type="button" className="im-pick" aria-current={i.key === item.key} onClick={() => setActive(i.key)}><Line d={d} badge={items[i.key] ? <Badge tone={tone}>{text}</Badge> : undefined} /></button>
          }}
        />
        <Compare key={item.key} plan={plan} item={item} decision={items[item.key]} onDecide={choose} />
      </div>
    </div>
  )
}

function Incoming({ plan, list, items, onSet }: ListProps) {
  const { accounts, categories } = useLedgerData()
  const many = plan.accounts.filter((a) => a.rows).length > 1
  const names = useMemo(() => new Map([...accounts, ...plan.accounts.flatMap((a) => (a.account ? [a.account] : []))].map((a) => [a.id, a.name])), [accounts, plan])
  const cats = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories])
  const on = list.filter((i) => items[i.key]?.do !== 'skip').length
  if (!list.length) return <EmptyState compact title="Nothing new">Everything in this file is already in Ledgerly.</EmptyState>
  return (
    <div className="stack-sm">
      <Checkbox checked={on === list.length} indeterminate={on > 0} label="Import all of these" onChange={(v) => onSet(Object.fromEntries(list.map((i) => [i.key, v ? null : { do: 'skip' as const }])))} />
      <WindowList
        rows={list} height={56} tall={62} label="Rows to import" keyOf={(i) => i.key}
        render={(i) => {
          const d = lineOf(plan, i)!
          const row = i.draft?.row
          const to = items[i.key]?.do === 'pair' || i.transfer?.state === 'certain'
          const what = to ? `Transfer with ${names.get(i.transfer!.accountId) ?? 'another account'}` : row && 'payee' in row ? (row.splits?.length ? 'Split' : row.categoryId ? cats.get(row.categoryId) : 'No category yet') : ''
          return (
            <Line
              d={d} lead={<Checkbox hideLabel label={`Import ${d.title}, ${fmtDate(d.date)}`} checked={items[i.key]?.do !== 'skip'} onChange={(v) => onSet({ [i.key]: v ? null : { do: 'skip' } })} />}
              sub={[what, i.action === 'update' ? i.message : '', many ? names.get(i.accountId ?? '') : '', ...d.detail].filter(Boolean).join(' · ')}
              badge={i.action === 'update' ? <Badge tone="info">Update</Badge> : undefined}
            />
          )
        }}
      />
    </div>
  )
}

function Skipped({ plan, list, items, onSet }: ListProps) {
  return (
    <WindowList
      rows={list} height={56} tall={62} label="Rows already in Ledgerly" keyOf={(i) => i.key}
      render={(i) => (
        <Line d={lineOf(plan, i) ?? { date: plan.today, title: 'Removed entry', detail: [] }} sub={i.message ?? 'Already imported.'} badge={i.action === 'match' && i.kind !== 'removal' ? undefined : <Badge>Skipped</Badge>}>
          {i.action === 'match' && <Button size="sm" variant="ghost" onClick={() => onSet({ [i.key]: items[i.key] ? null : { do: 'import' } })}>{items[i.key]?.do === 'import' ? 'Will be added' : 'Add anyway'}</Button>}
        </Line>
      )}
    />
  )
}

function Problems({ plan, list }: { plan: ImportPlan; list: PlanItem[] }) {
  const rows = [...list.map((i) => ({ d: lineOf(plan, i), message: i.message ?? '', at: sourceRow(plan.batch, i)?.location })), ...plan.batch.errors.map((e) => ({ d: undefined, message: e.message, at: e.location }))]
  return (
    <WindowList
      rows={rows} height={56} tall={62} label="Rows that cannot be imported" keyOf={(_, i) => String(i)}
      render={(r) => <div className="im-line"><span className="grow im-line-main"><span className="truncate strong">{r.d && !/not valid|missing/.test(r.message) ? r.d.title : r.at?.page ? `Page ${r.at.page}` : r.at?.row ? `Line ${r.at.row}` : 'Row'}</span><span className="hint truncate" title={r.message}>{r.message}</span></span></div>}
    />
  )
}
