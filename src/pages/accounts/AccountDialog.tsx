import { useState } from 'react'
import { href, navigate, useToday } from '@/app'
import { newId, put, useLedger } from '@/core/store'
import type { Account, AccountKind, Cents } from '@/core/types'
import { isDebt } from '@/engine'
import { ACCOUNT_KIND_ICON, Button, DatePicker, Dialog, Icon, MoneyInput, Select, TextArea, TextField, toast, toastUndo } from '@/ui'
import { numberText, parseNumber, signed } from './logic'
import { ColorField, KIND_LABEL } from './shared'

const KINDS = Object.keys(KIND_LABEL) as AccountKind[]
const DESCRIPTION: Record<AccountKind, string> = {
  checking: 'Everyday spending and bills', savings: 'Money set aside, with interest', cash: 'Notes and coins', credit: 'Anything with a credit limit',
  loan: 'Mortgage, car, student or personal', investment: 'Brokerage, retirement or crypto', asset: 'A home, car or anything of value',
}
const PLACEHOLDER: Record<AccountKind, string> = {
  checking: 'Everyday checking', savings: 'Emergency savings', cash: 'Wallet', credit: 'Rewards card', loan: 'Car loan', investment: 'Brokerage', asset: 'House',
}
const COLOR: Record<AccountKind, string> = {
  checking: '#3b74d8', savings: '#109c6c', cash: '#6b9440', credit: '#d67b2a', loan: '#d4557d', investment: '#2f8fd0', asset: '#7d8590',
}
/** Changing kind is limited to kinds whose balances mean the same thing. */
const family = (k: AccountKind): AccountKind[] => (k === 'credit' || k === 'loan' ? ['credit', 'loan'] : k === 'investment' || k === 'asset' ? [k] : ['checking', 'savings', 'cash'])
const text = (n?: number) => (n === undefined ? '' : numberText(n))

