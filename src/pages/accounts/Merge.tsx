import { TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { href, navigate, useLedgerData } from '@/app'
import { isActive } from '@/app/sync'
import { fmtDate } from '@/core/dates'
import type { Account } from '@/core/types'
import { plural } from '@/core/text'
import { txEffect } from '@/engine'
import { applyMerge, previewMerge, type MergeChoice, type MergeDifference, type MergeField, type MergeOptions, type MergePair, type MergePlan, type MergeValues } from '@/integrations/pipeline'
import { AccountIcon, Button, Checkbox, Dialog, Money, Select, toast } from '@/ui'
import { failed, saveBackup } from '../settings/Backup'
import { KINDS } from '../investments/parts'
import { inOrder, KIND_LABEL } from './shared'

const SHOWN = 100
const FIELD: Record<MergeField, string> = {
  payee: 'Name', notes: 'Notes', category: 'Category', terms: 'Date, price and amount', cost: 'Cost', description: 'Description', contribution: 'Contribution source',
  lots: 'Chosen lots', recurring: 'Repeating payment', checkNumber: 'Check number',
}

/** Merges this account into another one that is the same real account. */
export function MergeDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const data = useLedgerData()
  const [target, setTarget] = useState<string | null>(null)
  const [options, setOptions] = useState<MergeOptions>({})
  const [plan, setPlan] = useState<MergePlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [backedUp, setBackedUp] = useState(false)
  const [more, setMore] = useState<Partial<Record<'exact' | 'likely', number>>>({})
  const latest = useRef(0)
  const into = data.accounts.find((a) => a.id === target)
  const choices = inOrder(data.accounts.filter((a) => a.id !== account.id && a.kind === account.kind))
  // One connection lists each real account once, so two of its accounts are never the same.
  const twin = target && data.connections.find((c) => isActive(c) && [account.id, target].every((id) => data.sourceAccounts.some((s) => s.connectionId === c.id && s.accountId === id)))

  useEffect(() => {
    if (!target || busy) return
    const turn = ++latest.current
    previewMerge(account.id, target, options).then(
      (p) => { if (turn === latest.current) { setPlan(p); setError(null) } },
      (e: Error) => { if (turn === latest.current) setError(e.message) },
    )
  }, [account.id, target, options, data, busy])

  const blocker = twin ? `${twin.name} lists these as two different accounts, so they should stay apart.` : plan?.blockers[0]
  const ready = into && plan && !blocker
  const save = async () => {
    setTried(true)
    if (!ready || plan.needsBalance || plan.undecided) return
    setBusy(true)
    try {
      await applyMerge(account.id, into.id, options)
      onClose()
      navigate(href('accounts', into.id), { replace: true })
      toast(`${account.name} was merged into ${into.name}`)
    } catch (e) {
      setBusy(false)
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const backUp = () => void saveBackup().then((p) => {
    if (p) toast({ tone: 'error', message: 'Your data has a problem. Make the backup under Settings, Data and backup, where it is explained.' })
    else setBackedUp(true)
  }, failed)
  // Pairs with something to choose come first, so that none is hidden behind the limit.
  const pairs = useMemo(() => [...(plan?.pairs ?? [])].sort((a, b) => Number(!!(b.differences.length + b.lost.length)) - Number(!!(a.differences.length + a.lost.length))), [plan])
  const group = (match: 'exact' | 'likely') => pairs.filter((p) => p.match === match)
  const holdings = useMemo(() => new Map(data.holdings.map((h) => [h.id, h.symbol || h.name])), [data.holdings])
  const categories = useMemo(() => new Map(data.categories.map((c) => [c.id, c.name])), [data.categories])
  const choose = (id: string, field: MergeField, choice: MergeChoice) => setOptions((o) => ({ ...o, values: { ...o.values, [id]: { ...o.values?.[id], [field]: choice } } }))
  const valueText = (field: MergeField, v: MergeValues): ReactNode => {
    if (field === 'category') {
      const parts = v.splits?.length ? v.splits.map((s) => <span key={s.id}>{categories.get(s.categoryId) ?? 'Deleted category'} <Money value={s.amount} />{s.note && ` (${s.note})`} </span>) : v.categoryId ? categories.get(v.categoryId) ?? 'Deleted category' : 'No category'
      return <>{parts}{v.classification && ` · ${v.classification}`}</>
    }
    if (field === 'terms') return <>{v.date && fmtDate(v.date)} · {v.kind && KINDS[v.kind].label}{v.price && ` at ${v.price}`} · <Money value={v.cash ?? 0} />{!!v.fee && <>, fee <Money value={v.fee} /></>}</>
    if (field === 'cost') return <Money value={v.costBasis ?? 0} />
    if (field === 'lots') return v.lots?.map((l) => l.quantity).join(' + ')
    if (field === 'recurring') return data.recurring.find((r) => r.id === v.recurringId)?.name ?? 'Linked'
    return v[field]
  }
  const difference = (p: MergePair, d: MergeDifference) => (
    <fieldset key={d.field} className="acc-differ">
      <legend className="hint">{FIELD[d.field]}</legend>
      {([['into', d.into], ['from', d.from], ...(d.field === 'notes' ? [['both', undefined] as const] : [])] as [MergeChoice, MergeValues | undefined][]).map(([choice, v]) => (
        <label key={choice}><input type="radio" name={`${p.fromId}-${d.field}`} checked={(options.values?.[p.fromId]?.[d.field] ?? d.choice) === choice} onChange={() => choose(p.fromId, d.field, choice)} /><span>{v ? valueText(d.field, v) : 'Keep both'}</span></label>
      ))}
      {tried && !d.choice && <p className="field-error" role="alert">Choose which one to keep.</p>}
    </fieldset>
  )
  const nameOf = (e: MergePair['from']) => ('payee' in e ? e.payee : [KINDS[e.kind].label, e.quantity, e.holdingId && holdings.get(e.holdingId)].filter(Boolean).join(' '))
  const amountOf = (p: MergePair, e: MergePair['from']) => ('payee' in e ? txEffect(e, e === p.from ? account.id : target!) : e.cash)
  const transferTo = (p: MergePair, e: MergePair['from']) => ('payee' in e && e.type === 'transfer' ? `transfer with ${data.accounts.find((a) => a.id === (e.accountId === (e === p.from ? account.id : target) ? e.toAccountId : e.accountId))?.name ?? 'another account'}` : '')
  const list = (match: 'exact' | 'likely') => {
    const items = group(match)
    const shown = items.slice(0, more[match] ?? SHOWN)
    return (
      <div className="acc-pairs" tabIndex={0} role="group" aria-label={match === 'exact' ? 'Entries in both accounts' : 'Entries that may be the same'}>
        {shown.map((p) => {
          const [a, b] = [p.from, p.into]
          const [mine, theirs] = [[fmtDate(a.date), transferTo(p, a)], [nameOf(b) !== nameOf(a) && nameOf(b), b.date !== a.date && fmtDate(b.date), transferTo(p, b) !== transferTo(p, a) && (transferTo(p, b) || 'not a transfer')]].map((l) => l.filter(Boolean).join(', '))
          return (
            <div key={p.fromId}>
              <Checkbox
                checked={options.pairs?.[p.fromId] ?? p.combine} onChange={(on) => setOptions((o) => ({ ...o, pairs: { ...o.pairs, [p.fromId]: on } }))}
                label={<span className="between"><span className="grow"><span className="truncate acc-block">{nameOf(a)}</span><span className="hint acc-block">{mine}{theirs && ` · in ${into?.name}: ${theirs}`}</span></span><span className="t-right"><Money value={amountOf(p, a)} />{amountOf(p, b) !== amountOf(p, a) && <span className="hint acc-block"><Money value={amountOf(p, b)} /></span>}</span></span>}
              />
              {p.differences.map((d) => difference(p, d))}
              {p.lost.map((l) => <p key={l.field} className="hint acc-lost">Not kept: {FIELD[l.field].toLowerCase()} {valueText(l.field, l.value)}</p>)}
            </div>
          )
        })}
        {items.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setMore((m) => ({ ...m, [match]: shown.length + SHOWN }))}>Show more ({(items.length - shown.length).toLocaleString('en-US')} left)</Button>}
      </div>
    )
  }
  const shares = (plan?.shares ?? []).filter((s) => s.from !== '0' || (s.into !== '0' && s.after !== s.into))
  const value = (v: string | number | undefined) => (typeof v === 'number' ? <Money value={v} /> : v ?? 'nothing')
  return (
    <Dialog
      open onClose={onClose} onSubmit={() => void save()} size="lg" closeOnBackdrop={false} title={`Merge ${account.name}`} description="When two accounts in Ledgerly are the same real account."
      footer={<><Button variant="ghost" onClick={backUp}>{backedUp ? 'Backup downloaded' : 'Download a backup first'}</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger" disabled={!ready || busy}>{busy ? 'Merging…' : 'Merge'}</Button></>}
    >
      <div className="stack-sm">
        {choices.length ? (
          <Select
            label="Merge into" value={target} placeholder="Choose the account to keep" onChange={(v) => { setTarget(v); setOptions({}); setPlan(null); setMore({}); setTried(false) }}
            options={choices.map((a) => ({ value: a.id, label: a.name, description: [KIND_LABEL[a.kind], a.institution, a.archived && 'archived'].filter(Boolean).join(' · '), icon: <AccountIcon account={a} size="sm" /> }))}
          />
        ) : <p className="text-2">There is no other {KIND_LABEL[account.kind].toLowerCase()} account to merge with. Only accounts of the same type can be merged.</p>}
        {(blocker || error) && <p className="field-error" role="alert">{blocker ?? error}</p>}
        {ready && (
          <>
            <ul className="acc-effects">
              <li>{plural(plan.moved, 'entry', 'entries')} will move to {into.name}. {account.name} disappears.</li>
              <li>Its sources, holdings, recurring payments, goals and rules move too. Where each entry came from is kept.</li>
              {plan.internal.length > 0 && <li>{plural(plan.internal.length, 'transfer')} between the two {plan.internal.length === 1 ? 'is' : 'are'} removed, because they become one account.</li>}
              {plan.keptTransfers.length > 0 && <li>{plan.keptTransfers.length === 1 ? 'One transfer with another account is in both. Both copies stay' : `${plural(plan.keptTransfers.length, 'transfer')} with other accounts are in both. Both copies stay`}, because the other account counts each of them. Delete a copy afterwards if it is a duplicate.</li>}
            </ul>
            {group('exact').length > 0 && <div><p className="strong">{plural(group('exact').length, 'entry is', 'entries are')} in both accounts</p><p className="hint">Ticked ones are combined into one. Untick any that are really two.</p>{list('exact')}</div>}
            {group('likely').length > 0 && <div><p className="strong">{plural(group('likely').length, 'entry', 'entries')} may be the same</p><p className="hint">The date or name differs. Tick the ones that are the same payment. The others are all kept.</p>{list('likely')}</div>}
            {shares.length > 0 && (
              <div>
                <p className="strong">Shares after merging</p>
                <table className="table acc-shares"><thead><tr><th scope="col">Holding</th><th scope="col" className="t-right">{account.name}</th><th scope="col" className="t-right">{into.name}</th><th scope="col" className="t-right">After</th></tr></thead>
                  <tbody>{shares.map((s) => <tr key={s.holdingId}><td>{s.symbol || s.name}</td><td className="t-right">{s.from}</td><td className="t-right">{s.into}</td><td className="t-right strong">{s.after}</td></tr>)}</tbody>
                </table>
                {shares.some((s) => s.from !== '0' && s.into !== '0' && Number(s.after) > Math.max(Number(s.from), Number(s.into))) && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>Shares that both accounts hold would be added up. If they are the same shares, tick the matching entries above, or delete one copy before merging.</span></p>}
              </div>
            )}
            {plan.dropped.length > 0 && <div><p className="strong">Details that will not be kept</p><ul className="acc-effects">{plan.dropped.map((d) => <li key={d.label}>{d.label}: {value(d.from)} gives way to {value(d.into)}</li>)}</ul></div>}
            {plan.balances.from !== plan.balances.into ? (
              <fieldset className="acc-choice">
                <legend className="field-label">The balances differ. Which one is right today?</legend>
                {([['into', into.name, plan.balances.into], ['from', account.name, plan.balances.from]] as const).map(([key, name, value]) => (
                  <label key={key}><input type="radio" name="balance" checked={options.balance === key} onChange={() => setOptions((o) => ({ ...o, balance: key }))} /><span><b><Money value={value} /></b><span className="hint">As in {name}. The opening balance is adjusted to fit.</span></span></label>
                ))}
                {tried && plan.needsBalance && <p className="field-error" role="alert">Choose which balance is right.</p>}
              </fieldset>
            ) : <p className="text-2">Both have a balance of <Money value={plan.balances.into} className="strong" />, which stays the same.</p>}
            {tried && plan.undecided > 0 && <p className="field-error" role="alert">{plural(plan.undecided, 'choice is', 'choices are')} still open above.</p>}
            <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span><b>Merging cannot be undone.</b> Download a backup first if you are not sure.</span></p>
          </>
        )}
      </div>
    </Dialog>
  )
}
