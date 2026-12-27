import { TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { href, navigate } from '@/app'
import { isActive } from '@/app/sync'
import { fmtDate } from '@/core/dates'
import type { Account } from '@/core/types'
import { applyMerge, previewMerge, type MergeOptions, type MergePlan } from '@/integrations/pipeline'
import { AccountIcon, Button, Checkbox, Dialog, Money, Select, toast } from '@/ui'
import { failed, saveBackup } from '../settings/Backup'
import { inOrder, KIND_LABEL, plural, useData } from './shared'

const SHOWN = 100

/** Merges this account into another one that is the same real account. */
export function MergeDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const data = useData()
  const [target, setTarget] = useState<string | null>(null)
  const [options, setOptions] = useState<MergeOptions>({})
  const [plan, setPlan] = useState<MergePlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [backedUp, setBackedUp] = useState(false)
  const latest = useRef(0)
  const into = data.accounts.find((a) => a.id === target)
  const choices = inOrder(data.accounts.filter((a) => a.id !== account.id && a.kind === account.kind))
  const rows = useMemo(() => new Map(data.transactions.map((t) => [t.id, t])), [data.transactions])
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
    if (!ready || plan.needsBalance) return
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
  const pairs = plan?.pairs ?? []
  const group = (match: 'exact' | 'likely') => pairs.filter((p) => p.match === match)
  const list = (match: 'exact' | 'likely') => {
    const items = group(match)
    return (
      <div className="acc-pairs" tabIndex={0} role="group" aria-label={match === 'exact' ? 'Entries in both accounts' : 'Entries that may be the same'}>
        {items.slice(0, SHOWN).map((p) => {
          const [a, b] = [rows.get(p.fromId), rows.get(p.intoId)]
          if (!a || !b) return null
          return (
            <Checkbox
              key={p.fromId} checked={p.combine} onChange={(on) => setOptions((o) => ({ ...o, pairs: { ...o.pairs, [p.fromId]: on } }))}
              label={<span className="between"><span className="grow"><span className="truncate acc-block">{a.payee}</span><span className="hint truncate">{fmtDate(a.date)}{(b.payee !== a.payee || b.date !== a.date) && ` · other account: ${b.payee}, ${fmtDate(b.date)}`}</span></span><Money value={a.amount} /></span>}
            />
          )
        })}
        {items.length > SHOWN && <p className="hint">And {(items.length - SHOWN).toLocaleString('en-US')} more, treated the same way.</p>}
      </div>
    )
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={() => void save()} size="lg" closeOnBackdrop={false} title={`Merge ${account.name}`} description="When two accounts in Ledgerly are the same real account."
      footer={<><Button variant="ghost" onClick={backUp}>{backedUp ? 'Backup downloaded' : 'Download a backup first'}</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger" disabled={!ready || busy}>{busy ? 'Merging…' : 'Merge'}</Button></>}
    >
      <div className="stack-sm">
        {choices.length ? (
          <Select
            label="Merge into" value={target} placeholder="Choose the account to keep" onChange={(v) => { setTarget(v); setOptions({}); setPlan(null); setTried(false) }}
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
            </ul>
            {group('exact').length > 0 && <div><p className="strong">{plural(group('exact').length, 'entry is', 'entries are')} in both accounts</p><p className="hint">Ticked ones are combined into one. Untick any that are really two.</p>{list('exact')}</div>}
            {group('likely').length > 0 && <div><p className="strong">{plural(group('likely').length, 'entry', 'entries')} may be the same</p><p className="hint">The date or name differs. Tick the ones that are the same payment. The others are all kept.</p>{list('likely')}</div>}
            {plan.balances.from !== plan.balances.into ? (
              <fieldset className="acc-choice">
                <legend className="field-label">The balances differ. Which one is right today?</legend>
                {([['into', into.name, plan.balances.into], ['from', account.name, plan.balances.from]] as const).map(([key, name, value]) => (
                  <label key={key}><input type="radio" name="balance" checked={options.balance === key} onChange={() => setOptions((o) => ({ ...o, balance: key }))} /><span><b><Money value={value} /></b><span className="hint">As in {name}. The opening balance is adjusted to fit.</span></span></label>
                ))}
                {tried && plan.needsBalance && <p className="field-error" role="alert">Choose which balance is right.</p>}
              </fieldset>
            ) : <p className="text-2">Both have a balance of <Money value={plan.balances.into} className="strong" />, which stays the same.</p>}
            <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span><b>Merging cannot be undone.</b> Download a backup first if you are not sure.</span></p>
          </>
        )}
      </div>
    </Dialog>
  )
}
