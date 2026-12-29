import { useMemo, useState } from 'react'
import { fmtDate, parts } from '@/core/dates'
import { newId, useLedger } from '@/core/store'
import { movement, scheduleOf } from '@/core/ledger'
import type { Frequency, ISODate, Recurring, RecurringFields, TxType } from '@/core/types'
import { useToday } from './hooks'
import { saveRecurring } from './recurring'
import { href } from './router'
import { isDebt, otherDayOf, postedDates, previewDates, resolveSchedule } from '@/engine'
import { AccountIcon, Button, CategoryIcon, DatePicker, Dialog, EmptyState, FREQUENCY_LABELS, LinkButton, MoneyInput, Segmented, Select, Switch, TextArea, TextField } from '@/ui'
import './recurring-dialog.css'

const ordinal = (n: number) => `${n}${n > 3 && n < 21 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
const DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: i === 30 ? 'Last day (31st)' : ordinal(i + 1) }))
const FREQUENCIES = (Object.keys(FREQUENCY_LABELS) as Frequency[]).map((value) => ({ value, label: FREQUENCY_LABELS[value] }))

export interface RecurringDialogProps {
  /** Edit this item; omit to add one. */
  item?: Recurring
  defaults?: RecurringFields
  /** Existing transactions to link when adding a detected item. */
  linkIds?: string[]
  onClose: () => void
}

export function RecurringDialog({ item, defaults, linkIds, onClose }: RecurringDialogProps) {
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  const transactions = useLedger((s) => s.transactions)
  const today = useToday()
  const usable = useMemo(() => accounts.filter((a) => !a.archived || a.id === item?.accountId || a.id === item?.toAccountId).sort((a, b) => a.order - b.order), [accounts, item])
  const [seed] = useState<RecurringFields>(() => ({
    type: 'expense', frequency: 'monthly', nextDate: today, accountId: (usable.find((a) => a.kind === 'checking') ?? usable.find((a) => !isDebt(a.kind)) ?? usable[0])?.id,
    ...defaults, ...item,
  }))
  const [type, setType] = useState<TxType>(seed.type!)
  const [name, setName] = useState(seed.name ?? '')
  const [amount, setAmount] = useState<number | null>(seed.amount ?? null)
  const [accountId, setAccount] = useState(seed.accountId)
  const [toAccountId, setTo] = useState(seed.toAccountId)
  const [categoryId, setCategory] = useState(seed.categoryId)
  const [frequency, setFrequency] = useState<Frequency>(seed.frequency!)
  const [nextDate, setNext] = useState<ISODate>(seed.nextDate!)
  const [otherDay, setOther] = useState(() => otherDayOf({ startDate: seed.nextDate!, ...seed } as Recurring))
  const [endDate, setEnd] = useState<ISODate | undefined>(seed.endDate)
  const [autopay, setAutopay] = useState(seed.autopay ?? false)
  const [isSubscription, setSubscription] = useState(seed.isSubscription ?? false)
  const [notes, setNotes] = useState(seed.notes ?? '')
  const [tried, setTried] = useState(false)

  const pickNext = (d: ISODate) => {
    // Moving to the other half of the month swaps the two days instead of making them equal.
    if (frequency === 'semimonthly' && parts(d).d === otherDay) setOther(parts(nextDate).d)
    setNext(d)
  }
  const pickFrequency = (f: Frequency) => {
    setFrequency(f)
    if (f === 'semimonthly' && item?.frequency !== 'semimonthly') setOther(otherDayOf({ startDate: nextDate, frequency: 'monthly' } as Recurring))
  }

  // A suggestion's own anchor day is worth keeping, just like that of a saved item.
  const anchor = item ?? (defaults?.startDate ? ({ id: '', ...defaults } as Recurring) : undefined)
  const schedule = resolveSchedule({ frequency, nextDate, otherDay }, anchor)
  const draft = { ...schedule, id: item?.id ?? '', endDate } as Recurring
  const dates = previewDates(draft)
  const missed = autopay && !item?.paused ? previewDates(draft, 60).filter((d) => d <= today).length : 0
  const errors = {
    amount: amount === null ? 'Enter an amount.' : amount <= 0 ? 'Enter an amount above zero.' : null,
    name: name.trim() ? null : 'Enter a name.',
    account: accountId ? null : 'Choose an account.',
    to: type !== 'transfer' ? null : !toAccountId ? 'Choose where the money goes.' : toAccountId === accountId ? 'Choose a different account.' : null,
    next: item && postedDates({ transactions }, item.id).has(nextDate) ? `${fmtDate(nextDate)} is already recorded. Choose another date.` : null,
    other: frequency === 'semimonthly' && parts(nextDate).d === otherDay ? 'Choose a different day from the next date.' : null,
    end: endDate && endDate < nextDate && (endDate !== item?.endDate || nextDate !== item?.nextDate) ? 'The end date must be on or after the next date.' : null,
  }
  const show = (e: string | null) => (tried ? e : null)

  const submit = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    saveRecurring({
      id: item?.id ?? newId(), name: name.trim(), ...movement(type, toAccountId), amount: amount!, accountId: accountId!,
      ...(type !== 'transfer' && categoryId ? { categoryId } : {}),
      ...scheduleOf(frequency, schedule.secondDay), startDate: schedule.startDate, nextDate,
      ...(endDate ? { endDate } : {}), autopay, isSubscription: type === 'expense' && isSubscription, paused: item?.paused ?? false,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    }, !item, linkIds)
    onClose()
  }

  const accountOptions = usable.map((a) => ({ value: a.id, label: a.name, description: a.institution || undefined, icon: <AccountIcon account={a} size="sm" /> }))
  const kind = type === 'income' ? 'income' : 'expense'
  const categoryOptions = [
    { value: '', label: 'Uncategorised', icon: <CategoryIcon size="sm" /> },
    ...categories.filter((c) => c.kind === kind && (!c.archived || c.id === item?.categoryId)).map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" /> })),
  ]
  const title = item ? `Edit ${item.name}` : 'New recurring payment'
  if (!usable.length)
    return (
      <Dialog open onClose={onClose} title={title}>
        <EmptyState compact title="Add an account first" action={<LinkButton variant="primary" href={href('accounts')} onClick={onClose}>Go to accounts</LinkButton>}>
          Recurring payments need an account to come from or go to.
        </EmptyState>
      </Dialog>
    )
  return (
    <Dialog
      open onClose={onClose} title={title} onSubmit={submit} closeOnBackdrop={false} size="lg"
      footer={<><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{item ? 'Save changes' : 'Add recurring payment'}</Button></>}
    >
      <div className="stack">
        <Segmented
          block label="Type" value={type} onChange={(t) => { if ((t === 'income') !== (type === 'income')) setCategory(undefined); setType(t) }}
          options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' }]}
        />
        <div className="form-grid">
          <TextField label="Name" value={name} onChange={setName} error={show(errors.name)} maxLength={80} placeholder={type === 'income' ? 'Employer or source' : type === 'transfer' ? 'Card payment, savings' : 'Merchant or bill'} />
          <MoneyInput label="Amount" value={amount} onChange={setAmount} error={show(errors.amount)} hint={type === 'expense' ? 'You can change it each time you pay.' : undefined} />
          <Select label={type === 'transfer' ? 'From account' : type === 'income' ? 'Paid into' : 'Paid from'} value={accountId} onChange={setAccount} options={accountOptions} error={show(errors.account)} />
          {type === 'transfer'
            ? <Select label="To account" value={toAccountId} onChange={setTo} options={accountOptions} error={show(errors.to)} />
            : <Select label="Category" value={categoryId ?? ''} onChange={(v) => setCategory(v || undefined)} options={categoryOptions} />}
          <Select label="Repeats" value={frequency} onChange={pickFrequency} options={FREQUENCIES} />
          <DatePicker label="Next date" value={nextDate} onChange={pickNext} error={errors.next} />
          {frequency === 'semimonthly' && <Select label="And on the" value={String(otherDay)} onChange={(v) => setOther(Number(v))} options={DAY_OPTIONS} searchable={false} error={errors.other} />}
          <DatePicker label="Ends" value={endDate} onChange={setEnd} onClear={() => setEnd(undefined)} placeholder="Never" error={errors.end} />
        </div>
        {!errors.other && dates.length > 0 && <p className="hint rec-preview">Next dates: {dates.map(fmtDate).join(', ')}{endDate && dates.length < 3 ? ', then it ends' : ''}</p>}
        <Switch
          label="Autopay" checked={autopay} onChange={setAutopay}
          description={missed ? `Recorded automatically when due. ${missed} due ${missed === 1 ? 'date' : 'dates'} up to today will be recorded when you save.` : 'Recorded automatically when due. Leave off to confirm each one yourself.'}
        />
        {type === 'expense' && <Switch label="Subscription" checked={isSubscription} onChange={setSubscription} description="Listed with subscriptions and their yearly cost." />}
        <TextArea label="Notes" value={notes} onChange={setNotes} rows={2} />
      </div>
    </Dialog>
  )
}
