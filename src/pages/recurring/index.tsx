import { useMemo, useState } from 'react'
import { Check, Ellipsis, Pause, Pencil, Play, Plus, Repeat, SkipForward, Sparkles, SquareX, Trash2, TrendingDown, TrendingUp } from 'lucide-react'
import { fmtDate, fmtDay, fmtRelative } from '@/core/dates'
import { snapshot, useLedger } from '@/core/store'
import type { LedgerData, Recurring } from '@/core/types'
import { href, setQuery, useRoute, useToday } from '@/app'
import { isFinished, monthlyEquivalent, recurringTotals } from '@/engine'
import { Badge, Button, Card, EmptyState, IconButton, LinkButton, Menu, MerchantAvatar, Money, Segmented, Stat, useMoneyText } from '@/ui'
import { completeOccurrence, endRecurring, ignoreSuggestion, pauseRecurring, restoreSuggestions, resumeRecurring, skipOccurrence } from './actions'
import { confirmDelete, DetailDialog } from './DetailDialog'
import { detectRecurring, FREQUENCY_LABELS, groupOf, isDebtPayment, priceHistory, statuses, yearlyCost, type Group, type SeriesStatus, type Suggestion } from './logic'
import { PayDialog } from './PayDialog'
import { RecurringDialog, type RecurringDialogProps } from './RecurringDialog'
import { StatusBadge } from './StatusBadge'
import './recurring.css'

const GROUPS: { value: Group; title: string }[] = [
  { value: 'subscription', title: 'Subscriptions' }, { value: 'bill', title: 'Bills' }, { value: 'income', title: 'Income' }, { value: 'transfer', title: 'Transfers' },
]

const useData = (): LedgerData => {
  const recurring = useLedger((s) => s.recurring)
  const transactions = useLedger((s) => s.transactions)
  const accounts = useLedger((s) => s.accounts)
  const categories = useLedger((s) => s.categories)
  const settings = useLedger((s) => s.settings)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => snapshot(), [recurring, transactions, accounts, categories, settings])
}

