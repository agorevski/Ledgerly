import { ArrowDown, ArrowUp, CircleCheck, CircleDashed, Lock, Plus, ReceiptText, Repeat, Search } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import { type DateRange, href, navigate, openTransaction, save, useMedia, useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { put } from '@/core/store'
import type { Account, LedgerData, Transaction } from '@/core/types'
import { matchesTerms, plural, searchTerms } from '@/core/text'
import { register, type RegisterRow } from '@/engine'
import { Button, CategoryIcon, EmptyState, IconButton, MerchantAvatar, Money, TextField } from '@/ui'
import { detailOf, kindLabel, shareText } from '../investments/parts'

const PAGE = 100
const HEADINGS = {
  credit: ['Charges', 'Payments', 'Balance'], loan: ['Added', 'Payments', 'Balance'], investment: ['Cash out', 'Cash in', 'Cash balance'],
} as Record<string, string[]>

/** Text and icon for the category column. */
export function useDescribe(data: LedgerData, account: Account) {
  return useMemo(() => {
    const accounts = new Map(data.accounts.map((a) => [a.id, a.name]))
    const categories = new Map(data.categories.map((c) => [c.id, c]))
    const holdings = new Map(data.holdings.map((h) => [h.id, h]))
    return (r: RegisterRow) => {
      if (r.entry) {
        const e = r.entry
        const h = e.holdingId ? holdings.get(e.holdingId) : undefined
        const what = e.kind === 'buy' ? (e.cash ? 'Bought' : 'Already owned') : e.kind === 'sell' ? 'Sold' : kindLabel(e)
        return {
          payee: [what, h && (h.symbol || h.name)].filter(Boolean).join(' '),
          detail: [e.quantity && `${shareText(e.quantity.toString())} shares`, detailOf(e), !e.cash && 'no cash used'].filter(Boolean).join(', ') || 'Investment activity', category: undefined,
        }
      }
      const t = r.tx!
      if (t.type === 'transfer') {
        const out = t.accountId === account.id
        return { payee: t.payee || 'Transfer', detail: `Transfer ${out ? 'to' : 'from'} ${accounts.get((out ? t.toAccountId : t.accountId) ?? '') ?? 'another account'}`, category: { icon: 'arrow-left-right', color: '#5b7fa6' } }
      }
      const c = t.categoryId ? categories.get(t.categoryId) : undefined
      return { payee: t.payee || 'No merchant', detail: t.splits?.length ? `Split, ${plural(t.splits.length, 'part')}` : c?.name ?? 'Uncategorized', category: t.splits?.length ? { icon: 'receipt-text', color: '#7d858c' } : c }
    }
  }, [data.accounts, data.categories, data.holdings, account.id])
}

function StatusButton({ tx }: { tx: Transaction }) {
  if (tx.status === 'reconciled') return <IconButton size="sm" label="Reconciled with a statement" aria-disabled icon={<Lock size={15} className="text-3" />} onClick={(e) => e.stopPropagation()} />
  const cleared = tx.status === 'cleared'
  return (
    <IconButton
      size="sm" label={cleared ? 'Cleared. Mark as pending' : 'Pending. Mark as cleared'} icon={cleared ? <CircleCheck size={17} className="text-positive" /> : <CircleDashed size={17} />}
      onClick={(e) => { e.stopPropagation(); save('Change status', [put('transactions', { ...tx, status: cleared ? 'pending' : 'cleared' })]) }}
    />
  )
}

export function Register({ account, data, range }: { account: Account; data: LedgerData; range: DateRange }) {
  const today = useToday()
  const narrow = useMedia('(max-width: 760px)')
  const [query, setQuery] = useState('')
  const [oldest, setOldest] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const search = useDeferredValue(query)
  const describe = useDescribe(data, account)
  const all = useMemo(() => register(data, account.id), [data, account.id])
  // A running range also shows what is scheduled after today.
  const last = range.end === today ? '9999' : range.end
  const terms = useMemo(() => searchTerms(search), [search])
  const rows = useMemo(() => all.filter((r) => {
    if (r.date < range.start || r.date > last) return false
    if (!terms.length) return true
    const d = describe(r)
    return matchesTerms(`${d.payee} ${d.detail} ${r.tx?.notes ?? ''} ${r.tx?.tags.join(' ') ?? ''} ${(Math.abs(r.effect) / 100).toFixed(2)}`.toLowerCase(), terms)
  }), [all, range.start, last, terms, describe])
  const shown = useMemo(() => (oldest ? rows.slice(0, limit) : rows.slice(-limit).reverse()), [rows, limit, oldest])
  const totals = useMemo(() => rows.reduce((s, r) => ({ in: s.in + Math.max(0, r.effect), out: s.out + Math.max(0, -r.effect) }), { in: 0, out: 0 }), [rows])

  const open = (r: RegisterRow) => (r.entry ? navigate(r.entry.holdingId ? href('investments', r.entry.holdingId) : href('investments', 'activity', { account: account.id })) : openTransaction({ id: r.tx!.id }))
  const [outLabel, inLabel, balanceLabel] = HEADINGS[account.kind] ?? ['Payment', 'Deposit', 'Balance']
  // A valued asset does not follow its transactions, so a running balance would mislead.
  const valued = !!account.valuations?.length
  const opening = !terms.length && !valued && account.openingDate >= range.start && account.openingDate <= last && shown.length === rows.length

  const add = <Button size="sm" icon={<Plus size={16} />} onClick={() => openTransaction({ defaults: { accountId: account.id } })}>Add</Button>
  return (
    <section className="card acc-register" aria-label="Register">
      <div className="acc-register-bar">
        <h2 className="card-title">Register</h2>
        <span className="text-3 acc-totals">
          <span>{plural(rows.length, 'entry', 'entries')}</span>
          <span>In <Money value={totals.in} className="strong" /></span>
          <span>Out <Money value={totals.out} className="strong" /></span>
        </span>
        <span className="grow" />
        <TextField label="Search this register" hideLabel className="acc-search" value={query} onChange={(v) => { setQuery(v); setLimit(PAGE) }} prefix={<Search size={16} />} placeholder="Search" type="search" />
        {narrow && <IconButton variant="outline" size="sm" label={oldest ? 'Show newest first' : 'Show oldest first'} icon={oldest ? <ArrowUp size={16} /> : <ArrowDown size={16} />} onClick={() => setOldest(!oldest)} />}
        {add}
      </div>
      {!rows.length && !opening ? (
        <EmptyState compact icon={<ReceiptText size={20} />} title={terms.length ? 'Nothing matches' : all.length ? 'Nothing in this period' : 'No entries yet'}>
          {terms.length ? 'Try a different name, category or amount.' : all.length ? 'Pick a longer date range to see older entries.' : 'Entries you add to this account show up here with a running balance.'}
        </EmptyState>
      ) : narrow ? (
        <ul className="acc-list list-lined">
          {shown.map((r) => {
            const d = describe(r)
            return (
              <li key={r.id} className={r.date > today ? 'is-later' : ''}>
                <button type="button" className="list-row" onClick={() => open(r)}>
                  <MerchantAvatar name={d.payee} />
                  <span className="grow"><span className="truncate acc-block">{d.payee}</span><span className="hint truncate">{fmtDate(r.date)} · {d.detail}</span></span>
                  <span className="wl-end"><Money value={r.effect} sign="always" tone="income" /><span className="hint">{!valued && <Money value={r.balance} />}</span></span>
                </button>
                {r.tx ? <StatusButton tx={r.tx} /> : <span className="acc-nostatus" />}
              </li>
            )
          })}
          {opening && <li className="acc-opening"><span className="grow">Opening balance<span className="hint">{fmtDate(account.openingDate)}</span></span><Money value={account.openingBalance} /></li>}
        </ul>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th aria-sort={oldest ? 'ascending' : 'descending'}><button type="button" className="th-sort" onClick={() => setOldest(!oldest)}>Date {oldest ? <ArrowUp size={14} /> : <ArrowDown size={14} />}</button></th>
                <th>Merchant</th><th>Category</th><th className="t-center">Status</th>
                <th className="t-right">{outLabel}</th><th className="t-right">{inLabel}</th>{!valued && <th className="t-right">{balanceLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {opening && oldest && <Opening account={account} />}
              {shown.map((r) => {
                const d = describe(r)
                return (
                  <tr key={r.id} className={`row-click ${r.date > today ? 'is-later' : ''}`} onClick={() => open(r)}>
                    <td className="text-2 num acc-nowrap">{fmtDate(r.date)}</td>
                    <td>
                      <span className="row"><MerchantAvatar name={d.payee} /><button type="button" className="wl-link truncate" onClick={(e) => { e.stopPropagation(); open(r) }}>{d.payee}</button>
                        {r.tx?.recurringId && <Repeat size={14} className="text-3" aria-label="Repeats" />}</span>
                    </td>
                    <td className="text-2"><span className="row acc-category">{d.category ? <CategoryIcon category={d.category} size="sm" /> : !r.entry && <CategoryIcon size="sm" />}<span className="truncate">{d.detail}</span></span></td>
                    <td className="t-center">{r.tx && <StatusButton tx={r.tx} />}</td>
                    <td className="t-right">{r.effect < 0 && <Money value={-r.effect} />}</td>
                    <td className="t-right">{r.effect >= 0 && <Money value={r.effect} tone="income" />}</td>
                    {!valued && <td className="t-right strong"><Money value={r.balance} /></td>}
                  </tr>
                )
              })}
              {opening && !oldest && <Opening account={account} />}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown.length && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setLimit(limit + PAGE * 2)}>Show more ({(rows.length - shown.length).toLocaleString('en-US')} left)</Button></div>}
    </section>
  )
}

const Opening = ({ account }: { account: Account }) => (
  <tr className="acc-opening-row">
    <td className="text-2 num acc-nowrap">{fmtDate(account.openingDate)}</td><td colSpan={5} className="text-2">Opening balance</td>
    <td className="t-right strong"><Money value={account.openingBalance} /></td>
  </tr>
)
