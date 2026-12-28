import { CopyPlus, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { memo, useState, type CSSProperties, type ReactNode } from 'react'
import { href } from '@/app'
import { addDays, fmtDate } from '@/core/dates'
import { newId } from '@/core/store'
import type { Cents, ISODate, LedgerData, ScenarioItem } from '@/core/types'
import { debtsFrom, monthlyEquivalent } from '@/engine'
import { Checkbox, DatePicker, FieldRow, Icon, IconButton, Masked, Menu, Money, MoneyInput, Select, Slider, Switch, useMoneyText } from '@/ui'
import { activeSubscriptions, effectiveDate, financing, iconFor, KINDS, roomFor, type DecisionOf, type Kind } from './decisions'
import { addItem, removeItem, updateItem } from './draft'

interface Props<T = ScenarioItem> { item: T; data: LedgerData; today: ISODate; end: ISODate }

/** The range only ever grows while the card is open, so the thumb never jumps mid-drag. */
function useRoom(value: number, max: number) {
  const [room, setRoom] = useState(() => roomFor(value, max))
  const next = Math.max(room, roomFor(value, room))
  if (next !== room) setRoom(next)
  return next
}

function Amount({ label, value, onChange, max, step, color, signed, error, cap }: {
  label: string; value: Cents; onChange: (v: Cents) => void; max: Cents; step: Cents; color: string
  signed?: boolean; error?: string | null
  /** A hard limit for the slider, such as the price for a down payment. */
  cap?: Cents
}) {
  const text = useMoneyText()
  const room = useRoom(value, max)
  const top = cap === undefined ? room : Math.max(cap, step)
  return (
    <div>
      <FieldRow label={label}><MoneyInput label={label} hideLabel value={value} allowNegative={signed} error={error} onChange={(v) => onChange(v ?? 0)} /></FieldRow>
      <Slider label={`${label} slider`} color={color} value={value} min={signed ? -top : 0} max={top} step={step} valueText={signed ? text.moneySigned(value) : text.money(value)} onChange={onChange} />
    </div>
  )
}

function NumberRow({ label, value, onChange, min, max, step, color, format }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; color: string; format: (v: number) => string
}) {
  return (
    <div>
      <FieldRow label={label}><b className="wi-value">{format(value)}</b></FieldRow>
      <Slider label={label} color={color} value={value} min={min} max={Math.max(max, value)} step={step} valueText={format(value)} onChange={onChange} />
    </div>
  )
}

const months = (n: number) => `${n} month${n === 1 ? '' : 's'}`
const percent = (n: number) => `${n.toFixed(1)}%`

function Purchase({ item, set, when, color }: Fields<'purchase'>) {
  const text = useMoneyText()
  const split = item.installments > 1
  const loan = split ? financing(item.price, item.apr, item.installments) : null
  return (
    <>
      <Amount label="Price" color={color} value={item.price} max={400000} step={2500} onChange={(price) => set({ price })} />
      {when('Buy on')}
      <Switch label="Pay in installments" checked={split} onChange={(on) => set({ installments: on ? 12 : 0 })} />
      {loan && (
        <>
          <NumberRow label="Installments" color={color} value={item.installments} min={2} max={48} step={1} format={(n) => `${n} payments`} onChange={(installments) => set({ installments })} />
          <NumberRow label="Interest rate" color={color} value={item.apr} min={0} max={30} step={0.1} format={percent} onChange={(apr) => set({ apr })} />
          <Note>{text.money(loan.payment)} a month{loan.interest > 0 && `, with ${text.money0(loan.interest)} interest in total`}.</Note>
        </>
      )}
    </>
  )
}

