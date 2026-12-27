import { useState } from 'react'
import { useToday } from '@/app'
import { newId, put } from '@/core/store'
import type { Cents, Goal } from '@/core/types'
import { balances, goalSaved, goalStatus } from '@/engine'
import { Button, DatePicker, Dialog, MoneyInput, Segmented, TextField, useMoneyText } from '@/ui'
import { Callout } from '../cash-flow/Callout'
import { lowestSaved, overcommitted, withContribution, type Contribution } from './logic'
import { save } from './save'
import { useLedgerData } from './use-ledger-data'

export type Mode = 'add' | 'withdraw'

export function ContributionDialog({ goal, mode: initial, entry, onClose }: { goal: Goal; mode: Mode; entry?: Contribution; onClose: () => void }) {
  const today = useToday()
  const data = useLedgerData()
  const text = useMoneyText()
  const [mode, setMode] = useState<Mode>(entry ? (entry.amount < 0 ? 'withdraw' : 'add') : initial)
  const [amount, setAmount] = useState<Cents | null>(entry ? Math.abs(entry.amount) : null)
  const [date, setDate] = useState(entry?.date ?? today)
  const [note, setNote] = useState(entry?.note ?? '')
  const [tried, setTried] = useState(false)

  const without = entry ? { ...goal, contributions: goal.contributions.filter((c) => c.id !== entry.id) } : goal
  const available = goalSaved(without, date)
  const signed = (mode === 'add' ? 1 : -1) * (amount ?? 0)
  const [id] = useState(() => entry?.id ?? newId())
  const next = withContribution(without, { id, date, amount: signed, ...(note.trim() ? { note: note.trim() } : {}) })
  const error = !amount ? 'Enter an amount above zero.'
    : lowestSaved(next) >= 0 ? null
    : mode === 'withdraw' ? `Only ${text.money(Math.max(0, available))} was set aside on this date, or later withdrawals depend on it.`
    : 'Later withdrawals depend on this amount, so it cannot be that low.'
  const remaining = Math.max(0, goal.target - goalSaved(without, today))
  const account = data.accounts.find((a) => a.id === goal.accountId)
  const over = overcommitted(data.goals.map((g) => goalStatus(g.id === goal.id ? next : g, today)), balances(data, today)).find((o) => o.accountId === goal.accountId)
  const quick = mode === 'add'
    ? [{ label: 'Monthly amount', value: goal.monthly }, { label: 'All that is left', value: remaining }]
    : [{ label: 'Everything', value: Math.max(0, available) }]

  const submit = () => {
    setTried(true)
    if (error) return
    const finished = goalSaved(goal, today) < goal.target && goalSaved(next, today) >= goal.target
    save(
      entry ? 'Edit goal contribution' : mode === 'add' ? 'Add to goal' : 'Take out of goal', [put('goals', next)],
      finished ? `${goal.name} is fully funded` : entry ? 'Entry updated' : mode === 'add' ? `Added to ${goal.name}` : `Taken out of ${goal.name}`,
    )
    onClose()
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={!amount} size="sm" title={`${mode === 'add' ? 'Add money to' : 'Take money out of'} ${goal.name}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{entry ? 'Save' : mode === 'add' ? 'Set aside' : 'Take out'}</Button></>}
    >
      <div className="stack-sm">
        <Segmented<Mode> block label="Direction" value={mode} onChange={setMode} options={[{ value: 'add', label: 'Add' }, { value: 'withdraw', label: 'Take out' }]} />
        <MoneyInput label="Amount" hideLabel size="hero" autoFocus data-autofocus="" value={amount} onChange={setAmount} error={tried ? error : null} />
        <div className="gl-quick">
          {quick.filter((q) => q.value > 0).map((q) => <Button key={q.label} size="sm" onClick={() => setAmount(q.value)}>{q.label}, {text.money0(q.value)}</Button>)}
        </div>
        <DatePicker label="Date" value={date} max={today} onChange={setDate} />
        <TextField label="Note" value={note} onChange={setNote} placeholder="Optional" maxLength={120} />
        {over && mode === 'add' && account && amount
          ? <Callout tone="warning" title={`More than ${account.name} holds`}>Goals linked to it would add up to {text.money0(over.saved)}, and its balance is {text.money0(over.balance)}.</Callout>
          : <Callout>This only {mode === 'add' ? 'earmarks money you already have' : 'frees up earmarked money'}. {account ? `The balance of ${account.name} does not change.` : 'No account balance changes.'}</Callout>}
      </div>
    </Dialog>
  )
}
