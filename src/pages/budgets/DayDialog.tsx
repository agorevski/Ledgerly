import { useMemo } from 'react'
import { Plus } from 'lucide-react'
import { fmtDate, toDate } from '@/core/dates'
import type { ISODate, LedgerData, Transaction } from '@/core/types'
import { signedAmount } from '@/core/text'
import { openTransaction, useToday } from '@/app'
import { summary } from '@/engine'
import { Button, CategoryIcon, Dialog, EmptyState, Money } from '@/ui'

/** A day's transactions, spending first. The total matches the heatmap. */
export function DayDialog({ date, data, onClose }: { date: ISODate; data: LedgerData; onClose: () => void }) {
  const rows = useMemo(() => data.transactions.filter((t) => t.date === date).sort((a, b) => b.amount - a.amount), [data, date])
  const spent = useMemo(() => summary(data, { from: date, to: date }).expenses, [data, date])
  const categories = new Map(data.categories.map((c) => [c.id, c]))
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]))
  const spending = rows.filter((t) => t.type === 'expense')
  const other = rows.filter((t) => t.type !== 'expense')
  const upcoming = date > useToday()
  const row = (t: Transaction) => {
    const names = t.splits?.length ? t.splits.map((s) => categories.get(s.categoryId)?.name ?? 'Deleted category').join(', ')
      : t.type === 'transfer' ? `${accounts.get(t.accountId) ?? ''} to ${accounts.get(t.toAccountId ?? '') ?? ''}` : categories.get(t.categoryId ?? '')?.name ?? 'Uncategorised'
    const category = categories.get(t.splits?.[0]?.categoryId ?? t.categoryId ?? '')
    return (
      <li key={t.id}>
        <button type="button" className="list-row" onClick={() => openTransaction({ id: t.id })}>
          <CategoryIcon category={t.type === 'transfer' ? { icon: 'arrow-left-right', color: '#7d858c' } : category} />
          <span className="grow"><span className="strong">{t.payee || 'No merchant'}</span><span className="hint">{names}</span></span>
          <Money value={signedAmount(t)} tone="income" sign={t.type === 'income' ? 'always' : t.type === 'transfer' ? 'never' : 'auto'} />
        </button>
      </li>
    )
  }
  return (
    <Dialog
      open onClose={onClose} title={fmtDate(date)} description={new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(toDate(date))}
      footer={<><Button icon={<Plus size={17} />} onClick={() => openTransaction({ defaults: { date } })}>Add transaction</Button><span className="grow" /><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      {spending.length ? <><div className="between bud-day-head"><span>Spending</span><Money value={spent} className="strong" /></div><ul className="list-lined">{spending.map(row)}</ul></>
        : <EmptyState compact title={upcoming ? 'This day has not come yet' : 'No spending on this day'} />}
      {other.length > 0 && <><div className="bud-day-head">Income and transfers</div><ul className="list-lined">{other.map(row)}</ul></>}
    </Dialog>
  )
}
