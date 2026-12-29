import { ArrowRight, Ban, Check, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Pencil, Plus, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hideNumbers } from '@/core/money'
import { fmtDate, todayISO } from '@/core/dates'
import type { Cents, ISODate } from '@/core/types'
import { plural } from '@/core/text'
import type { SourceTransaction } from '@/integrations/core'
import type { ReviewItem, UnreadLine } from '@/integrations/pdf/types'
import { Badge, Button, DatePicker, Dialog, IconButton, Masked, Money, MoneyInput, Segmented, TextField, useMoneyText, usePrivacy } from '@/ui'
import { toDecimal } from '../investments/activity'
import { patchJob, planJob, type Job } from './flow'
import { addsUp, isClear, patchRow, rowsOf, statementKey, type Fixes, type Mark, type RowKind, type SourceRow } from './logic'
import { openPdf, type OpenPdf } from './page-image'
import { Amount, described, Facts, Notes, Notice } from './parts'
import { Unread } from './Preview'

const kindOf = (key: string) => key.split(':')[0] as RowKind
const GROUPS: Record<RowKind, string> = { transaction: 'transactions', activity: 'investment entries', holding: 'holdings', balance: 'balances', retirement: 'sets of plan details' }

/** The page beside what was read from it. Nothing counts as certain until the user says so. */
export function Statement({ job }: { job: Job }) {
  const review = job.statement!
  const raw = job.raw!
  const { marks, fixes } = job
  const hidden = usePrivacy()
  const { money } = useMoneyText()
  const [page, setPage] = useState(() => review.pages.find((p) => p.items.length)?.page ?? 1)
  const [active, setActive] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ key?: string; line?: UnreadLine; page?: number } | null>(null)
  const list = useRef<HTMLUListElement>(null)

  const items = useMemo(() => review.pages.flatMap((p) => p.items.map((i) => ({ ...i, key: statementKey(i), page: p.page }))), [review])
  const added = useMemo(() => raw.transactions.flatMap((t, i) => (items.some((x) => x.key === `transaction:${i}`) ? [] : [{ key: `transaction:${i}`, page: t.location?.page ?? 1 }])), [raw, items])
  const keys = useMemo(() => [...new Set([...items.map((i) => i.key), ...added.map((a) => a.key)])], [items, added])
  const open = keys.filter((k) => !marks[k])
  const rowOf = (key: string): SourceRow => patchRow(rowsOf(raw, kindOf(key))[Number(key.split(':')[1])], fixes[key])
  const mark = (list: string[], m: Mark | null) => patchJob(job.id, (j) => {
    const next = { ...j.marks }
    for (const k of list) if (m) next[k] = m
    else delete next[k]
    return { marks: next }
  })
  const here = review.pages.find((p) => p.page === page)!
  const shown = items.filter((i) => i.page === page)
  const onPage = [...new Map(shown.map((i) => [i.key, i])).values()]
  const pageKeys = [...onPage.map((i) => i.key), ...added.filter((a) => a.page === page).map((a) => a.key)]
  const openHere = pageKeys.filter((k) => !marks[k])
  // Doubtful ones are confirmed one by one.
  const clearHere = openHere.filter((k) => { const i = onPage.find((x) => x.key === k); return !i || isClear(i) })
  const pick = (key: string, scroll: boolean) => {
    setActive(key)
    if (scroll) requestAnimationFrame(() => list.current?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
  }
  /** Confirms one, then moves to the next open one. */
  const settle = (key: string, m: Mark) => {
    mark([key], m)
    const rest = [...pageKeys, ...keys].filter((k) => k !== key && !marks[k])
    if (!rest.length) return setActive(null)
    if (!pageKeys.includes(rest[0])) setPage(items.find((i) => i.key === rest[0])?.page ?? page)
    pick(rest[0], true)
  }
  const groups = (['transaction', 'activity', 'holding', 'balance', 'retirement'] as const).flatMap((kind) => {
    const clear = items.filter((i) => kindOf(i.key) === kind && !marks[i.key] && isClear(i)).map((i) => i.key)
    const list = [...new Set(clear)]
    return list.length > 1 ? [{ kind, list }] : []
  })
  const balanced = review.statements.length > 0 && review.statements.every(addsUp)
  const scans = review.pages.filter((p) => p.source === 'ocr' || p.source === 'text-over-scan').length

  return (
    <section className="card im-card">
      <header className="im-head">
        <div className="grow"><h2 className="section-title">Compare with the statement</h2><p className="text-2 truncate">{job.name}</p></div>
        <span className="text-2" aria-live="polite">{open.length ? `${plural(open.length, 'item')} to confirm` : 'All checked'}</span>
      </header>
      <div className="im-body">
        <div className="im-statements">
          {review.statements.map((s, i) => {
            const account = raw.accounts.find((a) => a.externalId === s.account)
            return (
              <div key={i} className="im-statement">
                <p className="strong">{account?.name ?? 'Statement'}{account?.mask && !account.name.includes(account.mask) ? ` ••${account.mask}` : ''}</p>
                <Facts items={[
                  ['Period', s.from || s.to ? `${s.from ? fmtDate(s.from) : 'Unknown'} to ${s.to ? fmtDate(s.to) : 'unknown'}` : 'Unknown'],
                  ['Opening balance', s.opening !== undefined ? <Money value={s.opening} /> : 'Unknown'], ['Closing balance', s.closing !== undefined ? <Money value={s.closing} /> : 'Unknown'],
                  ...s.facts.filter((f) => f.amount !== undefined || f.percent).slice(0, 6).map((f) => [f.label, f.amount !== undefined ? <Money key="v" value={f.amount} /> : `${f.percent}%`] as const),
                ]} />
                {s.checks.length ? (
                  <ul className="im-checks">
                    {s.checks.map((c, n) => <li key={n} className={c.agrees ? 'text-positive' : 'text-negative'}>{c.agrees ? <CircleCheck size={15} aria-hidden /> : <CircleAlert size={15} aria-hidden />}<span><Masked>{hidden ? hideNumbers(c.message) : c.message} {c.agrees ? 'It agrees.' : `Expected ${money(c.expected)}, found ${money(c.actual)}.`}</Masked></span></li>)}
                  </ul>
                ) : <p className="hint">The statement prints no totals to check the rows against.</p>}
              </div>
            )
          })}
        </div>
        {scans > 0 && <Notice tone="warning"><p>{scans === 1 ? 'One page is a scan' : `${scans} pages are scans`}, so letters and digits can be misread. Compare every amount with the image.</p></Notice>}
        <Notes list={raw.warnings} />
        {groups.length > 0 && (
          <div className="im-toolbar">
            <span className="text-2">{balanced ? 'The rows add up to the printed totals.' : 'These were read clearly. Compare them with the page first.'}</span>
            {groups.map((g) => <Button key={g.kind} size="sm" icon={<Check size={15} aria-hidden />} onClick={() => mark(g.list, 'ok')}>Confirm {g.list.length} clear {GROUPS[g.kind]}</Button>)}
          </div>
        )}

        <div className="im-compare">
          <div className="im-page">
            <div className="im-page-nav">
              <IconButton size="sm" label="Previous page" icon={<ChevronLeft size={17} />} disabled={page === 1} onClick={() => setPage(page - 1)} />
              <span className="text-2">Page {page} of {review.pages.length}</span>
              <IconButton size="sm" label="Next page" icon={<ChevronRight size={17} />} disabled={page === review.pages.length} onClick={() => setPage(page + 1)} />
              <span className="grow" />
              <span className="legend im-l-open">To confirm</span><span className="legend im-l-ok">Confirmed</span><span className="legend im-l-unread">Not read</span>
            </div>
            <PageImage job={job} page={page} ratio={here.width / here.height} hidden={hidden}>
              {onPage.flatMap((i) => i.boxes.filter((b) => b.page === page).map((b, n) => (
                <button
                  key={i.key + n} type="button" className={`im-box is-${marks[i.key] ?? 'open'} ${active === i.key ? 'is-active' : ''}`} style={place(b, here)} tabIndex={-1}
                  aria-label={`Show ${described(kindOf(i.key), rowOf(i.key)).title}`} onClick={() => pick(i.key, true)}
                />
              )))}
              {here.unread.map((u, n) => <span key={`u${n}`} className="im-box is-unread" style={place(u.box, here)} title={u.reason} />)}
            </PageImage>
          </div>
          <div className="im-items">
            {pageKeys.length > 0 && <div className="im-items-head"><span className="grow strong">On this page</span>{clearHere.length > 1 && <Button size="sm" variant="ghost" onClick={() => mark(clearHere, 'ok')}>{clearHere.length === openHere.length ? `Confirm all ${clearHere.length}` : `Confirm the ${clearHere.length} clear ones`}</Button>}</div>}
            {!pageKeys.length && !here.unread.length && <p className="text-2 im-none">{here.source === 'unread' ? 'This page could not be read.' : here.source === 'blank' ? 'This page is blank.' : 'Nothing to import was found on this page.'}</p>}
            <ul ref={list}>
              {pageKeys.map((key) => {
                const item = onPage.find((i) => i.key === key)
                return <Item key={key} id={key} item={item} row={rowOf(key)} mark={marks[key]} active={active === key} hidden={hidden} fixed={!!fixes[key]} onPick={() => pick(key, false)} onOk={() => settle(key, 'ok')} onSkip={() => settle(key, 'skip')} onReset={() => mark([key], null)} onEdit={() => setEditing({ key })} />
              })}
            </ul>
            {here.unread.length > 0 && (
              <details className="im-unread" open={here.unread.length < 6}>
                <summary>{plural(here.unread.length, 'line')} not read on this page</summary>
                <ul>
                  {here.unread.map((u, n) => (
                    <li key={n}><div className="grow"><p className="im-source"><Masked>{hidden ? hideNumbers(u.text) : u.text}</Masked></p><p className="hint">{u.reason}</p></div><Button size="sm" variant="ghost" icon={<Plus size={15} aria-hidden />} onClick={() => setEditing({ line: u, page })}>Add</Button></li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
        <Unread errors={raw.errors} />
      </div>
      <footer className="im-foot">
        <span className="text-2 grow">{open.length > 0 && `${plural(open.length, 'unconfirmed item')} will not be imported now. You can decide in the next steps or later.`}</span>
        <Button variant="primary" icon={<ArrowRight size={17} aria-hidden />} onClick={() => void planJob(job.id)}>Continue</Button>
      </footer>
      {editing && <Fix job={job} target={editing} row={editing.key ? rowOf(editing.key) : undefined} onClose={() => setEditing(null)} />}
    </section>
  )
}

const place = (b: { x: number; y: number; width: number; height: number }, page: { width: number; height: number }) => ({
  left: `${((b.x - 3) / page.width) * 100}%`, top: `${((b.y - 2) / page.height) * 100}%`, width: `${((b.width + 6) / page.width) * 100}%`, height: `${((b.height + 4) / page.height) * 100}%`,
})

function PageImage({ job, page, ratio, hidden, children }: { job: Job; page: number; ratio: number; hidden: boolean; children: React.ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<OpenPdf | null>(null)
  const [error, setError] = useState(false)
  const { bytes, password } = job
  useEffect(() => {
    let gone = false
    let doc: OpenPdf | undefined
    openPdf(bytes!, password).then((d) => { doc = d; if (gone) d.close(); else setPdf(d) }, () => { if (!gone) setError(true) })
    return () => { gone = true; doc?.close() }
  }, [bytes, password])
  useEffect(() => {
    const el = canvas.current
    if (!pdf || !el) return
    let current = true
    pdf.draw(page, el, el.clientWidth).then(() => { if (current) setError(false) }, () => { if (current) setError(true) })
    return () => { current = false }
  }, [pdf, page])
  return (
    <div className="im-canvas" style={{ aspectRatio: ratio }}>
      <canvas ref={canvas} className={hidden ? 'is-blurred' : ''} role="img" aria-label={`Image of page ${page}`} />
      {error && <p className="im-canvas-note">The image of this page could not be drawn. The text that was read is listed beside it.</p>}
      {hidden && <p className="im-canvas-note">Amounts are hidden. Show them to compare the page.</p>}
      {children}
    </div>
  )
}

function Item({ id, item, row, mark, active, hidden, fixed, onPick, onOk, onSkip, onReset, onEdit }: {
  id: string; item?: ReviewItem; row: SourceRow; mark?: Mark; active: boolean; hidden: boolean; fixed: boolean
  onPick: () => void; onOk: () => void; onSkip: () => void; onReset: () => void; onEdit: () => void
}) {
  const d = described(kindOf(id), row)
  const clear = item ? isClear(item) : true
  return (
    <li data-key={id} className={`im-item is-${mark ?? 'open'} ${active ? 'is-active' : ''}`}>
      <button type="button" className="im-item-main" aria-pressed={active} aria-label={`${d.title}, show on the page`} onClick={onPick}>
        <span className="grow">
          <span className="truncate strong">{d.title}</span>
          <span className="hint">{[fmtDate(d.date), ...d.detail].join(' · ')}</span>
        </span>
        <span className="im-line-amount"><Amount d={d} /></span>
      </button>
      {!mark && (row.warnings ?? []).map((w) => <p key={w} className="hint text-warning">{w}</p>)}
      {active && item && <p className="im-source"><Masked>{hidden ? hideNumbers(item.text) : item.text}</Masked></p>}
      <div className="im-item-acts">
        {mark === 'ok' ? <Badge tone="positive" icon={<Check size={14} />}>{fixed ? 'Corrected' : 'Confirmed'}</Badge> : mark === 'skip' ? <Badge icon={<Ban size={14} />}>Left out</Badge> : !clear && <Badge tone="warning">Uncertain</Badge>}
        <span className="grow" />
        {mark ? <IconButton size="sm" label={`Decide again about ${d.title}`} icon={<Undo2 size={15} />} onClick={onReset} /> : (
          <>
            <IconButton size="sm" label={`Leave out ${d.title}`} icon={<Ban size={15} />} onClick={onSkip} />
            {kindOf(id) !== 'retirement' && <IconButton size="sm" label={`Correct ${d.title}`} icon={<Pencil size={15} />} onClick={onEdit} />}
            <Button size="sm" icon={<Check size={15} aria-hidden />} aria-label={`Confirm ${d.title}`} onClick={onOk}>Confirm</Button>
          </>
        )}
      </div>
    </li>
  )
}

/** Corrects a misread value, or adds a line that was not read. The original text is kept either way. */
function Fix({ job, target, row, onClose }: { job: Job; target: { key?: string; line?: UnreadLine; page?: number }; row?: SourceRow; onClose: () => void }) {
  const kind = target.key ? kindOf(target.key) : 'transaction'
  const r = row as Record<string, unknown> | undefined
  const [date, setDate] = useState<ISODate | null>((r?.date as ISODate) ?? null)
  const [text, setText] = useState<string>((r?.description as string) ?? target.line?.text ?? '')
  const amountField = kind === 'transaction' ? 'amount' : kind === 'activity' ? 'cash' : kind === 'holding' ? 'value' : 'balance'
  const start = r?.[amountField] as Cents | undefined
  const [amount, setAmount] = useState<Cents | null>(start === undefined ? null : kind === 'transaction' ? Math.abs(start) : start)
  const [way, setWay] = useState<'in' | 'out'>(start !== undefined && start > 0 ? 'in' : 'out')
  const [quantity, setQuantity] = useState((r?.quantity as string) ?? '')
  const [price, setPrice] = useState((r?.price as string) ?? '')
  const [tried, setTried] = useState(false)
  const shares = kind === 'activity' || kind === 'holding'
  const [q, p] = [quantity.trim() ? toDecimal(quantity) : undefined, price.trim() ? toDecimal(price) : undefined]
  const needsAmount = kind === 'transaction' || kind === 'balance'
  const bad = !date || (needsAmount && amount === null) || (kind === 'transaction' && !text.trim()) || q === null || p === null || (kind === 'holding' && q === undefined && amount === null)
  const save = () => {
    setTried(true)
    if (bad) return
    const value = amount === null ? undefined : kind === 'transaction' ? (way === 'in' ? amount : -amount) || 0 : amount
    if (target.key) {
      const fix: Fixes[string] = { date, [amountField]: value, ...(kind === 'transaction' || kind === 'activity' ? { description: text.trim() } : {}), ...(kind === 'transaction' && text.trim() !== r?.description ? { merchant: undefined } : {}), ...(shares ? { quantity: q ?? undefined, price: p ?? undefined } : {}) } as Fixes[string]
      patchJob(job.id, (j) => ({ fixes: { ...j.fixes, [target.key!]: fix }, marks: { ...j.marks, [target.key!]: 'ok' } }))
    } else {
      const line = target.line!
      const near = job.raw!.transactions.find((t) => t.location?.page === target.page)?.account ?? job.raw!.accounts[0]?.externalId
      const t: SourceTransaction = { ...(near ? { account: near } : {}), date: date!, amount: value!, description: text.trim(), original: { text: line.text, note: 'Added by hand from a line that was not read' }, location: { file: job.name, page: target.page } }
      patchJob(job.id, (j) => ({
        raw: { ...j.raw!, transactions: [...j.raw!.transactions, t] }, marks: { ...j.marks, [`transaction:${j.raw!.transactions.length}`]: 'ok' },
        statement: { ...j.statement!, pages: j.statement!.pages.map((pg) => (pg.page === target.page ? { ...pg, unread: pg.unread.filter((u) => u !== line) } : pg)) },
      }))
    }
    onClose()
  }
  return (
    <Dialog open onClose={onClose} onSubmit={save} closeOnBackdrop={false} title={target.key ? 'Correct what was read' : 'Add this line as a transaction'} footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{target.key ? 'Save and confirm' : 'Add'}</Button></>}>
      <div className="stack-sm">
        {target.line && <p className="im-source">{target.line.text}</p>}
        {(kind === 'transaction' || kind === 'activity') && <TextField label="Description" value={text} onChange={setText} error={tried && !text.trim() && kind === 'transaction' ? 'Enter a description' : undefined} />}
        {kind === 'transaction' && <Segmented label="Direction" value={way} onChange={setWay} options={[{ value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }]} />}
        <div className="form-grid">
          <DatePicker label="Date" value={date} max={todayISO()} onChange={setDate} error={tried && !date ? 'Choose a date' : undefined} />
          <MoneyInput
            label={kind === 'activity' ? 'Effect on cash' : kind === 'holding' ? 'Market value' : kind === 'balance' ? 'Balance' : 'Amount'} value={amount} onChange={setAmount} allowNegative={kind !== 'transaction'}
            error={tried && needsAmount && amount === null ? 'Enter an amount' : undefined} hint={kind === 'activity' ? 'Negative when money leaves. Leave empty if unknown.' : kind === 'holding' ? 'Leave empty if unknown.' : undefined}
          />
          {shares && <TextField label="Shares" value={quantity} inputMode="decimal" onChange={setQuantity} error={q === null ? 'Enter a number' : undefined} />}
          {shares && <TextField label="Price per share" value={price} inputMode="decimal" onChange={setPrice} error={p === null ? 'Enter a number' : undefined} />}
        </div>
      </div>
    </Dialog>
  )
}