function Car({ item, set, when, color }: Fields<'car'>) {
  const text = useMoneyText()
  const principal = Math.max(0, item.price - item.down)
  const loan = financing(principal, item.apr, item.termMonths)
  return (
    <>
      <Amount label="Price" color={color} value={item.price} max={8000000} step={50000} onChange={(price) => set({ price })} />
      <Amount label="Down payment" color={color} value={item.down} max={8000000} cap={item.price} step={10000} error={item.down > item.price ? 'More than the price' : null} onChange={(down) => set({ down })} />
      <NumberRow label="Loan rate" color={color} value={item.apr} min={0} max={15} step={0.1} format={percent} onChange={(apr) => set({ apr })} />
      <NumberRow label="Term" color={color} value={item.termMonths} min={12} max={84} step={6} format={months} onChange={(termMonths) => set({ termMonths })} />
      <Amount label="Fuel, insurance, upkeep per month" color={color} value={item.upkeep} max={50000} step={1000} onChange={(upkeep) => set({ upkeep })} />
      {when('Buy on')}
      <Note>
        {principal > 0
          ? <>{text.money0(loan.payment + item.upkeep)} a month: {text.money0(loan.payment)} for the loan and {text.money0(item.upkeep)} to run it. {text.money0(loan.interest)} interest over the term.</>
          : <>Paid in full. {text.money0(item.upkeep)} a month to run it.</>}
      </Note>
    </>
  )
}

function Cancel({ item, set, when, data }: Fields<'cancel-subscriptions'>) {
  const text = useMoneyText()
  const list = activeSubscriptions(data, item.recurringIds)
  const saved = list.filter((r) => item.recurringIds.includes(r.id)).reduce((s, r) => s + monthlyEquivalent(r), 0)
  if (!list.length) return <Note>No active subscriptions. Mark one under <a className="link" href={href('recurring')}>Recurring payments</a> to use this.</Note>
  return (
    <>
      <div className="wi-subs" role="group" aria-label="Subscriptions to cancel">
        {list.map((r) => (
          <div key={r.id} className="between">
            <Checkbox label={r.name} checked={item.recurringIds.includes(r.id)} onChange={(on) => set({ recurringIds: on ? [...item.recurringIds, r.id] : item.recurringIds.filter((x) => x !== r.id) })} />
            <span className="text-3 text-sm"><Money value={monthlyEquivalent(r)} />/mo</span>
          </div>
        ))}
      </div>
      {when('Cancel from')}
      <Note>{item.recurringIds.length ? `Frees up ${text.money(saved)} a month.` : 'Choose at least one to see a difference.'}</Note>
    </>
  )
}

function SaveMore({ item, set, when, color, data }: Fields<'save-more'>) {
  const goals = data.goals.filter((g) => !g.archived || g.id === item.goalId).sort((a, b) => a.order - b.order)
  return (
    <>
      <Amount label="Extra per month" color={color} value={item.monthly} max={150000} step={1000} onChange={(monthly) => set({ monthly })} />
      <FieldRow label="Goal">
        <Select label="Goal" hideLabel value={item.goalId ?? ''} onChange={(id) => set({ goalId: id || undefined })} options={[{ value: '', label: 'General savings' }, ...goals.map((g) => ({ value: g.id, label: g.name }))]} />
      </FieldRow>
      {when('Start on')}
    </>
  )
}

function ExtraDebt({ item, set, when, color, data, today }: Fields<'extra-debt'>) {
  const text = useMoneyText()
  const debts = debtsFrom(data, today)
  const debt = debts.find((d) => d.id === item.accountId)
  return (
    <>
      <FieldRow label="Debt">
        <Select label="Debt" hideLabel value={item.accountId} placeholder="Choose a debt" onChange={(accountId) => set({ accountId })} options={debts.map((d) => ({ value: d.id, label: d.name, description: `${text.money0(d.balance)} at ${percent(d.apr)}` }))} />
      </FieldRow>
      <Amount label="Extra per month" color={color} value={item.monthly} max={100000} step={1000} onChange={(monthly) => set({ monthly })} />
      <Amount label="One-time payment" color={color} value={item.lumpSum} max={500000} step={5000} onChange={(lumpSum) => set({ lumpSum })} />
      {when('Start on')}
      <Note>{debt ? `You owe ${text.money0(debt.balance)} at ${percent(debt.apr)}.` : 'Nothing is owed on this account, so this changes nothing.'}</Note>
    </>
  )
}

