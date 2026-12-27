import { ArrowDown, Copy, NotebookPen, Repeat, Split, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { href, navigate, openTransaction, useMedia, useToday, type TransactionDialogProps } from '@/app'
import { fmtDate } from '@/core/dates'
import { newId, put, snapshot, useLedger, type Change } from '@/core/store'
import type { Frequency, Transaction, TxType } from '@/core/types'
import { openingChanges, planOpenings } from '@/data/opening'
import { createCategorizer } from '@/data/import'
import {
  Button, confirm, DatePicker, Dialog, EmptyState, IconButton, MoneyInput, Segmented, Select, Switch, TextArea, toastUndo, usePrivacy,
} from '@/ui'
import { allTags } from './filters'
import { remainder, toForm, toRecurring, toTransaction, validateForm, type FormState } from './form'
import { openingResult, sentences, undecided, type OpeningChoices } from './opening'
import { Provenance } from '../integrations/Provenance'
import { OpeningNote } from './OpeningNote'
import { PayeeField } from './PayeeField'
import { accountOption, byOrder, categoryOption, confirmReconciled, deleteTransactions, STATUS_OPTIONS, useLookup } from './shared'
import { SplitEditor } from './SplitEditor'
import { TagInput } from './TagInput'
import './transactions.css'

const TYPES: { value: TxType; label: string }[] = [
  { value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' },
]
const FREQUENCY_LABEL: Record<Frequency, string> = {
  weekly: 'Every week', biweekly: 'Every two weeks', semimonthly: 'Twice a month', monthly: 'Every month', quarterly: 'Every three months', yearly: 'Every year',
}
const REPEATS = [{ value: '' as const, label: 'Does not repeat' }, ...(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((value) => ({ value, label: FREQUENCY_LABEL[value] }))]
const save = (label: string, changes: Change[]) => {
  // The shell reports a failed write.
  useLedger.getState().commit(label, changes).catch(() => undefined)
}

export default function TransactionDialog(props: TransactionDialogProps) {
  const [original] = useState(() => useLedger.getState().transactions.find((t) => t.id === props.id))
  const hasAccounts = useLedger((s) => s.accounts.length > 0)
  const { id, onClose } = props
  const title = id ? 'Edit transaction' : 'Add transaction'
  if (id && original?.id !== id) return <Reopen {...props} />
  if (!hasAccounts) {
    return (
      <Dialog open onClose={onClose} title={title}>
        <EmptyState compact title="Add an account first" action={<Button variant="primary" onClick={() => { onClose(); navigate(href('accounts')) }}>Go to accounts</Button>}>
          Every transaction belongs to an account, such as a checking account or a wallet.
        </EmptyState>
      </Dialog>
    )
  }
  return <Editor key={id ?? 'new'} original={id ? original : undefined} defaults={props.defaults} title={title} onClose={onClose} />
}

/** The request changed to another transaction while the dialog was open, or the transaction is gone. */
function Reopen(props: TransactionDialogProps) {
  const exists = useLedger((s) => s.transactions.some((t) => t.id === props.id))
  if (exists) return <TransactionDialog key={props.id} {...props} />
  return (
    <Dialog open onClose={props.onClose} title="Edit transaction">
      <EmptyState compact title="Transaction not found" action={<Button onClick={props.onClose}>Close</Button>}>It may have been deleted.</EmptyState>
    </Dialog>
  )
}

function Editor({ original, defaults, title, onClose }: { original?: Transaction; defaults?: Partial<Transaction>; title: string; onClose: () => void }) {
  const today = useToday()
  const narrow = useMedia('(max-width: 480px)')
  const privacy = usePrivacy()
  const lookup = useLookup()
  const ledger = useLedger()
  const { accounts, categories, transactions, rules, recurring } = ledger
  const base = original ?? defaults ?? {}
  const [initial] = useState<FormState>(() => {
    const open = accounts.filter((a) => !a.archived).sort(byOrder)
    let latest: Transaction | undefined
    for (const t of transactions) if (t.type === (base.type ?? 'expense') && (!latest || t.createdAt > latest.createdAt)) latest = t
    const usual = open.find((a) => a.id === latest?.accountId) ?? open[0] ?? accounts[0]
    return toForm(base, { date: today, accountId: usual.id })
  })
  const [form, setForm] = useState(initial)
  const [tried, setTried] = useState(false)
  const [openings, setOpenings] = useState<OpeningChoices>({})
  const [details, setDetails] = useState(() => !!(initial.notes || initial.tags.length || base.recurringId))
  /** The category came from the merchant, so another merchant may replace it. */
  const [suggested, setSuggested] = useState(false)
  const busy = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }))
  /** For buttons that disappear when used, so keyboard users keep their place. */
  const focusSoon = (selector: string) => requestAnimationFrame(() => body.current?.querySelector<HTMLElement>(selector)?.focus())

  const categorize = useMemo(() => createCategorizer({ categories, rules, transactions }), [categories, rules, transactions])
  const usualCategory = (payee: string, type = form.type) => {
    if (type === 'transfer' || !payee.trim()) return undefined
    const match = categorize({ payee, amount: type === 'income' ? 1 : -1 })
    const category = match ? lookup.categories.get(match.categoryId) : undefined
    return category?.kind === type ? category : undefined
  }
  const setPayee = (payee: string) => {
    const free = !form.splits.length && (!form.categoryId || suggested)
    const usual = free ? usualCategory(payee) : undefined
    if (free) setSuggested(!!usual)
    set(free ? { payee, categoryId: usual?.id ?? '' } : { payee })
  }
  const setType = (type: TxType) => {
    const keeps = (id: string) => type === 'transfer' || lookup.categories.get(id)?.kind === type
    const kept = keeps(form.categoryId) ? form.categoryId : ''
    const usual = kept || form.splits.length ? undefined : usualCategory(form.payee, type)
    if (usual) setSuggested(true)
    set({
      type, negative: false, categoryId: kept || usual?.id || '',
      splits: form.splits.map((s) => (keeps(s.categoryId) ? s : { ...s, categoryId: '' })),
    })
  }

  const transfer = form.type === 'transfer'
  const errors = tried ? validateForm(form) : {}
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)
  const linked = recurring.find((r) => r.id === base.recurringId)
  const canRepeat = !linked && !form.negative
  const repeat = canRepeat ? form.repeat : ''

  /** Only what moves money: the plan must not wait for a merchant or a category. */
  const plans = useMemo(() => {
    if (!form.amount || !form.accountId || (form.type === 'transfer' && (!form.toAccountId || form.toAccountId === form.accountId))) return []
    const after = toTransaction(form, base, { id: original?.id ?? '', now: 0, accountName: () => undefined })
    return planOpenings(ledger, [{ before: original, after }], today)
  }, [ledger, form, base, original, today])

  /** One question at a time, and no second save while one is open. */
  const guarded = async (fn: () => Promise<void>) => {
    if (busy.current) return
    busy.current = true
    try { await fn() } finally { busy.current = false }
  }
  const discard = () => confirm({ title: 'Discard your changes?', message: 'What you entered has not been saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', tone: 'danger' })
  const close = () => void guarded(async () => { if (!dirty || (await discard())) onClose() })
  const submit = () => void guarded(async () => {
    setTried(true)
    if (Object.keys(validateForm(form)).length) {
      requestAnimationFrame(() => (body.current?.querySelector<HTMLElement>('[aria-invalid]') ?? body.current?.querySelector<HTMLElement>('.tx-splits .select'))?.focus())
      return
    }
    if (original && !dirty) return onClose()
    if (undecided(plans, openings)) {
      requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('.tx-opening [aria-invalid]')?.focus())
      return
    }
    if (original?.status === 'reconciled' && !(await confirmReconciled(1, 1, 'change'))) return
    let row = toTransaction(form, base, { id: original?.id ?? newId(), now: Date.now(), accountName: (id) => lookup.accounts.get(id)?.name })
    const change = [{ before: original, after: row }]
    const data = snapshot()
    const latest = planOpenings(data, change, today)
    const changes: Change[] = openingChanges(data, change, latest, openings)
    if (repeat) {
      const item = toRecurring(row, repeat, form.autopay, newId())
      row = { ...row, recurringId: item.id }
      changes.push(put('recurring', item))
    }
    save(original ? 'Edit transaction' : 'Add transaction', [put('transactions', row), ...changes])
    toastUndo(sentences(original ? 'Changes saved' : repeat ? 'Transaction added, and it will repeat' : 'Transaction added', openingResult(latest, openings)))
    onClose()
  })
  const remove = () => void guarded(async () => {
    if (!original || !(await confirmReconciled(original.status === 'reconciled' ? 1 : 0, 1, 'delete'))) return
    const plans = deleteTransactions('Delete transaction', [original], today)
    toastUndo(sentences('Transaction deleted', openingResult(plans)))
    onClose()
  })
  const duplicate = () => void guarded(async () => {
    if (!original || (dirty && !(await discard()))) return
    const { id: _id, importId: _import, recurringId: _recurring, createdAt: _created, ...copy } = original
    openTransaction({ defaults: { ...copy, date: today, status: 'pending', splits: copy.splits?.map((s) => ({ ...s, id: newId() })) } })
  })

  const submitRef = useRef(submit)
  useEffect(() => { submitRef.current = submit })
  // Capturing, because overlays stop key events from going up to the window. Keys pressed in a list or question on top are left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
      if (e.target !== document.body && !body.current?.closest('.scrim')?.contains(e.target as Node)) return
      e.preventDefault()
      submitRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const accountOptions = useMemo(
    () => accounts.filter((a) => !a.archived || a.id === initial.accountId || a.id === initial.toAccountId).sort(byOrder).map((a) => accountOption(a)),
    [accounts, initial],
  )
  const categoryOptions = useMemo(() => {
    const used = new Set([initial.categoryId, ...initial.splits.map((s) => s.categoryId)])
    return categories.filter((c) => c.kind === form.type && (!c.archived || used.has(c.id))).map((c) => categoryOption(c))
  }, [categories, form.type, initial])
  const tags = useMemo(() => allTags(transactions), [transactions])
  const next = useMemo(() => {
    if (!repeat) return null
    return toRecurring({ id: '', payee: '', amount: 0, accountId: '', tags: [], status: 'pending', createdAt: 0, type: form.type, date: form.date }, repeat, false, '').nextDate
  }, [repeat, form.type, form.date])

  const moneyIn = (form.type === 'income') !== form.negative
  const startSplit = () => {
    set({ splits: [{ id: newId(), categoryId: form.categoryId, amount: null }, { id: newId(), categoryId: '', amount: null }] })
    focusSoon('.tx-split input')
  }
  return (
    <Dialog
      open onClose={close} title={title} onSubmit={submit} className="tx-dialog"
      header={<Segmented label="Type" value={form.type} onChange={setType} options={TYPES} />}
      footer={
        <>
          {original && <Button variant="danger-ghost" icon={<Trash2 size={17} />} onClick={remove}>Delete</Button>}
          {original && <IconButton label="Duplicate" icon={<Copy size={16} />} onClick={duplicate} />}
          <span className="grow" />
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" title="Ctrl or ⌘ + Enter">{original ? (narrow ? 'Save' : 'Save changes') : 'Add'}</Button>
        </>
      }
    >
      <div ref={body} className="tx-form">
        <MoneyInput
          label={form.negative ? 'Refund amount' : 'Amount'} hideLabel size="hero" className="tx-amount" value={form.amount} error={errors.amount}
          sign={transfer ? undefined : moneyIn ? '+' : '−'} tone={!transfer && moneyIn ? 'positive' : undefined}
          data-autofocus={privacy && original ? undefined : ''} onChange={(amount) => set({ amount })}
        />
        <PayeeField
          label={transfer ? 'Description (optional)' : form.type === 'income' ? 'Paid by' : 'Merchant'} value={form.payee} error={errors.payee}
          transactions={transactions} usualCategory={usualCategory} onChange={setPayee}
        />
        {!transfer && (form.splits.length ? (
          <SplitEditor
            splits={form.splits} left={remainder(form)} options={categoryOptions} error={errors.splits}
            onChange={(splits) => set({ splits })} onRemove={() => { set({ splits: [], categoryId: form.splits[0].categoryId }); focusSoon('.tx-form > .field > .select') }}
          />
        ) : (
          <Select
            label="Category" hideLabel placeholder="Category" value={form.categoryId || null} options={categoryOptions}
            hint={suggested && form.categoryId ? 'Suggested from this merchant' : undefined}
            onChange={(categoryId) => { setSuggested(false); set({ categoryId }) }}
          />
        ))}
        <Select label={transfer ? 'From account' : 'Account'} hideLabel placeholder={transfer ? 'From account' : 'Account'} value={form.accountId} options={accountOptions} error={errors.account} onChange={(accountId) => set({ accountId })} />
        {transfer && (
          <>
            <ArrowDown className="tx-arrow" size={16} aria-hidden />
            <Select label="To account" hideLabel placeholder="To account" value={form.toAccountId || null} options={accountOptions} error={errors.toAccount} onChange={(toAccountId) => set({ toAccountId })} />
          </>
        )}
        <div className="tx-pair">
          <DatePicker label="Date" hideLabel value={form.date} onChange={(date) => set({ date })} />
          <Select label="Status" hideLabel value={form.status} options={STATUS_OPTIONS} onChange={(status) => set({ status })} />
        </div>
        {(!original || dirty) && <OpeningNote plans={plans} choices={openings} onChange={setOpenings} tried={tried} />}

        {(!details || !transfer) && (
          <div className="tx-extras">
            {!details && <button type="button" className="tx-more" onClick={() => { setDetails(true); focusSoon('textarea') }}><NotebookPen size={17} strokeWidth={1.75} aria-hidden />Add notes, tags, or a repeat</button>}
            {!transfer && (
              <span className="tx-toggles">
                {!form.splits.length && <button type="button" className="tx-more" onClick={startSplit}><Split size={16} strokeWidth={1.75} aria-hidden />Split</button>}
                {(form.type === 'expense' || form.negative) && (
                  <button type="button" className="tx-more" aria-pressed={form.negative} onClick={() => set({ negative: !form.negative })}>
                    <Undo2 size={16} strokeWidth={1.75} aria-hidden />{form.type === 'income' ? 'Reversal' : 'Refund'}
                  </button>
                )}
              </span>
            )}
          </div>
        )}
        {details && (
          <>
            <TextArea label="Notes" rows={2} value={form.notes} onChange={(notes) => set({ notes })} />
            <TagInput tags={form.tags} text={form.tagText} known={tags} onChange={set} />
            {linked ? (
              <p className="tx-linked"><Repeat size={16} aria-hidden /><span className="grow">{FREQUENCY_LABEL[linked.frequency]}{linked.paused ? ', paused' : `, next on ${fmtDate(linked.nextDate)}`}</span></p>
            ) : canRepeat ? (
              <>
                <Select label="Repeat" value={form.repeat} options={REPEATS} hint={next ? `Next on ${fmtDate(next)}. You can change it later under Recurring payments.` : undefined} onChange={(v) => set({ repeat: v })} />
                {repeat && <Switch label="Post automatically" description="Adds each one on its date without asking." checked={form.autopay} onChange={(autopay) => set({ autopay })} />}
              </>
            ) : <p className="hint">A refund cannot repeat.</p>}
          </>
        )}
        {original && <Provenance targetId={original.id} />}
      </div>
    </Dialog>
  )
}
