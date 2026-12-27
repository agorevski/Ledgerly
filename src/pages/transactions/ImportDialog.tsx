import { CircleCheckBig, FileText, FileUp } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { href, navigate, useToday, type ImportDialogProps } from '@/app'
import { fmtDate } from '@/core/dates'
import { put, snapshot, useLedger } from '@/core/store'
import type { Account, Category, Cents } from '@/core/types'
import {
  analyzeCsv, csvToDrafts, decodeFile, detectFormat, parseImportFile, prepareImport, toTransactions, type CsvMapping, type DateOrder, type ImportRow,
} from '@/data/import'
import { openingChanges, planOpenings } from '@/data/opening'
import { Badge, Button, CategoryIcon, Checkbox, confirm, Dialog, EmptyState, Money, Segmented, Select, Switch, toast, type SelectOption } from '@/ui'
import { openingResult, undecided, type OpeningChoices } from './opening'
import { OpeningNote } from './OpeningNote'
import { accountOption, byOrder, categoryOption, count } from './shared'
import './transactions.css'
import { useWindowed } from './useWindowed'

const MAX_BYTES = 20 * 1024 * 1024
const ORDERS: { value: DateOrder; label: string }[] = [
  { value: 'mdy', label: 'Month, day, year' }, { value: 'dmy', label: 'Day, month, year' }, { value: 'ymd', label: 'Year, month, day' },
]
const TRANSFER = 'transfer:'

interface Source { name: string; text: string }
interface Result { imported: number; moneyIn: Cents; moneyOut: Cents; skipped: number; unread: number; uncategorised: number; accountId: string; balances: string[]; undo: () => void }

export default function ImportDialog({ onClose }: ImportDialogProps) {
  const { accounts } = useLedger()
  const usable = useMemo(() => accounts.filter((a) => !a.archived && a.kind !== 'asset').sort(byOrder), [accounts])
  const [source, setSource] = useState<Source | null>(null)
  if (!usable.length) {
    return (
      <Dialog open onClose={onClose} title="Import transactions">
        <EmptyState compact title="Add an account first" action={<Button variant="primary" onClick={() => { onClose(); navigate(href('accounts')) }}>Go to accounts</Button>}>
          Imported transactions need an account to go into.
        </EmptyState>
      </Dialog>
    )
  }
  return source
    ? <Flow source={source} accounts={usable} onBack={() => setSource(null)} onClose={onClose} />
    : <ChooseFile onChoose={setSource} onClose={onClose} />
}

function ChooseFile({ onChoose, onClose }: { onChoose: (source: Source) => void; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const read = async (file: File | undefined) => {
    if (!file) return
    setError(null)
    if (file.size > MAX_BYTES) return setError('This file is larger than 20 MB. Export a shorter period from your bank.')
    try {
      const text = decodeFile(await file.arrayBuffer())
      if (!text.trim()) return setError('This file is empty.')
      if (text.slice(0, 4000).includes('\0') || text.startsWith('%PDF')) return setError('This is not a CSV, OFX, QFX or QIF file.')
      onChoose({ name: file.name, text })
    } catch {
      setError('This file could not be read. Try downloading it from your bank again.')
    }
  }
  return (
    <Dialog open onClose={onClose} title="Import transactions" description="The file is read on this device and never uploaded." footer={<Button onClick={onClose}>Cancel</Button>}>
      <button
        type="button" data-autofocus className={`tx-drop ${over ? 'is-over' : ''}`} onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]) }}
      >
        <FileUp size={26} strokeWidth={1.6} aria-hidden />
        <span className="strong">Choose a file, or drop it here</span>
        <span className="hint">CSV, OFX, QFX or QIF</span>
      </button>
      <input ref={input} type="file" hidden accept=".csv,.tsv,.txt,.ofx,.qfx,.qif" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = '' }} />
      {error && <p className="field-error" role="alert" style={{ marginTop: 12 }}>{error}</p>}
    </Dialog>
  )
}

