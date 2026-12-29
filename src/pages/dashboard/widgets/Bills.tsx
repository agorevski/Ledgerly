import { Check } from 'lucide-react'
import { useMemo } from 'react'
import { href, openTransaction } from '@/app'
import { fmtDay, fmtRelative } from '@/core/dates'
import { monthName } from '@/core/text'
import { Button, Card, EmptyState, Icon, IconButton, MerchantAvatar, Money } from '@/ui'
import { completeOccurrence } from '@/app/recurring'
import { billsDue, billsOfMonth, totalOf, type BillRow } from '../bills'
import { go, useRowFocus, type Props } from './shared'


const DAYS = 14
const SHOWN_BILLS = 5

export function BillsWidget({ view }: Props) {
  const { data, today, month, current } = view
  const [list, keepFocus] = useRowFocus()
  const rows = useMemo(() => (current ? billsDue(data, today, DAYS) : billsOfMonth(data, month)), [data, today, month, current])
  const name = monthName(month, today)
  const more = rows.length - SHOWN_BILLS

  const pay = (b: BillRow, index: number) => {
    if (b.recurring && completeOccurrence(b.recurring.id, b.date)) keepFocus(index)
  }
  const status = (b: BillRow) => {
    if (b.transaction) return <span className="hint">Paid {fmtDay(b.transaction.date)}</span>
    if (b.date < today) return <span className="hint dash-late">{current ? `Overdue, ${fmtRelative(b.date, today).toLowerCase()}` : `Not paid, was due ${fmtDay(b.date)}`}</span>
    return <span className="hint">{fmtRelative(b.date, today)}{b.recurring?.autopay && ', autopay'}</span>
  }

  return (
    <Card
      className="dash-card" title={current ? 'Upcoming bills' : `Bills in ${name}`} href={href('recurring')}
      aside={rows.length > 0 && <><b className="dash-strong"><Money value={totalOf(rows)} precision="whole" /></b> {current ? `in ${DAYS} days` : 'in total'}</>}
    >
      {rows.length ? (
        <>
          <ul className="dash-list" ref={list}>
            {rows.slice(0, SHOWN_BILLS).map((b, i) => {
              const body = (
                <>
                  <MerchantAvatar name={b.name} />
                  <span className="grow"><span className="dash-name truncate">{b.name}</span>{status(b)}</span>
                  <span className="strong"><Money value={b.amount} /></span>
                </>
              )
              return (
                <li key={b.key}>
                  {b.transaction
                    ? <button type="button" className="dash-row" onClick={() => openTransaction({ id: b.transaction!.id })}>{body}</button>
                    : <div className="dash-row">{body}</div>}
                  {b.recurring && <IconButton size="sm" variant="outline" className="dash-pay" data-row-action label={`Mark ${b.name} as paid`} icon={<Check size={15} />} onClick={() => pay(b, i)} />}
                </li>
              )
            })}
          </ul>
          {more > 0 && <a className="dash-more" href={href('recurring')}>{more} more {current ? `in the next ${DAYS} days` : `in ${name}`}</a>}
        </>
      ) : data.recurring.length || !current ? (
        <EmptyState compact icon={<Icon name="circle-check" size={20} />} title={current ? `Nothing due in the next ${DAYS} days` : `No bills in ${name}`} />
      ) : (
        <EmptyState compact icon={<Icon name="calendar-days" size={20} />} title="No bills set up" action={<Button size="sm" onClick={go(href('recurring'))}>Add a bill</Button>}>
          Add rent, utilities and subscriptions to see what is due.
        </EmptyState>
      )}
    </Card>
  )
}