export function AccountDialog({ account, kind: initialKind = 'checking', onClose }: { account?: Account; kind?: AccountKind; onClose: () => void }) {
  const today = useToday()
  const accounts = useLedger((s) => s.accounts)
  const [kind, setKind] = useState(account?.kind ?? initialKind)
  const [name, setName] = useState(account?.name ?? '')
  const [institution, setInstitution] = useState(account?.institution ?? '')
  const [color, setColor] = useState(account?.color ?? null)
  const [opening, setOpening] = useState<Cents | null>(account ? signed(account.kind, account.openingBalance) : null)
  const [date, setDate] = useState(account?.openingDate ?? today)
  const [apr, setApr] = useState(text(account?.apr))
  const [minimum, setMinimum] = useState<Cents | null>(account?.minPayment ?? null)
  const [limit, setLimit] = useState<Cents | null>(account?.creditLimit ?? null)
  const [dueDay, setDueDay] = useState(text(account?.dueDay))
  const [tax, setTax] = useState<NonNullable<Account['taxTreatment']> | ''>(account?.taxTreatment ?? '')
  const [notes, setNotes] = useState(account?.notes ?? '')
  const [tried, setTried] = useState(false)

  const debt = isDebt(kind)
  const hasRate = debt || kind === 'savings'
  const rate = parseNumber(apr)
  const day = parseNumber(dueDay)
  const errors = {
    name: name.trim() ? null : 'Give the account a name.',
    opening: opening === null && (kind === 'asset' || account) ? 'Enter an amount. Zero is fine.' : null,
    apr: hasRate && apr.trim() && (rate === null || rate < 0 || rate > 200) ? 'Enter a rate between 0 and 200.' : null,
    dueDay: debt && dueDay.trim() && (day === null || !Number.isInteger(day) || day < 1 || day > 31) ? 'Enter a day from 1 to 31.' : null,
  }
  const show = tried ? errors : { name: null, opening: null, apr: errors.apr, dueDay: errors.dueDay }

  const save = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    const row: Account = {
      id: account?.id ?? newId(), name: name.trim(), kind, institution: kind === 'cash' || kind === 'asset' ? '' : institution.trim(),
      color: color ?? COLOR[kind], openingBalance: signed(kind, opening ?? 0), openingDate: date, archived: account?.archived ?? false,
      order: account?.order ?? Math.max(-1, ...accounts.map((a) => a.order)) + 1,
      ...(hasRate && rate !== null ? { apr: rate } : {}),
      ...(debt && minimum ? { minPayment: minimum } : {}),
      ...(debt && day !== null ? { dueDay: day } : {}),
      ...(kind === 'credit' && limit ? { creditLimit: limit } : {}),
      ...(account?.valuations ? { valuations: account.valuations } : {}),
      ...(account?.reconciledThrough ? { reconciledThrough: account.reconciledThrough } : {}),
      ...(kind === 'investment' && tax ? { taxTreatment: tax } : {}),
      ...(account?.institutionId ? { institutionId: account.institutionId } : {}),
      ...(account?.currency ? { currency: account.currency } : {}),
      ...(account?.primarySource ? { primarySource: account.primarySource } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    }
    void useLedger.getState().commit(account ? 'Edit account' : 'Add account', [put('accounts', row)]).catch(() => undefined)
    onClose()
    if (!account && kind === 'investment') toast({ message: `${row.name} added`, action: { label: 'Add holdings', onClick: () => navigate(href('investments', [], { add: row.id })) } })
    else toastUndo(account ? `${row.name} saved` : `${row.name} added`)
  }

  const openingLabel = account
    ? debt ? 'Owed at the start' : kind === 'asset' ? 'Starting value' : kind === 'investment' ? 'Opening cash' : 'Opening balance'
    : debt ? 'Amount you owe' : kind === 'asset' ? 'What it is worth' : kind === 'investment' ? 'Cash in the account' : 'Current balance'
  const kinds = account ? family(account.kind) : KINDS
  return (
    <Dialog
      open onClose={onClose} onSubmit={save} closeOnBackdrop={false} title={account ? 'Edit account' : 'Add account'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{account ? 'Save' : 'Add account'}</Button></>}
    >
      <div className="form-grid">
        <Select
          className="span" label="Type" value={kind} disabled={kinds.length === 1} onChange={setKind}
          options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k], description: DESCRIPTION[k], icon: <Icon name={ACCOUNT_KIND_ICON[k]} /> }))}
        />
        <TextField className={kind === 'cash' || kind === 'asset' ? 'span' : ''} label="Name" value={name} onChange={setName} error={show.name} placeholder={PLACEHOLDER[kind]} maxLength={60} data-autofocus />
        {kind !== 'cash' && kind !== 'asset' && (
          <TextField label={debt ? 'Lender' : 'Bank or provider'} value={institution} onChange={setInstitution} placeholder="Optional" maxLength={60} />
        )}
        <MoneyInput
          label={openingLabel} value={opening} onChange={setOpening} error={show.opening} allowNegative={kind !== 'asset' && kind !== 'cash'}
          hint={debt ? 'Enter what you owe as a positive number.' : kind === 'investment' ? 'Uninvested cash only. Add holdings next.' : undefined}
        />
        <DatePicker label={account ? 'Starting from' : 'As of'} value={date} onChange={setDate} max={account && account.openingDate > today ? account.openingDate : today} />
        {kind === 'credit' && <MoneyInput label="Credit limit" value={limit} onChange={setLimit} placeholder="Optional" />}
        {hasRate && (
          <TextField
            label={debt ? 'Interest rate (APR)' : 'Interest rate (APY)'} value={apr} onChange={setApr} error={show.apr} suffix="%" inputMode="decimal" placeholder="Optional"
          />
        )}
        {debt && <MoneyInput label={kind === 'loan' ? 'Monthly payment' : 'Minimum payment'} value={minimum} onChange={setMinimum} placeholder="Optional" />}
        {debt && <TextField label="Payment due day" value={dueDay} onChange={setDueDay} error={show.dueDay} inputMode="numeric" placeholder="1 to 31, optional" />}
        {kind === 'investment' && (
          <Select
            className="span" label="Tax treatment" value={tax} onChange={setTax} searchable={false} hint={tax === 'tax-deferred' || tax === 'tax-free' ? 'The account page also tracks contributions, vesting and plan fees.' : undefined}
            options={[
              { value: '', label: 'Not set' }, { value: 'taxable', label: 'Taxable', description: 'An ordinary brokerage account' },
              { value: 'tax-deferred', label: 'Tax-deferred', description: 'Taxed later, such as a traditional 401(k) or IRA' }, { value: 'tax-free', label: 'Tax-free', description: 'Taxed before, such as a Roth account' },
            ]}
          />
        )}
        <ColorField value={color ?? COLOR[kind]} onChange={setColor} />
        <TextArea className="span" label="Notes" value={notes} onChange={setNotes} rows={2} placeholder="Optional" />
      </div>
    </Dialog>
  )
}