export default function RecurringPage() {
  const data = useData()
  const today = useToday()
  const { query } = useRoute()
  const { money0 } = useMoneyText()
  const [form, setForm] = useState<Omit<RecurringDialogProps, 'onClose'> | null>(null)
  const [paying, setPaying] = useState<{ item: Recurring; due: string } | null>(null)
  const [allFound, setAllFound] = useState(false)

  const status = useMemo(() => statuses(data, today), [data, today])
  const totals = useMemo(() => recurringTotals(data), [data])
  const found = useMemo(() => detectRecurring(data, today), [data, today])
  const dismissed = new Set(data.settings.dismissed)
  const suggestions = found.filter((s) => !dismissed.has(s.key))
  const ignored = found.filter((s) => dismissed.has(s.key))

  const show = (GROUPS.find((g) => g.value === query.get('show'))?.value ?? 'all') as Group | 'all'
  const open = data.recurring.find((r) => r.id === query.get('item'))
  const running = data.recurring.filter((r) => !r.paused && !isFinished(r))
  const stopped = data.recurring.filter((r) => r.paused || isFinished(r)).filter((r) => show === 'all' || groupOf(r) === show)
  const byDate = (a: Recurring, b: Recurring) => (status.get(a.id)!.next! < status.get(b.id)!.next! ? -1 : 1)
  const debt = running.filter((r) => isDebtPayment(data, r)).reduce((s, r) => s + monthlyEquivalent(r), 0)
  const subsYear = running.filter((r) => groupOf(r) === 'subscription').reduce((s, r) => s + yearlyCost(r), 0)
  // Card payments repay purchases already counted as bills, subscriptions or other spending.
  const cards = new Set(data.accounts.filter((a) => a.kind === 'credit').map((a) => a.id))
  const cardPayments = running
    .filter((r) => r.type === 'transfer' && r.toAccountId && cards.has(r.toAccountId))
    .reduce((sum, r) => sum + monthlyEquivalent(r), 0)
  const left = totals.income - totals.expenses - (totals.transfers - cardPayments)
  const close = () => setQuery({ item: null })
  const add = () => setForm(show === 'all' ? {} : { defaults: { type: show === 'income' ? 'income' : show === 'transfer' ? 'transfer' : 'expense', isSubscription: show === 'subscription' } })
  const pay = (item: Recurring) => { const next = status.get(item.id)?.next; if (next) setPaying({ item, due: next }) }

  const rowProps = { show: show === 'all' ? null : show, data, today, status, onEdit: (item: Recurring) => setForm({ item }), onPay: pay }
  return (
    <div className="page rec-page">
      {data.recurring.length > 0 && (
        <Card className="rec-summary" aria-label="Monthly totals">
          <Stat label="Income" value={<Money value={totals.income} precision="whole" />} sub="a month" size="lg" />
          <Stat label="Bills" value={<Money value={totals.expenses - totals.subscriptions} precision="whole" />} sub="a month" size="lg" />
          <Stat label="Subscriptions" value={<Money value={totals.subscriptions} precision="whole" />} sub={`a month, ${money0(subsYear)} a year`} size="lg" />
          <Stat label="Transfers" value={<Money value={totals.transfers} precision="whole" />} sub={debt ? `a month, ${money0(debt)} to cards and loans` : 'a month'} size="lg" />
          <Stat label={left < 0 ? 'Short by' : 'Left over'} value={<Money value={left} sign="never" tone={left < 0 ? 'negative' : undefined} precision="whole" />} sub={cardPayments ? 'a month, before other spending. Card payments are not subtracted.' : 'a month, before other spending'} size="lg" />
        </Card>
      )}

      {suggestions.length > 0 && (
        <Card
          className="rec-found" title={<span className="row"><Sparkles size={17} className="text-accent" aria-hidden />These look like recurring payments</span>}
          aside={ignored.length > 0 && <Button size="sm" variant="ghost" onClick={() => restoreSuggestions(ignored.map((s) => s.key))}>Show {ignored.length} ignored</Button>}
        >
          <ul className="list-lined">
            {suggestions.slice(0, allFound ? undefined : 4).map((s) => <SuggestionRow key={s.key} s={s} onAccept={() => setForm({ defaults: s.recurring, linkIds: s.transactionIds })} />)}
          </ul>
          {suggestions.length > 4 && <Button size="sm" variant="ghost" className="rec-more" onClick={() => setAllFound(!allFound)}>{allFound ? 'Show fewer' : `Show ${suggestions.length - 4} more`}</Button>}
        </Card>
      )}

      {data.recurring.length ? (
        <>
          <div className="rec-bar">
            <Segmented
              label="Show" value={show} onChange={(v) => setQuery({ show: v === 'all' ? null : v })}
              options={[{ value: 'all', label: 'All' }, ...GROUPS.map((g) => ({ value: g.value, label: g.title }))]}
            />
            <div className="row">
              {!suggestions.length && ignored.length > 0 && <Button variant="ghost" onClick={() => restoreSuggestions(ignored.map((s) => s.key))}>Show {ignored.length} ignored</Button>}
              <Button icon={<Plus size={17} />} onClick={add}>New recurring</Button>
            </div>
          </div>
          {GROUPS.filter((g) => show === 'all' || g.value === show).map((g) => {
            const list = running.filter((r) => groupOf(r) === g.value).sort(byDate)
            if (!list.length) return show === 'all' ? null : (
              <Card key={g.value}><EmptyState compact title={`No active ${g.title.toLowerCase()}`} action={<Button onClick={add}>Add one</Button>} /></Card>
            )
            const month = list.reduce((s, r) => s + monthlyEquivalent(r), 0)
            return (
              <Card key={g.value} padded={false} title={g.title} aside={<span className="text-sm"><Money value={month} /> a month{g.value === 'subscription' && <>, <Money value={list.reduce((s, r) => s + yearlyCost(r), 0)} /> a year</>}</span>}>
                <ul className="rec-list">{list.map((r) => <Row key={r.id} r={r} {...rowProps} />)}</ul>
              </Card>
            )
          })}
          {stopped.length > 0 && (
            <Card padded={false} title="Paused and ended"><ul className="rec-list is-stopped">{stopped.map((r) => <Row key={r.id} r={r} {...rowProps} />)}</ul></Card>
          )}
        </>
      ) : (
        <Card>
          <EmptyState
            icon={<Repeat size={22} />} title="No recurring payments yet"
            action={data.accounts.length
              ? <><Button variant="primary" icon={<Plus size={17} />} onClick={add}>Add recurring payment</Button>{!suggestions.length && ignored.length > 0 && <Button onClick={() => restoreSuggestions(ignored.map((s) => s.key))}>Show {ignored.length} ignored</Button>}</>
              : <LinkButton variant="primary" href={href('accounts')}>Add an account first</LinkButton>}
          >
            Add rent, subscriptions, pay and regular transfers to see what is due and what is left each month.
          </EmptyState>
        </Card>
      )}

      {open && <DetailDialog item={open} status={status.get(open.id)!} onPay={() => pay(open)} onEdit={() => setForm({ item: open })} onClose={close} />}
      {form && <RecurringDialog {...form} onClose={() => setForm(null)} />}
      {paying && <PayDialog item={paying.item} due={paying.due} canSkip onClose={() => setPaying(null)} />}
    </div>
  )
}