function Flow({ source, accounts, onBack, onClose }: { source: Source; accounts: Account[]; onBack: () => void; onClose: () => void }) {
  const ledger = useLedger()
  const today = useToday()
  const csv = detectFormat(source.name, source.text) === 'csv'
  const fallbackDateOrder = ledger.settings.locale.endsWith('US') ? 'mdy' as const : 'dmy' as const
  const analysis = useMemo(() => (csv ? analyzeCsv(source.text, { fallbackDateOrder }) : null), [csv, source, fallbackDateOrder])
  const [mapping, setMapping] = useState<CsvMapping | null>(analysis?.mapping ?? null)
  const [dateOrder, setDateOrder] = useState<DateOrder | undefined>()
  const [accountId, setAccountId] = useState(accounts.length === 1 ? accounts[0].id : '')
  const [part, setPart] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [rows, setRows] = useState<ImportRow[] | null>(null)
  const [openings, setOpenings] = useState<OpeningChoices>({})
  const [result, setResult] = useState<Result | null>(null)

  const parsed = useMemo(() => parseImportFile(source.name, source.text, { dateOrder, fallbackDateOrder }), [source, dateOrder, fallbackDateOrder])
  const pair = !!mapping && (mapping.debit !== undefined || mapping.credit !== undefined)
  const mapped = !mapping || (mapping.date >= 0 && mapping.payee >= 0 && (pair || mapping.amount !== undefined))
  const { drafts, errors } = useMemo(() => {
    if (analysis && mapping) return mapped ? csvToDrafts(analysis.table, mapping) : { drafts: [], errors: [] }
    return parsed
  }, [analysis, mapping, mapped, parsed])
  const parts = parsed.sourceAccounts
  const chosenPart = parts.length > 1 ? part ?? parts[0] : null
  const wanted = useMemo(() => (chosenPart === null ? drafts : drafts.filter((d) => d.sourceAccount === chosenPart)), [drafts, chosenPart])

  const leave = async () => {
    if (result || (await confirm({ title: 'Stop this import?', message: 'Nothing has been added yet.', confirmLabel: 'Stop import', cancelLabel: 'Keep going' }))) onClose()
  }
  const title = result ? 'Import finished' : rows ? 'Review transactions' : 'Import transactions'

  if (result) return <Summary result={result} title={title} onClose={onClose} />
  if (rows) {
    const save = () => {
      const transactions = toTransactions(rows, { accountId, categories: ledger.categories, now: Date.now() })
      const store = useLedger.getState()
      const data = snapshot(store)
      const changes = transactions.map((after) => ({ after }))
      const plans = planOpenings(data, changes, today)
      store.commit(`Import ${count(transactions.length)}`, [...transactions.map((t) => put('transactions', t)), ...openingChanges(data, changes, plans, openings)]).catch(() => undefined)
      const batch = useLedger.getState().past.at(-1)
      const chosen = rows.filter((r) => r.selected)
      setResult({
        imported: transactions.length, accountId, balances: openingResult(plans, openings), skipped: rows.length - chosen.length, unread: errors.length,
        moneyIn: chosen.reduce((s, r) => s + Math.max(0, r.draft.amount), 0), moneyOut: chosen.reduce((s, r) => s - Math.min(0, r.draft.amount), 0),
        uncategorised: transactions.filter((t) => t.type !== 'transfer' && !t.categoryId && !t.splits?.length).length,
        undo: () => {
          if (useLedger.getState().past.at(-1) !== batch) return void toast({ message: 'You have made other changes since. Undo those first.', tone: 'info' })
          useLedger.getState().undo()
          toast('Import undone')
          onClose()
        },
      })
    }
    return <Review title={title} rows={rows} setRows={setRows} accountId={accountId} unread={errors} openings={openings} onOpenings={setOpenings} onBack={() => setRows(null)} onSave={save} onClose={() => void leave()} />
  }

  const next = () => {
    setTried(true)
    if (!accountId || !mapped || !wanted.length) return
    setRows(prepareImport(wanted, accountId, ledger))
  }
  const columns: SelectOption[] = (analysis?.headers ?? []).map((label, i) => ({ value: String(i), label }))
  const optional = [{ value: '', label: 'Not in this file' }, ...columns]
  const show = (i: number | undefined) => (i === undefined || i < 0 ? null : String(i))
  const map = (patch: Partial<CsvMapping>) => setMapping((m) => {
    const merged = { ...m!, ...patch }
    return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as unknown as CsvMapping
  })
  const index = (v: string) => (v === '' ? undefined : Number(v))
  const missing = (bad: boolean) => (tried && bad ? 'Choose a column' : undefined)
  const warnings = csv
    ? [analysis!.suggestInvert && !mapping!.invert && 'Most amounts are positive. If this is a card statement, turn on Reverse signs below.', analysis!.dateOrderAmbiguous && 'The dates could be read as month first or day first. Check the order below.'].filter((w): w is string => !!w)
    : parsed.warnings
  return (
    <Dialog
      open onClose={() => void leave()} title={title} size="lg" onSubmit={next}
      footer={<><Button variant="ghost" onClick={onBack}>Back</Button><span className="grow" /><Button type="submit" variant="primary">Review {wanted.length ? count(wanted.length) : 'transactions'}</Button></>}
    >
      <div className="stack-sm">
        <div className="tx-import-file"><FileText size={18} className="text-3" aria-hidden /><span className="grow truncate">{source.name}</span><Badge>{csv ? 'CSV' : parsed.format === 'ofx' ? 'OFX' : 'QIF'}</Badge></div>
        <Select label="Import into" placeholder="Choose an account" value={accountId || null} onChange={setAccountId} options={accounts.map((a) => accountOption(a))} error={tried && !accountId ? 'Choose an account' : undefined} />
        {parts.length > 1 && <Select label="Account in the file" value={chosenPart} onChange={setPart} options={parts.map((p) => ({ value: p, label: p }))} hint="Import the others afterwards, one at a time." />}
        {warnings.length > 0 && <div className="tx-notes">{warnings.map((w) => <p key={w}>{w}</p>)}</div>}
        {mapping && (
          <>
            <div className="form-grid">
              <Select label="Date" value={show(mapping.date)} options={columns} error={missing(mapping.date < 0)} onChange={(v) => map({ date: Number(v) })} />
              <Select label="Merchant" value={show(mapping.payee)} options={columns} error={missing(mapping.payee < 0)} onChange={(v) => map({ payee: Number(v) })} />
            </div>
            <Segmented
              className="tx-seg" label="How amounts are listed" value={pair ? 'pair' : 'one'} options={[{ value: 'one', label: 'One amount column' }, { value: 'pair', label: 'Money in and out' }]}
              onChange={(v) => map(v === 'pair' ? { debit: mapping.amount ?? 0, credit: mapping.amount ?? 0, amount: undefined, type: undefined } : { amount: mapping.debit ?? mapping.credit, debit: undefined, credit: undefined })}
            />
            <div className="form-grid">
              {pair ? (
                <>
                  <Select label="Money out" value={show(mapping.debit)} options={columns} onChange={(v) => map({ debit: Number(v) })} />
                  <Select label="Money in" value={show(mapping.credit)} options={columns} onChange={(v) => map({ credit: Number(v) })} />
                </>
              ) : <Select label="Amount" value={show(mapping.amount)} options={columns} error={missing(mapping.amount === undefined)} onChange={(v) => map({ amount: Number(v), type: undefined })} />}
              <Select label="Category" value={show(mapping.category) ?? ''} options={optional} onChange={(v) => map({ category: index(v) })} />
              <Select label="Notes" value={show(mapping.memo) ?? ''} options={optional} onChange={(v) => map({ memo: index(v) })} />
              <Select label="Date order" value={mapping.dateOrder} options={ORDERS} onChange={(v) => map({ dateOrder: v })} />
            </div>
            <Switch label="Reverse signs" description="For card statements that list purchases as positive amounts." checked={mapping.invert} onChange={(invert) => map({ invert })} />
          </>
        )}
        {!csv && parsed.format === 'qif' && <Select label="Date order" value={dateOrder ?? parsed.dateOrder} options={ORDERS} onChange={setDateOrder} />}
        {wanted.length > 0 ? (
          <div className="field">
            <span className="field-label">First rows, as Ledgerly reads them</span>
            <div className="tx-sample">
              {wanted.slice(0, 3).map((d) => <div key={d.line}><span className="text-2 num">{fmtDate(d.date)}</span><span className="truncate">{d.payee}</span><Money value={d.amount} sign="always" tone="income" /></div>)}
            </div>
          </div>
        ) : mapped && <div className="tx-notes is-error" role="alert"><p>No transactions could be read. {csv ? 'Check the columns and the date order.' : 'Try exporting the file again.'}</p></div>}
        <Problems errors={errors} />
      </div>
    </Dialog>
  )
}

