import { Check } from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { useToday } from '@/app'
import { GoalScene } from '@/charts'
import { addDays } from '@/core/dates'
import { newId } from '@/core/store'
import type { Cents, Goal, GoalScene as Scene } from '@/core/types'
import { goalStatus, isDebt } from '@/engine'
import { AccountIcon, Button, DatePicker, Dialog, MoneyInput, Select, Switch, TextField, useMoneyText } from '@/ui'
import { lowestSaved, plural, saveGoalChanges, statusText } from './logic'
import { save } from './save'
import { useLedgerData } from './use-ledger-data'

const SCENES: { value: Scene; label: string }[] = [
  { value: 'mountain', label: 'Mountains' }, { value: 'japan', label: 'Japan' }, { value: 'beach', label: 'Beach' }, { value: 'home', label: 'Home' },
  { value: 'car', label: 'Car' }, { value: 'laptop', label: 'Laptop' }, { value: 'graduation', label: 'Graduation' }, { value: 'lighthouse', label: 'Lighthouse' },
]

function ScenePicker({ value, onChange }: { value: Scene; onChange: (s: Scene) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const i = (SCENES.findIndex((s) => s.value === value) + step + SCENES.length) % SCENES.length
    onChange(SCENES[i].value)
    ref.current?.querySelectorAll<HTMLElement>('[role=radio]')[i]?.focus()
  }
  return (
    <div className="field">
      <span className="field-label" id="gl-scene-label">Picture</span>
      <div className="gl-scenes" role="radiogroup" aria-labelledby="gl-scene-label" ref={ref} onKeyDown={onKeyDown}>
        {SCENES.map((s) => (
          <button key={s.value} type="button" role="radio" aria-checked={s.value === value} aria-label={s.label} tabIndex={s.value === value ? 0 : -1} onClick={() => onChange(s.value)}>
            <GoalScene scene={s.value} scrim={false} />
            {s.value === value && <Check size={14} strokeWidth={3} aria-hidden />}
          </button>
        ))}
      </div>
    </div>
  )
}

export function GoalForm({ goal, onClose, onCreated }: { goal?: Goal; onClose: () => void; onCreated?: (id: string) => void }) {
  const today = useToday()
  const data = useLedgerData()
  const text = useMoneyText()
  const [name, setName] = useState(goal?.name ?? '')
  const [description, setDescription] = useState(goal?.description ?? '')
  const [scene, setScene] = useState<Scene>(goal?.scene ?? 'mountain')
  const [target, setTarget] = useState<Cents | null>(goal?.target ?? null)
  const [starting, setStarting] = useState<Cents | null>(goal?.startingAmount ?? null)
  const [startDate, setStartDate] = useState(goal?.startDate ?? today)
  const [monthly, setMonthly] = useState<Cents | null>(goal?.monthly ?? null)
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? null)
  const [accountId, setAccountId] = useState(goal?.accountId ?? '')
  const [emergency, setEmergency] = useState(!!goal?.isEmergencyFund)
  const [tried, setTried] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [id] = useState(() => goal?.id ?? newId())

  const next: Goal = {
    ...goal, id, name: name.trim(), description: description.trim() || undefined, scene, target: target ?? 0, startingAmount: starting ?? 0, startDate,
    monthly: monthly ?? 0, targetDate: targetDate ?? undefined, accountId: accountId || undefined, isEmergencyFund: emergency || undefined,
    contributions: goal?.contributions ?? [], archived: goal?.archived ?? false,
    order: goal?.order ?? data.goals.reduce((m, g) => Math.max(m, g.order + 1), 0),
  }
  const errors = {
    name: next.name ? null : 'Give your goal a name.',
    target: next.target > 0 ? null : 'Enter a target above zero.',
    starting: lowestSaved(next) >= 0 ? null : 'Withdrawals from this goal depend on a higher starting amount.',
    targetDate: targetDate && targetDate <= today && targetDate !== goal?.targetDate ? 'Pick a date in the future.' : null,
  }
  const status = goalStatus(next, today)
  const needed = targetDate && targetDate > today ? status.requiredMonthly : null
  const accounts = data.accounts.filter((a) => a.id === goal?.accountId || (!a.archived && !isDebt(a.kind) && a.kind !== 'asset')).sort((a, b) => a.order - b.order)
  const other = data.goals.find((g) => g.isEmergencyFund && g.id !== id)
  const touch = <T,>(set: (v: T) => void) => (v: T) => { setDirty(true); set(v) }

  const submit = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    save(goal ? 'Edit goal' : 'Create goal', saveGoalChanges(next, data.goals), goal ? `${next.name} updated` : `${next.name} created`)
    onClose()
    if (!goal) onCreated?.(id)
  }
  const show = (e: string | null) => (tried ? e : null)
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} size="lg" closeOnBackdrop={!dirty} title={goal ? 'Edit goal' : 'New goal'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{goal ? 'Save' : 'Create goal'}</Button></>}
    >
      <div className="form-grid">
        <TextField label="Name" className="span" autoFocus value={name} onChange={touch(setName)} error={show(errors.name)} placeholder="Summer trip" maxLength={60} />
        <TextField label="Description" className="span" value={description} onChange={touch(setDescription)} placeholder="Optional" maxLength={120} />
        <div className="span"><ScenePicker value={scene} onChange={touch(setScene)} /></div>
        <MoneyInput label="Target" value={target} onChange={touch(setTarget)} error={show(errors.target)} />
        <MoneyInput label="Monthly amount" value={monthly} onChange={touch(setMonthly)} hint={needed && needed !== next.monthly ? `${text.money0(needed)} a month would meet your date` : 'What you plan to set aside'} />
        <MoneyInput label={goal ? 'Starting amount' : 'Already saved'} value={starting} onChange={touch(setStarting)} error={show(errors.starting)} />
        <DatePicker label="Target date" value={targetDate} onChange={touch(setTargetDate)} onClear={() => { setDirty(true); setTargetDate(null) }} min={addDays(today, 1)} placeholder="No date" error={show(errors.targetDate)} />
        <Select
          label="Linked account" value={accountId} onChange={touch(setAccountId)} hint="Where the money is kept"
          options={[{ value: '', label: 'No account' }, ...accounts.map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" /> }))]}
        />
        {goal && <DatePicker label="Started on" value={startDate} max={today} onChange={touch(setStartDate)} />}
        <div className="span">
          <Switch
            checked={emergency} onChange={touch(setEmergency)} label="This is my emergency fund"
            description={emergency && other ? `Replaces ${other.name} as your emergency fund.` : 'Shows how many months of outgoings it would cover.'}
          />
        </div>
        {next.target > 0 && (
          <p className="span gl-preview" role="status">
            {statusText(status)}
            {status.monthsLeft ? `. That is ${plural(status.monthsLeft, 'month')} from now.` : '.'}
          </p>
        )}
      </div>
    </Dialog>
  )
}
