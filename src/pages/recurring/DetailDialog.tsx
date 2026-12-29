import { useMemo } from 'react'
import { ArrowRight, Check, Pause, Pencil, Play, SkipForward, SquareX, Trash2 } from 'lucide-react'
import { fmtDate, fmtDay, fmtRelative } from '@/core/dates'
import { pct } from '@/core/money'
import { useLedger } from '@/core/store'
import { openTransaction, useToday } from '@/app'
import { deleteRecurring, endRecurring, pauseRecurring, resumeRecurring, skipOccurrence } from '@/app/recurring'
import { changeRatio, monthlyEquivalent, previewDates } from '@/engine'
import { Sparkline } from '@/charts'
import { Badge, Button, confirm, Dialog, FieldRow, FREQUENCY_LABELS, MerchantAvatar, Money, usePrivacy } from '@/ui'
import type { Recurring } from '@/core/types'
import { priceHistory, yearlyCost, type SeriesStatus } from './logic'
import { StatusBadge } from './StatusBadge'

export const confirmDelete = async (r: Recurring, linked: number) => {
  const ok = await confirm({
    title: `Delete ${r.name}?`, tone: 'danger', confirmLabel: 'Delete',
    message: linked ? `The ${linked} past ${linked === 1 ? 'transaction stays' : 'transactions stay'} in your register but will no longer be linked. To keep the price history, end it instead.` : 'Nothing has been recorded for it yet.',
  })
  if (ok) deleteRecurring(r.id)
  return ok
}

export function DetailDialog({ item: r, status, onPay, onEdit, onClose }: {
  item: Recurring; status: SeriesStatus; onPay: () => void; onEdit: () => void; onClose: () => void
}) {
  const transactions = useLedger((s) => s.transactions)
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  const hidden = usePrivacy()
  const today = useToday()
  const history = useMemo(() => priceHistory(transactions, r.id, today), [transactions, r.id, today])
  const linked = useMemo(() => transactions.filter((t) => t.recurringId === r.id).length, [transactions, r.id])
  const account = (id?: string) => accounts.find((a) => a.id === id)?.name ?? 'Deleted account'
  const running = status.kind !== 'paused' && status.kind !== 'ended'
  const later = running ? previewDates({ ...r, nextDate: status.next! }, 4).slice(1) : []
  return (
    <Dialog
      open onClose={onClose} title={r.name} placement="right" className="rec-detail"
      header={
        <div className="row">
          <MerchantAvatar name={r.name} size="lg" />
          <div className="grow"><h2 className="rec-detail-name">{r.name}</h2><span className="hint">{FREQUENCY_LABELS[r.frequency]}{r.autopay ? ', autopay' : ''}</span></div>
        </div>
      }
      footer={
        running
          ? <><Button icon={<Pencil size={16} />} onClick={onEdit}>Edit</Button><span className="grow" /><Button variant="primary" icon={<Check size={17} />} onClick={onPay}>{r.type === 'income' ? 'Mark received' : 'Mark paid'}</Button></>
          : <><Button icon={<Pencil size={16} />} onClick={onEdit}>Edit</Button><span className="grow" /><Button variant="primary" icon={<Play size={16} />} onClick={() => resumeRecurring(r.id)}>{status.kind === 'paused' ? 'Resume' : 'Restart'}</Button></>
      }
    >
      <div className="rec-figures">
        <div><div className="figure figure-lg"><Money value={r.amount} /></div><span className="hint">each time</span></div>
        {r.frequency !== 'monthly' && <div><div className="figure figure-md"><Money value={monthlyEquivalent(r)} /></div><span className="hint">a month on average</span></div>}
        {r.frequency !== 'yearly' && <div><div className="figure figure-md"><Money value={yearlyCost(r)} /></div><span className="hint">a year</span></div>}
      </div>
      <div className="stack-sm">
        <FieldRow label="Status"><StatusBadge status={status} type={r.type} /></FieldRow>
        {status.next && <FieldRow label={status.kind === 'overdue' ? 'Due' : 'Next date'}><span className="text-right">{fmtDate(status.next)} <span className="text-3">({fmtRelative(status.next, today).toLowerCase()})</span></span></FieldRow>}
        {later.length > 0 && <FieldRow label="After that"><span className="text-right">{later.map(fmtDay).join(', ')}</span></FieldRow>}
        {r.type === 'transfer'
          ? <FieldRow label="Accounts"><span className="row rec-route">{account(r.accountId)}<ArrowRight size={14} aria-label="to" />{account(r.toAccountId)}</span></FieldRow>
          : <><FieldRow label={r.type === 'income' ? 'Paid into' : 'Paid from'}>{account(r.accountId)}</FieldRow><FieldRow label="Category">{categories.find((c) => c.id === r.categoryId)?.name ?? 'Uncategorised'}</FieldRow></>}
        {r.endDate && <FieldRow label="Ends">{fmtDate(r.endDate)}</FieldRow>}
        {r.notes && <FieldRow label="Notes"><span className="text-right">{r.notes}</span></FieldRow>}
      </div>

      <h3 className="rec-sub">Price history</h3>
      {history.payments.length > 1 && <Sparkline values={history.payments.map((t) => t.amount)} label={`${r.name} payments`} height={56} hideValues={hidden} />}
      {!history.payments.length ? <p className="hint">Past payments and price changes will appear here once one has been recorded.</p>
        : !history.changes.length ? <p className="hint">The price has not changed since {fmtDate(history.payments[0].date)}.</p>
          : (
            <ul className="list-lined rec-history">
              {history.changes.slice(-5).reverse().map((c) => (
                <li key={c.date + c.to} className="list-row">
                  <span className="grow">{fmtDate(c.date)}<span className="hint"><Money value={c.from} /> to <Money value={c.to} /></span></span>
                  {!hidden && changeRatio(c.to, c.from) !== null && <Badge tone={(c.to > c.from) === (r.type === 'income') ? 'positive' : 'warning'}>{c.to > c.from ? 'Up' : 'Down'} {pct(Math.abs(changeRatio(c.to, c.from)!), Math.abs(c.to / c.from - 1) < 0.1 ? 1 : 0)}</Badge>}
                </li>
              ))}
            </ul>
          )}
      {history.payments.length > 0 && (
        <>
          <div className="between rec-sub"><h3>Past payments</h3><span className="hint">{history.payments.length} recorded, <Money value={history.total} /> in total</span></div>
          <ul className="list-lined">
            {history.payments.slice(-6).reverse().map((t) => (
              <li key={t.id}><button type="button" className="list-row rec-past" onClick={() => openTransaction({ id: t.id })}><span className="grow">{fmtDate(t.date)}</span><Money value={t.amount} /></button></li>
            ))}
          </ul>
        </>
      )}
      <div className="rec-manage">
        {running && <Button size="sm" variant="ghost" icon={<SkipForward size={16} />} onClick={() => skipOccurrence(r.id)}>Skip next</Button>}
        {running && <Button size="sm" variant="ghost" icon={<Pause size={16} />} onClick={() => pauseRecurring(r.id)}>Pause</Button>}
        {status.kind !== 'ended' && <Button size="sm" variant="ghost" icon={<SquareX size={16} />} onClick={() => endRecurring(r.id)}>End</Button>}
        <Button size="sm" variant="danger-ghost" icon={<Trash2 size={16} />} onClick={() => void confirmDelete(r, linked).then((ok) => { if (ok) onClose() })}>Delete</Button>
      </div>
    </Dialog>
  )
}
