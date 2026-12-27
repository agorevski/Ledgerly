import { useMemo, useState } from 'react'
import { useToday } from '@/app'
import { openingChanges, planOpenings } from '@/data/opening'
import { newId, put, snapshot } from '@/core/store'
import type { Account, Cents, ISODate, Transaction } from '@/core/types'
import { balanceAt, isDebt, portfolio } from '@/engine'
import { Button, CategoryIcon, confirm, DatePicker, Dialog, Money, MoneyInput, Segmented, Select, toastUndo } from '@/ui'
import '../transactions/transactions.css'
import { undecided, type OpeningChoices } from '../transactions/opening'
import { OpeningNote } from '../transactions/OpeningNote'
import { save } from './actions'
import { signed } from './logic'
import { useData } from './shared'

/** Income or expense that moves a balance by `change`. */
export const adjustment = (accountId: string, date: ISODate, change: Cents, extra: Partial<Transaction> = {}): Transaction => ({
  id: newId(), date, type: change > 0 ? 'income' : 'expense', amount: Math.abs(change), accountId, payee: 'Balance adjustment', tags: [], status: 'cleared', createdAt: Date.now(), ...extra,
})

export function AdjustDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const data = useData()
  const today = useToday()
  const [date, setDate] = useState(today)
  const [typed, setTyped] = useState<Cents | null>(null)
  const [mode, setMode] = useState<'entry' | 'opening'>('entry')
  const [categoryId, setCategoryId] = useState<string>('')
  const [tried, setTried] = useState(false)
  const debt = isDebt(account.kind)
  const invested = account.kind === 'investment'
  const now = useMemo(() => (invested ? portfolio(data, date, account.id).cash : balanceAt(data, account.id, date)), [data, date, account.id, invested])
  const change = typed === null ? 0 : signed(account.kind, typed) - now
  const error = tried && typed === null ? 'Enter the balance.' : tried && !change ? 'This already matches the balance here.' : null
  const kind = change > 0 ? 'income' : 'expense'
  const categories = data.categories.filter((c) => c.kind === kind && !c.archived)
  const category = categories.some((c) => c.id === categoryId) ? categoryId : ''

  const [openings, setOpenings] = useState<OpeningChoices>({})
  const plans = useMemo(() => (mode === 'entry' && change ? planOpenings(data, [{ after: adjustment(account.id, date, change) }], today) : []), [data, account.id, date, change, mode, today])

  const submit = () => {
    setTried(true)
    if (!change || undecided(plans, openings)) return
    const latest = snapshot()
    const after = adjustment(account.id, date, change, category ? { categoryId: category } : {})
    save('Adjust balance', mode === 'entry'
      ? [put('transactions', after), ...openingChanges(latest, [{ after }], planOpenings(latest, [{ after }], today), openings)]
      : [put('accounts', { ...account, openingBalance: account.openingBalance + change })])
    onClose()
    toastUndo(`${account.name} balance adjusted`)
  }
  const what = debt ? 'amount owed' : invested ? 'cash balance' : 'balance'
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} title="Adjust balance" description={`Make ${account.name} match your bank.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Adjust</Button></>}
    >
      <div className="form-grid">
        <MoneyInput label={debt ? 'You owe' : `Actual ${what}`} value={typed} onChange={setTyped} allowNegative error={error} data-autofocus />
        <DatePicker label="On" value={date} onChange={setDate} min={account.openingDate < today ? account.openingDate : today} max={today} />
        <div className="acc-diff span">
          <span>Ledgerly has <Money value={debt ? -now : now} className="strong" /></span>
          <span>{typed === null || !change ? 'No difference yet' : <>Difference <Money value={debt ? -change : change} sign="always" className="strong" /></>}</span>
        </div>
        <div className="field span">
          <span className="field-label">How to record it</span>
          <Segmented block label="How to record it" value={mode} onChange={setMode} options={[{ value: 'entry', label: 'Add an entry' }, { value: 'opening', label: 'Change opening balance' }]} />
          <span className="hint">{mode === 'entry' ? `Adds one ${kind === 'income' && change ? 'income' : 'expense'} entry on this date. It shows in your reports.` : 'Shifts every past balance by the difference. Reports do not change.'}</span>
        </div>
        {mode === 'entry' && (
          <Select
            className="span" label="Category" value={category} onChange={setCategoryId}
            options={[{ value: '', label: 'Uncategorized' }, ...categories.map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" /> }))]}
          />
        )}
        <div className="span"><OpeningNote plans={plans} choices={openings} onChange={setOpenings} tried={tried} /></div>
      </div>
    </Dialog>
  )
}

/** Adds or edits what an asset was worth on a date. One valuation per date. */
export function ValuationDialog({ account, original, onClose }: { account: Account; original?: { date: ISODate; value: Cents }; onClose: () => void }) {
  const today = useToday()
  const [date, setDate] = useState(original?.date ?? today)
  const [value, setValue] = useState<Cents | null>(original?.value ?? null)
  const [tried, setTried] = useState(false)
  const others = (account.valuations ?? []).filter((v) => v.date !== original?.date)
  const clash = others.find((v) => v.date === date)
  const commit = (valuations: { date: ISODate; value: Cents }[], label: string, message: string) => {
    const { valuations: _, ...rest } = account
    const sorted = valuations.sort((a, b) => (a.date < b.date ? -1 : 1))
    save(label, [put('accounts', sorted.length ? { ...rest, valuations: sorted } : rest)])
    onClose()
    toastUndo(message)
  }
  const submit = () => {
    setTried(true)
    if (value !== null) commit([...others.filter((v) => v.date !== date), { date, value }], 'Update value', `${account.name} value saved`)
  }
  const remove = async () => {
    if (await confirm({ title: 'Delete this value?', message: 'The value before it will apply from then on.', confirmLabel: 'Delete', tone: 'danger' })) commit(others, 'Delete value', 'Value deleted')
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} size="sm" title={original ? 'Edit value' : 'Update value'} description={account.name}
      footer={<>
        {original && <><Button variant="danger-ghost" onClick={() => void remove()}>Delete</Button><span className="grow" /></>}
        <Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button>
      </>}
    >
      <div className="stack-sm">
        <MoneyInput label="Worth" value={value} onChange={setValue} error={tried && value === null ? 'Enter a value. Zero is fine.' : null} data-autofocus />
        <DatePicker label="On" value={date} onChange={setDate} max={today} hint={clash ? 'This replaces the value already saved for this date.' : undefined} />
      </div>
    </Dialog>
  )
}