function SuggestionRow({ s, onAccept }: { s: Suggestion; onAccept: () => void }) {
  const r = s.recurring
  return (
    <li className="list-row rec-suggest">
      <MerchantAvatar name={r.name} />
      <span className="grow"><span className="strong">{r.name}</span><span className="hint">{FREQUENCY_LABELS[r.frequency]}, seen {s.count} times, last on {fmtDay(s.lastDate)}</span></span>
      <span className="rec-suggest-amount">{!s.steady && <span className="text-3 text-sm">about </span>}<Money value={r.amount} /></span>
      <span className="row rec-suggest-actions">
        <Button size="sm" variant="ghost" aria-label={`Ignore ${r.name}`} onClick={() => ignoreSuggestion(s)}>Ignore</Button>
        <Button size="sm" aria-label={`Add ${r.name}`} onClick={onAccept}>Add</Button>
      </span>
    </li>
  )
}

function Row({ r, show, data, today, status, onEdit, onPay }: {
  r: Recurring; show: Group | null; data: LedgerData; today: string; status: Map<string, SeriesStatus>; onEdit: (r: Recurring) => void; onPay: (r: Recurring) => void
}) {
  const s = status.get(r.id)!
  const running = s.next !== null
  const category = data.categories.find((c) => c.id === r.categoryId)?.name
  const account = (id?: string) => data.accounts.find((a) => a.id === id)?.name
  const history = useMemo(() => priceHistory(data.transactions, r.id, today), [data.transactions, r.id, today])
  // Bills that vary every time are not price changes worth pointing at.
  const change = history.changes.length <= Math.max(2, history.payments.length / 6) ? history.changes.at(-1) : undefined
  const income = r.type === 'income'
  return (
    <li className="rec-row">
      <MerchantAvatar name={r.name} />
      <div className="rec-name">
        <a className="rec-open strong truncate" href={href('recurring', [], { show, item: r.id })}>{r.name}</a>
        <span className="hint truncate">{FREQUENCY_LABELS[r.frequency]}{r.autopay ? ', autopay' : ''} · {r.type === 'transfer' ? `${account(r.accountId)} to ${account(r.toAccountId)}` : category ?? 'Uncategorised'}</span>
      </div>
      <div className="rec-when">
        {running ? <><span>{fmtDate(s.next!)}</span><span className={`hint ${s.kind === 'overdue' ? 'text-negative' : ''}`}>{s.kind === 'overdue' ? `Overdue, ${fmtRelative(s.next!, today).toLowerCase()}` : fmtRelative(s.next!, today)}</span></>
          : <span className="hint">{r.paused ? 'Not scheduled' : r.endDate && `Ended ${fmtDay(r.endDate)}`}</span>}
      </div>
      <div className="rec-status"><StatusBadge status={s} type={r.type} />{change && running && (
        <Badge icon={change.to > change.from ? <TrendingUp aria-hidden /> : <TrendingDown aria-hidden />}>{change.to > change.from ? 'Up' : 'Down'} <Money value={Math.abs(change.to - change.from)} /></Badge>
      )}</div>
      <div className="rec-amount">
        <Money value={r.amount} tone={income ? 'positive' : undefined} className="strong" />
        <span className="hint">{r.isSubscription && r.frequency !== 'yearly' ? <><Money value={yearlyCost(r)} /> a year</> : r.frequency !== 'monthly' ? <><Money value={monthlyEquivalent(r)} /> a month</> : null}</span>
      </div>
      <div className="rec-actions">
        {running
          ? <IconButton label={`Mark ${r.name} ${income ? 'received' : 'paid'}`} icon={<Check size={17} />} variant="outline" size="sm" className="rec-check" onClick={() => completeOccurrence(r.id, s.next!)} />
          : <IconButton label={`${r.paused ? 'Resume' : 'Restart'} ${r.name}`} icon={<Play size={15} />} variant="outline" size="sm" className="rec-check" onClick={() => resumeRecurring(r.id)} />}
        <Menu
          label={`Actions for ${r.name}`} trigger={<IconButton label={`More actions for ${r.name}`} icon={<Ellipsis size={18} />} size="sm" />}
          items={[
            running && { label: income ? 'Mark received…' : 'Mark paid…', icon: <Check size={16} />, onSelect: () => onPay(r) },
            running && { label: 'Skip next', icon: <SkipForward size={16} />, onSelect: () => skipOccurrence(r.id) },
            { label: 'Edit', icon: <Pencil size={16} />, onSelect: () => onEdit(r) },
            running && { label: 'Pause', icon: <Pause size={16} />, onSelect: () => pauseRecurring(r.id) },
            !running && { label: r.paused ? 'Resume' : 'Restart', icon: <Play size={16} />, onSelect: () => resumeRecurring(r.id) },
            (running || r.paused) && { label: 'End', icon: <SquareX size={16} />, onSelect: () => endRecurring(r.id) },
            'separator',
            { label: 'Delete', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => void confirmDelete(r, data.transactions.filter((t) => t.recurringId === r.id).length) },
          ]}
        />
      </div>
    </li>
  )
}
