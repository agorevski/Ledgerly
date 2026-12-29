import { useMemo, useState } from 'react'
import { fmtDate, fmtRelative } from '@/core/dates'
import { useLedger } from '@/core/store'
import type { ISODate, Recurring } from '@/core/types'
import { AccountIcon, Button, DatePicker, Dialog, MoneyInput, Select } from '@/ui'
import { useToday } from './hooks'
import { completeOccurrence, defaultPaidDate, skipOccurrence } from './recurring'

/** Records one occurrence with a different amount, date or account. */
export function PayDialog({ item, due, canSkip, onEdit, onClose }: {
  item: Recurring
  due: ISODate
  /** Only the first outstanding date can be skipped. */
  canSkip?: boolean
  onEdit?: () => void
  onClose: () => void
}) {
  const accounts = useLedger((s) => s.accounts)
  const today = useToday()
  const [amount, setAmount] = useState<number | null>(item.amount)
  const [date, setDate] = useState(() => defaultPaidDate(due, today))
  const [accountId, setAccount] = useState(item.accountId)
  const [tried, setTried] = useState(false)
  const options = useMemo(
    () => accounts.filter((a) => (!a.archived || a.id === item.accountId) && a.id !== item.toAccountId).sort((a, b) => a.order - b.order)
      .map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" /> })),
    [accounts, item],
  )
  const error = amount === null ? 'Enter an amount.' : amount <= 0 ? 'Enter an amount above zero.' : null
  const income = item.type === 'income'
  const submit = () => {
    setTried(true)
    if (error) return
    completeOccurrence(item.id, due, { amount: amount!, date, accountId })
    onClose()
  }
  return (
    <Dialog
      open onClose={onClose} title={item.name} onSubmit={submit} size="sm"
      description={`Due ${fmtDate(due)} (${fmtRelative(due, today).toLowerCase()})`}
      footer={
        <>
          {canSkip && <Button variant="ghost" onClick={() => { skipOccurrence(item.id); onClose() }}>Skip this one</Button>}
          {onEdit && <Button variant="ghost" onClick={onEdit}>Edit</Button>}
          <span className="grow" />
          <Button type="submit" variant="primary">{income ? 'Mark received' : 'Mark paid'}</Button>
        </>
      }
    >
      <div className="stack-sm">
        <MoneyInput label="Amount" value={amount} onChange={setAmount} error={tried ? error : null} hint="Changes this payment only." />
        <DatePicker label={income ? 'Date received' : 'Date paid'} max={today} value={date} onChange={setDate} />
        <Select label={income ? 'Paid into' : 'Paid from'} value={accountId} onChange={setAccount} options={options} />
      </div>
    </Dialog>
  )
}
