import { useMemo } from 'react'
import { href, openTransaction } from '@/app'
import { addDays, fmtDay, fmtDate, fmtRelative, monthStart } from '@/core/dates'
import type { ISODate, Transaction } from '@/core/types'
import { monthName, signedAmount } from '@/core/text'
import { compareTx } from '@/engine'
import { Button, Card, EmptyState, Icon, MerchantAvatar, Money } from '@/ui'
import type { Props } from './shared'


const dayText = (d: ISODate, today: ISODate) => (d === today || d === addDays(today, -1) ? fmtRelative(d, today) : d.slice(0, 4) === today.slice(0, 4) ? fmtDay(d) : fmtDate(d))

export function RecentWidget({ view }: Props) {
  const { data, today, month, asOf, current, lookup: { accounts, categories } } = view
  const rows = useMemo(() => {
    const from = current ? '' : monthStart(month)
    return data.transactions.filter((t) => t.date >= from && t.date <= asOf).sort((a, b) => compareTx(b, a)).slice(0, 7)
  }, [data, month, asOf, current])
  const kind = (t: Transaction) => {
    if (t.type === 'transfer') return `Transfer to ${accounts.get(t.toAccountId ?? '')?.name ?? 'another account'}`
    if (t.splits?.length) return `Split in ${t.splits.length}`
    return (t.categoryId && categories.get(t.categoryId)?.name) || 'Uncategorised'
  }
  return (
    <Card className="dash-card" title={current ? 'Recent transactions' : `Last transactions in ${monthName(month, today)}`} href={href('transactions')}>
      {rows.length ? (
        <ul className="dash-list">
          {rows.map((t) => (
            <li key={t.id}>
              <button type="button" className="dash-row" onClick={() => openTransaction({ id: t.id })}>
                <MerchantAvatar name={t.payee || kind(t)} />
                <span className="grow"><span className="dash-name truncate">{t.payee || 'No merchant'}</span><span className="hint truncate">{kind(t)}, {dayText(t.date, today)}</span></span>
                <span className="strong">{t.type === 'transfer' ? <Money value={t.amount} /> : <Money value={signedAmount(t)} tone="income" sign="always" />}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact icon={<Icon name="receipt-text" size={20} />} title={current ? 'No transactions yet' : `No transactions in ${monthName(month, today)}`}
          action={current && data.accounts.length > 0 && <Button size="sm" onClick={() => openTransaction()}>Add transaction</Button>} />
      )}
    </Card>
  )
}
