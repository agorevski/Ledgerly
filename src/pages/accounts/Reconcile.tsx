import { ArrowLeft, CircleCheck, Info, PartyPopper, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href, navigate, openTransaction, usePageTitle, useRoute, useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { put } from '@/core/store'
import { openingChanges, planOpenings } from '@/data/opening'
import type { Account, Cents, LedgerData } from '@/core/types'
import { clearedBalance, isDebt } from '@/engine'
import { reconcileBalance } from '@/integrations/pipeline'
import { onlyAccount } from '@/integrations/pipeline/reconcile'
import { AccountIcon, Badge, Button, Card, Checkbox, confirm, DatePicker, EmptyState, Masked, MerchantAvatar, Money, MoneyInput, toastUndo, useMoneyText } from '@/ui'
import { save } from './actions'
import { Causes, SOURCE_LABEL, useEvidence } from './Causes'
import { finishReconcile, reconcile, signed } from './logic'
import { useDescribe } from './Register'
import { plural } from './shared'
import { adjustment } from './ValueDialogs'

export function ReconcilePage({ account, data }: { account: Account; data: LedgerData }) {
  const today = useToday()
  const text = useMoneyText()
  const { query } = useRoute()
  // Opened from a stated balance, which is then the statement to check against.
  const [given] = useState(() => (account.kind === 'investment' ? undefined : data.balanceSnapshots.find((s) => s.id === query.get('balance') && s.accountId === account.id)))
  const [date, setDate] = useState(given?.date ?? today)
  const [ending, setEnding] = useState<Cents | null>(given ? signed(account.kind, given.balance) : null)
  const [started, setStarted] = useState(!!given)
  const [tried, setTried] = useState(false)
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  usePageTitle('Reconcile')
  const debt = isDebt(account.kind)
  const describe = useDescribe(data, account)
  const back = href('accounts', account.id)
  const earliest = account.reconciledThrough && account.reconciledThrough > account.openingDate ? account.reconciledThrough : account.openingDate
  const state = useMemo(() => reconcile(data, account.id, { date, ending: signed(account.kind, ending ?? 0) }, ticks), [data, account, date, ending, ticks])
  const { items, difference } = state
  const owed = (v: Cents) => (debt ? -v || 0 : v)
  const all = items.length > 0 && items.every((i) => i.ticked)
  const count = items.filter((i) => i.ticked).length
  const { held } = useEvidence(account, data)
  // Explains the difference as it is now, with the ticks made so far. Here an investment account means its cash.
  const causes = useMemo(() => {
    if (!started || !difference) return []
    const own = onlyAccount(data, account.id)
    return reconcileBalance(own, { accountId: account.id, date, balance: clearedBalance(own, account.id, date) + difference, source: 'user' }, held).causes.filter((c) => c.kind !== 'holdings')
  }, [data, account.id, date, difference, started, held])
  const known = useMemo(() => {
    if (started || account.kind === 'investment') return []
    const own = onlyAccount(data, account.id)
    return data.balanceSnapshots.filter((s) => s.accountId === account.id && !s.id.startsWith('opening-') && s.date >= earliest && s.date <= today)
      .sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5).map((s) => ({ s, difference: s.balance - clearedBalance(own, account.id, s.date) }))
  }, [data, account, earliest, today, started])

  const finish = (withAdjustment = false) => {
    const fix = withAdjustment ? adjustment(account.id, date, difference, { status: 'reconciled', payee: 'Reconciliation adjustment' }) : undefined
    save('Reconcile account', finishReconcile(account, date, items, fix, fix ? openingChanges(data, [{ after: fix }], planOpenings(data, [{ after: fix }], today)) : []))
    navigate(back)
    toastUndo(`${account.name} reconciled through ${fmtDate(date)}`)
  }
  const later = () => {
    save('Save reconcile progress', items.flatMap(({ tx, ticked }) => {
      const status = ticked ? (tx.status === 'reconciled' ? tx.status : 'cleared') : 'pending'
      return status === tx.status ? [] : [put('transactions', { ...tx, status })]
    }))
    navigate(back)
    toastUndo('Progress saved. Your ticked entries are marked as cleared.')
  }
  const adjust = async () => {
    const [plan] = planOpenings(data, [{ after: adjustment(account.id, date, difference) }], today)
    const ok = await confirm({
      title: 'Finish with an adjustment?', confirmLabel: 'Add and finish',
      message: `This adds ${difference > 0 ? 'an income' : 'an expense'} entry of ${text.money(Math.abs(difference))} on ${fmtDate(date)} to cover the difference. It is best to look for a missing or mistyped entry first.${plan ? ` The balance you gave for the start of ${fmtDate(plan.asOf)} stays as it is, so the opening balance changes instead.` : ''}`,
    })
    if (ok) finish(true)
  }

  if (!started) return (
    <div className="page wl-page acc-narrow">
      <a href={back} className="wl-back"><ArrowLeft size={16} aria-hidden />{account.name}</a>
      <Card>
        <form noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (ending !== null) setStarted(true) }}>
          <div className="acc-head"><AccountIcon account={account} size="lg" /><div className="grow"><h2 className="page-title">Reconcile {account.name}</h2><p className="text-3">{account.reconciledThrough ? `Last reconciled through ${fmtDate(account.reconciledThrough)}` : 'Not reconciled before'}</p></div></div>
          <p className="text-2 acc-lead">Check this account against your bank statement. Enter the two figures below, then tick each entry that appears on the statement.</p>
          <div className="form-grid">
            <DatePicker label="Statement date" value={date} onChange={setDate} min={earliest > today ? today : earliest} max={today} />
            <MoneyInput
              label={debt ? 'Statement balance owed' : account.kind === 'investment' ? 'Ending cash balance' : 'Ending balance'} value={ending} onChange={setEnding} allowNegative autoFocus
              error={tried && ending === null ? 'Enter the ending balance from the statement.' : null} hint={debt ? 'Enter what you owe as a positive number.' : undefined}
            />
          </div>
          <div className="acc-form-foot"><Button onClick={() => navigate(back)}>Cancel</Button><Button type="submit" variant="primary">Start</Button></div>
        </form>
      </Card>
      {known.length > 0 && (
        <Card title="Or start from a balance you already have" className="acc-known">
          <ul className="list-lined">
            {known.map(({ s, difference: off }) => (
              <li key={s.id} className="acc-source">
                <span className="grow"><span className="strong"><Money value={owed(s.balance)} /></span><span className="hint">{SOURCE_LABEL[s.source]}, {fmtDate(s.date)}</span></span>
                {off ? <span className="text-warning">Off by <Money value={off} sign="never" /></span> : <Badge tone="positive">Matches</Badge>}
                <Button size="sm" aria-label={`Use the balance of ${fmtDate(s.date)}`} onClick={() => { setDate(s.date); setEnding(owed(s.balance)); setStarted(true) }}>Use</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )

  return (
    <div className="page wl-page">
      <a href={back} className="wl-back"><ArrowLeft size={16} aria-hidden />{account.name}</a>
      <div className="page-head">
        <div><h2>Reconcile {account.name}</h2><p>Statement of {fmtDate(date)}. <button type="button" className="link" onClick={() => setStarted(false)}>Change</button></p></div>
        <div className="row-wrap">
          <Button onClick={later} disabled={!items.length}>Finish later</Button>
          <Button variant="primary" icon={<CircleCheck size={17} />} disabled={difference !== 0} onClick={() => finish()}>Finish</Button>
        </div>
      </div>
      <div className="acc-recon">
        <section className="card" aria-label="Entries to check">
          <div className="acc-register-bar">
            <Checkbox checked={all} indeterminate={count > 0} disabled={!items.length} label={`${count} of ${plural(items.length, 'entry', 'entries')} ticked`} onChange={() => setTicks(Object.fromEntries(items.map((i) => [i.tx.id, !all])))} />
            <span className="grow" />
            <Button size="sm" icon={<Plus size={16} />} onClick={() => openTransaction({ defaults: { accountId: account.id, date } })}>Add missing entry</Button>
          </div>
          {items.length ? (
            <ul className="acc-ticks list-lined">
              {items.map(({ row, tx, ticked }) => {
                const d = describe(row)
                return (
                  <li key={tx.id} className={ticked ? 'is-ticked' : ''}>
                    <Checkbox
                      checked={ticked} onChange={(v) => setTicks((t) => ({ ...t, [tx.id]: v }))}
                      label={<><span className="acc-tick-date num">{fmtDate(tx.date)}</span><MerchantAvatar name={d.payee} /><span className="grow"><span className="truncate acc-block">{d.payee}</span><span className="hint truncate"><span className="acc-tick-date-sm">{fmtDate(tx.date)} · </span>{d.detail}</span></span><Money value={row.effect} sign="always" tone="income" /></>}
                    />
                    <Button size="sm" variant="ghost" aria-label={`Edit ${d.payee}`} onClick={() => openTransaction({ id: tx.id })}>Edit</Button>
                  </li>
                )
              })}
            </ul>
          ) : <EmptyState compact title="Nothing left to check">Every entry up to this date has been reconciled.</EmptyState>}
        </section>
        <Card className="acc-recon-side" aria-label="Reconciliation summary">
          <div aria-live="polite">
            <div className="stat-label">Difference</div>
            <div className={`figure figure-xl ${difference ? '' : 'text-positive'}`}><Money value={difference} sign="never" /></div>
          </div>
          <dl className="wl-dl acc-recon-dl">
            <div><dt>Statement balance</dt><dd><Money value={ending ?? 0} /></dd></div>
            <div><dt>Ticked balance</dt><dd><Money value={owed(state.cleared)} /></dd></div>
            <div><dt>Reconciled before</dt><dd><Money value={owed(state.base)} /></dd></div>
          </dl>
          {difference ? (
            <>
              <p className="wl-note tone-info"><Info size={17} aria-hidden /><span>
                <Masked>{difference > 0 ? `${text.money(difference)} more ${debt ? 'in payments' : 'money in'} is on the statement than you have ticked.` : `${text.money(-difference)} more ${debt ? 'in charges' : 'money out'} is on the statement than you have ticked.`}</Masked> Look for an entry that is unticked, missing or has the wrong amount.
              </span></p>
              {causes.length > 0 && <div className="acc-lead"><p className="strong acc-lead-in">Likely causes</p><Causes causes={causes} data={data} /></div>}
              <Button block onClick={() => void adjust()}>Finish with an adjustment</Button>
            </>
          ) : (
            <><p className="wl-note tone-positive"><PartyPopper size={17} aria-hidden /><span>Everything matches. Finish to lock in these entries.</span></p><Button block variant="primary" onClick={() => finish()}>Finish</Button></>
          )}
        </Card>
      </div>
    </div>
  )
}