function Change({ item, set, when, color }: Fields<'income-change' | 'expense-change'>) {
  const income = item.kind === 'income-change'
  return (
    <>
      <Amount
        label={income ? 'Change in monthly income' : 'Change in monthly spending'} signed color={color} value={item.monthly} max={income ? 200000 : 100000}
        step={income ? 5000 : 2500} onChange={(monthly) => set({ monthly })}
      />
      {when('Start on')}
      <Note>{income ? 'Use take-home pay. A minus sign means you earn less.' : 'A minus sign means you spend less.'}</Note>
    </>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="wi-note"><Masked>{children}</Masked></p>

type Fields<K extends Kind> = Omit<Props<DecisionOf<K>>, 'end'> & { set: (patch: Partial<DecisionOf<K>>) => void; color: string; when: (label: string) => ReactNode }

function Body({ item, ...rest }: Omit<Fields<Kind>, 'item' | 'set'> & { item: ScenarioItem; set: (patch: Partial<ScenarioItem>) => void }) {
  switch (item.kind) {
    case 'purchase': return <Purchase item={item} {...rest} />
    case 'car': return <Car item={item} {...rest} />
    case 'cancel-subscriptions': return <Cancel item={item} {...rest} />
    case 'save-more': return <SaveMore item={item} {...rest} />
    case 'extra-debt': return <ExtraDebt item={item} {...rest} />
    case 'income-change':
    case 'expense-change': return <Change item={item} {...rest} />
  }
}

export const DecisionCard = memo(function DecisionCard({ item, data, today, end }: Props) {
  const [naming, setNaming] = useState(false)
  const kind = KINDS[item.kind]
  const set = (patch: Partial<ScenarioItem>) => updateItem({ ...item, ...patch } as ScenarioItem)
  const finish = () => { setNaming(false); if (!item.name.trim()) set({ name: kind.name }) }
  const when = (label: string) => (
    <>
      <FieldRow label={label}><DatePicker label={label} hideLabel value={item.date} min={addDays(today, 1)} onChange={(date) => set({ date })} /></FieldRow>
      {item.date <= today && <Note>That date has passed, so this starts {fmtDate(effectiveDate(item.date, today))}.</Note>}
      {item.date > end && <Note>This is after the period shown, so it has no effect on the chart yet.</Note>}
    </>
  )
  return (
    <section className={`card wi-card ${item.enabled ? '' : 'is-off'}`} aria-label={item.name}>
      <header>
        <span className="tile tile-md is-solid" style={{ '--c': kind.color } as CSSProperties} aria-hidden><Icon name={iconFor(item)} size={18} /></span>
        {naming
          ? <input
              className="wi-name" aria-label="Decision name" autoFocus maxLength={60} value={item.name} onChange={(e) => set({ name: e.target.value })} onBlur={finish}
              onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish() } }}
            />
          : <h3 className="grow">{item.name}</h3>}
        <Menu
          label={`Actions for ${item.name}`} trigger={<IconButton size="sm" label={`Actions for ${item.name}`} icon={<Ellipsis size={17} />} />}
          items={[
            { label: 'Rename', icon: <Pencil size={16} />, onSelect: () => setNaming(true) },
            { label: 'Duplicate', icon: <CopyPlus size={16} />, onSelect: () => addItem({ ...item, id: newId() }) },
            'separator',
            { label: 'Remove', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => removeItem(item.id) },
          ]}
        />
        <Switch label={`Include ${item.name}`} hideLabel checked={item.enabled} onChange={(enabled) => set({ enabled })} />
      </header>
      {item.enabled && <div className="wi-fields"><Body item={item} set={set} when={when} color={kind.color} data={data} today={today} /></div>}
    </section>
  )
})