function Problems({ errors }: { errors: { line: number; message: string }[] }) {
  if (!errors.length) return null
  return (
    <details className="tx-problems text-2">
      <summary>{count(errors.length, 'row')} could not be read and will be left out</summary>
      <ul>{errors.slice(0, 100).map((e, i) => <li key={i}>Line {e.line}: {e.message}</li>)}{errors.length > 100 && <li>and {errors.length - 100} more</li>}</ul>
    </details>
  )
}

const STATUS = {
  new: { label: 'New', tone: 'positive' }, possible: { label: 'Possible', tone: 'warning' }, imported: { label: 'Duplicate', tone: 'neutral' },
} as const
type View = 'all' | keyof typeof STATUS

function Review({ title, rows, setRows, accountId, unread, openings, onOpenings, onBack, onSave, onClose }: {
  title: string; rows: ImportRow[]; setRows: (rows: ImportRow[]) => void; accountId: string; unread: { line: number; message: string }[]
  openings: OpeningChoices; onOpenings: (choices: OpeningChoices) => void; onBack: () => void; onSave: () => void; onClose: () => void
}) {
  const ledger = useLedger()
  const { categories, accounts, transactions } = ledger
  const today = useToday()
  const [tried, setTried] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>('all')
  const saving = useRef(false)
  const tally = useMemo(() => {
    const n = { all: rows.length, new: 0, possible: 0, imported: 0 }
    for (const r of rows) n[r.status]++
    return n
  }, [rows])
  const shown = useMemo(() => rows.flatMap((r, i) => (view === 'all' || r.status === view ? [i] : [])), [rows, view])
  const options = useMemo(() => {
    const of = (kind: Category['kind'], group: string) => categories.filter((c) => c.kind === kind && !c.archived).map((c) => categoryOption(c, group))
    const none: SelectOption = { value: '', label: 'Uncategorised', icon: <CategoryIcon size="sm" /> }
    const transfers = accounts.filter((a) => a.id !== accountId && !a.archived).sort(byOrder)
    const move = (word: string) => transfers.map((a) => ({ ...accountOption(a, 'Transfers'), value: TRANSFER + a.id, label: `${word} ${a.name}` }))
    return {
      out: [none, ...of('expense', 'Expenses'), ...move('To')],
      in: [none, ...of('income', 'Income'), ...of('expense', 'Refunds'), ...move('From')],
    }
  }, [categories, accounts, accountId])
  const matches = useMemo(() => {
    const ids = new Set(rows.map((r) => r.duplicateOf))
    return new Map(transactions.filter((t) => ids.has(t.id)).map((t) => [t.id, t]))
  }, [rows, transactions])
  const mobile = window.innerWidth <= 700
  const { ref, start, end, before, after } = useWindowed<HTMLUListElement>(shown.length, mobile ? 96 : 56, 4)
  const update = (i: number, patch: Partial<ImportRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const choosable = shown.filter((i) => rows[i].status !== 'imported')
  const on = choosable.filter((i) => rows[i].selected).length
  const setAll = (selected: boolean) => { const set = new Set(choosable); setRows(rows.map((r, i) => (set.has(i) ? { ...r, selected } : r))) }
  const total = rows.filter((r) => r.selected).length
  const plans = useMemo(
    () => planOpenings(ledger, toTransactions(rows, { accountId, categories, now: 0 }).map((after) => ({ after })), today),
    [ledger, rows, accountId, categories, today],
  )
  const save = () => {
    if (saving.current) return
    if (undecided(plans, openings)) {
      setTried(true)
      requestAnimationFrame(() => top.current?.querySelector<HTMLElement>('.tx-opening [aria-invalid]')?.focus())
      return
    }
    saving.current = true
    onSave()
  }
  return (
    <Dialog
      open onClose={onClose} title={title} size="xl" description={accounts.find((a) => a.id === accountId)?.name}
      footer={
        <>
          <Button variant="ghost" onClick={onBack}>Back</Button><span className="grow" />
          <Button variant="primary" disabled={!total} onClick={save}>{total ? `Import ${count(total)}` : 'Nothing selected'}</Button>
        </>
      }
    >
      <div ref={top} className="stack-sm">
        <OpeningNote plans={plans} choices={openings} onChange={onOpenings} tried={tried} />
        <Segmented
          className="tx-seg" label="Show" size="sm" value={view} onChange={setView}
          options={([['all', 'All'], ['new', 'New'], ['possible', 'Possible duplicates'], ['imported', 'Duplicates']] as const).map(([value, label]) => ({ value, label: `${label} ${tally[value]}`, disabled: value !== 'all' && !tally[value] }))}
        />
        {tally.possible > 0 && <p className="hint">Possible duplicates match an amount you already have within a few days. Tick them only if they are separate transactions.</p>}
        <Checkbox checked={choosable.length > 0 && on === choosable.length} indeterminate={on > 0} disabled={!choosable.length} onChange={setAll} label="Select all shown" />
        <div className="tx-preview" data-scroll>
          <ul ref={ref} style={{ paddingTop: before, paddingBottom: after }}>
            {shown.slice(start, end).map((i) => {
              const r = rows[i]
              const d = r.draft
              const match = matches.get(r.duplicateOf ?? '')
              const status = STATUS[r.status]
              const list = d.amount > 0 ? options.in : options.out
              const note = match && r.status === 'possible' ? `Like ${match.payee} on ${fmtDate(match.date)}` : d.memo
              return (
                <li key={`${d.line}-${i}`} className={r.selected ? '' : 'is-off'}>
                  <Checkbox checked={r.selected} disabled={r.status === 'imported'} hideLabel label={`Import ${d.payee}, ${fmtDate(d.date)}`} onChange={(selected) => update(i, { selected })} />
                  <span className="num text-sm tx-p-date">{fmtDate(d.date)}</span>
                  <span className="tx-p-payee grow"><span className="truncate strong" style={{ display: 'block' }} title={d.payee}>{d.payee}</span>{(note || mobile) && <span className="hint truncate" title={note}>{[mobile && fmtDate(d.date), note].filter(Boolean).join(' · ')}</span>}</span>
                  <span className="tx-p-category">
                    <Select
                      label={`Category for ${d.payee}`} hideLabel searchable disabled={r.status === 'imported'}
                      value={r.transferAccountId ? TRANSFER + r.transferAccountId : r.categoryId ?? ''}
                      options={d.splits?.length ? [{ value: '', label: `Split, ${d.splits.length} lines` }, ...list.slice(1)] : list}
                      onChange={(v) => update(i, v.startsWith(TRANSFER) ? { transferAccountId: v.slice(TRANSFER.length), categoryId: undefined } : { categoryId: v || undefined, transferAccountId: undefined })}
                    />
                  </span>
                  <span className="tx-p-status"><Badge tone={status.tone}>{status.label}</Badge></span>
                  <span className="t-right strong tx-p-amount"><Money value={d.amount} sign="always" tone="income" /></span>
                </li>
              )
            })}
          </ul>
        </div>
        <Problems errors={unread} />
      </div>
    </Dialog>
  )
}

function Summary({ result: r, title, onClose }: { result: Result; title: string; onClose: () => void }) {
  const see = () => { onClose(); navigate(href('transactions', [], { account: r.accountId })) }
  return (
    <Dialog
      open onClose={onClose} title={title}
      footer={<><Button variant="ghost" onClick={r.undo}>Undo import</Button><span className="grow" /><Button onClick={see}>View transactions</Button><Button variant="primary" data-autofocus onClick={onClose}>Done</Button></>}
    >
      <div className="tx-done" role="status">
        <CircleCheckBig size={34} strokeWidth={1.6} aria-hidden />
        <h3>{count(r.imported)} added</h3>
        <dl>
          <dt className="text-2">Money in</dt><dd><Money value={r.moneyIn} /></dd>
          <dt className="text-2">Money out</dt><dd><Money value={r.moneyOut} /></dd>
          {r.skipped > 0 && <><dt className="text-2">Left out by you or as duplicates</dt><dd>{r.skipped}</dd></>}
          {r.unread > 0 && <><dt className="text-2">Rows that could not be read</dt><dd>{r.unread}</dd></>}
          {r.uncategorised > 0 && <><dt className="text-2">Still uncategorised</dt><dd>{r.uncategorised}</dd></>}
        </dl>
        {r.balances.map((text) => <p key={text} className="tx-done-note text-2">{text}</p>)}
      </div>
    </Dialog>
  )
}
