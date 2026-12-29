import { ArrowLeftRight, Check, CopyPlus, SkipForward } from 'lucide-react'
import { useState } from 'react'
import { fmtDate } from '@/core/dates'
import { useLedger } from '@/core/store'
import type { Cents } from '@/core/types'
import { txEffect } from '@/engine'
import type { Decision, ImportPlan, PlanItem, Target } from '@/integrations/pipeline'
import { Button, IconButton, Money, MoneyInput, Segmented } from '@/ui'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLedgerData } from '@/app'
import { KINDS } from '../investments/parts'
import { STATUS_LABEL } from '../transactions/shared'
import { needsCash, needsDirection, outcomeOf, sourceRow } from './logic'
import { described } from './parts'

interface Side { date: string; title: string; amount?: Cents; unknown?: string; lines: Record<string, string | undefined> }

/** An existing row, seen from the account the incoming row belongs to. */
export const useTarget = () => {
  const data = useLedgerData()
  return (t: Target | undefined, accountId?: string): Side | null => {
    if (!t) return null
    const account = (id?: string) => data.accounts.find((a) => a.id === id)?.name
    if (t.table === 'transactions') {
      const x = data.transactions.find((r) => r.id === t.id)
      if (!x) return null
      return {
        date: x.date, title: x.payee || 'Transaction', amount: txEffect(x, accountId ?? x.accountId),
        lines: { Account: x.type === 'transfer' ? `${account(x.accountId)} to ${account(x.toAccountId)}` : account(x.accountId), Category: x.type === 'transfer' ? 'Transfer' : data.categories.find((c) => c.id === x.categoryId)?.name ?? (x.splits?.length ? 'Split' : 'None'), Status: STATUS_LABEL[x.status], Notes: x.notes },
      }
    }
    if (t.table === 'activities') {
      const x = data.activities.find((r) => r.id === t.id)
      if (!x) return null
      const h = data.holdings.find((r) => r.id === x.holdingId)
      return { date: x.date, title: [KINDS[x.kind].label, h?.symbol || h?.name].filter(Boolean).join(' '), amount: x.cash, lines: { Account: account(x.accountId), Shares: x.quantity, Price: x.price, Notes: x.description } }
    }
    if (t.table === 'trades') {
      const x = data.trades.find((r) => r.id === t.id)
      const h = x && data.holdings.find((r) => r.id === x.holdingId)
      return x ? { date: x.date, title: `${KINDS[x.kind].label} ${h?.symbol || h?.name || ''}`, lines: { Account: account(h?.accountId), Shares: String(x.shares), Price: String(x.price / 100) } } : null
    }
    if (t.table === 'balanceSnapshots') {
      const x = data.balanceSnapshots.find((r) => r.id === t.id)
      return x ? { date: x.date, title: 'Balance already recorded', amount: x.balance, lines: { Account: account(x.accountId) } } : null
    }
    const x = data.retirementDetails.find((r) => r.id === t.id)
    return x ? { date: x.asOf, title: 'Plan details already recorded', amount: x.vestedBalance, lines: { Account: account(x.accountId), 'Vested share': x.vestedRatio } } : null
  }
}

export function Compare({ plan, item, decision, onDecide }: { plan: ImportPlan; item: PlanItem; decision?: Decision; onDecide: (d: Decision | null) => void }) {
  const target = useTarget()
  const accounts = useLedger((s) => s.accounts)
  const row = sourceRow(plan.batch, item)
  const options = item.candidates?.length ? item.candidates : item.target ? [item.target] : []
  const chosen = decision?.do === 'match' ? Math.max(0, options.findIndex((o) => o.id === decision.targetId)) : 0
  const [at, setAt] = useState(chosen)
  const [cash, setCash] = useState<Cents | null>(decision?.do === 'import' ? decision.edits?.cash ?? null : null)
  const [direction, setDirection] = useState<'in' | 'out' | undefined>(decision?.do === 'import' ? decision.edits?.direction : undefined)
  const other = target(options[at], item.accountId)
  const place = plan.accounts.find((a) => a.key === item.accountKey)
  const name = place?.account?.name ?? accounts.find((a) => a.id === item.accountId)?.name
  const d = row && described(item.kind, row)
  const state = outcomeOf(item, decision)
  const cashNeeded = needsCash(plan, item)
  const turns = needsDirection(item) === 'choose'
  const add = () => onDecide({ do: 'import', ...(cash !== null || direction ? { edits: { ...(cash !== null ? { cash } : {}), ...(direction ? { direction } : {}) } } : {}) })
  const extra = row as { quantity?: string; price?: string; memo?: string; category?: string; pending?: boolean } | undefined
  const mine: Side | null = d ? {
    date: d.date, title: d.title, amount: d.amount, unknown: d.unknown,
    lines: { Account: name, Category: extra?.category, Status: item.kind === 'transaction' ? (extra?.pending ? 'Pending' : 'Cleared') : undefined, Shares: extra?.quantity, Price: extra?.price, Notes: item.kind === 'activity' ? (row as { description?: string }).description : extra?.memo },
  } : null
  const fields = [...new Set([...Object.keys(mine?.lines ?? {}), ...Object.keys(other?.lines ?? {})])].filter((k) => mine?.lines[k] || other?.lines[k])
  const location = row?.location
  const removal = item.kind === 'removal'
  return (
    <div className="im-panel">
      <p className="im-why">{item.message ?? 'Decide what to do with this row.'}</p>
      {(item.warnings ?? []).filter((w) => w !== item.message).map((w) => <p key={w} className="hint text-warning">{w}</p>)}
      <table className="im-sides">
        <thead><tr><td /><th scope="col">{removal ? 'The source removed' : 'In the file'}</th>{(other || options.length > 0) && <th scope="col">Already in Ledgerly</th>}</tr></thead>
        <tbody>
          {mine && <tr><th scope="row">Date</th><td className={other && other.date !== mine.date ? 'is-diff' : ''}>{fmtDate(mine.date)}</td>{other && <td>{fmtDate(other.date)}</td>}</tr>}
          {!mine && other && <tr><th scope="row">Date</th><td>Removed</td><td>{fmtDate(other.date)}</td></tr>}
          <tr><th scope="row">Name</th><td className={mine && other && other.title.toLowerCase() !== mine.title.toLowerCase() ? 'is-diff' : ''}>{mine?.title ?? 'Removed'}</td>{other && <td>{other.title}</td>}</tr>
          <tr>
            <th scope="row">Amount</th><td className={mine && other && other.amount !== mine.amount ? 'is-diff' : ''}>{mine?.amount !== undefined ? <Money value={mine.amount} sign="always" /> : mine ? mine.unknown ?? 'Not stated' : ''}</td>
            {other && <td>{other.amount !== undefined ? <Money value={other.amount} sign="always" /> : 'Not stated'}</td>}
          </tr>
          {fields.map((k) => <tr key={k}><th scope="row">{k}</th><td>{mine?.lines[k] ?? ''}</td>{other && <td>{other.lines[k] ?? ''}</td>}</tr>)}
        </tbody>
      </table>
      {options.length > 1 && (
        <div className="row im-others">
          <IconButton size="sm" label="Previous possible match" icon={<ChevronLeft size={16} />} disabled={!at} onClick={() => setAt(at - 1)} />
          <span className="text-2">Possible match {at + 1} of {options.length}</span>
          <IconButton size="sm" label="Next possible match" icon={<ChevronRight size={16} />} disabled={at === options.length - 1} onClick={() => setAt(at + 1)} />
        </div>
      )}
      {location && (location.row || location.page) && <p className="hint">{location.page ? `Page ${location.page}` : `Line ${location.row}`}{location.file ? ` of ${location.file}` : ''}</p>}
      {cashNeeded && <MoneyInput label="What did this do to the cash in the account?" value={cash} allowNegative onChange={setCash} hint="Negative when money left. Enter 0 if it did not change." />}
      {turns && (
        <div className="stack-sm">
          <p className="strong">Which way did the shares go?</p>
          <Segmented size="sm" label="Which way did the shares go" value={direction ?? ('' as 'in')} onChange={setDirection} options={[{ value: 'in', label: 'Shares came in' }, { value: 'out', label: 'Shares went out' }]} />
        </div>
      )}
      <div className="im-panel-acts">
        {removal ? (
          <>
            <Button icon={<Check size={16} aria-hidden />} aria-pressed={decision?.do === 'remove'} onClick={() => onDecide({ do: 'remove' })}>Remove it here too</Button>
            <Button aria-pressed={decision?.do === 'skip'} onClick={() => onDecide({ do: 'skip' })}>Keep it</Button>
          </>
        ) : item.reason === 'balance-conflict' ? (
          <>
            <Button aria-pressed={decision?.do === 'import'} onClick={add}>Use the new balance</Button>
            <Button aria-pressed={decision?.do === 'skip'} onClick={() => onDecide({ do: 'skip' })}>Keep the old one</Button>
          </>
        ) : (
          <>
            {options.length > 0 && <Button icon={<ArrowLeftRight size={16} aria-hidden />} aria-pressed={state === 'match'} disabled={!other} onClick={() => onDecide({ do: 'match', targetId: options[at].id })}>{item.reason === 'pending-posted' ? 'It is the same, update it' : 'It is the same entry'}</Button>}
            <Button icon={<CopyPlus size={16} aria-hidden />} aria-pressed={state === 'import'} disabled={(cashNeeded && cash === null) || (turns && !direction)} onClick={add}>{options.length ? 'It is separate, add it' : 'Import it'}</Button>
            <Button icon={<SkipForward size={16} aria-hidden />} aria-pressed={state === 'skip'} onClick={() => onDecide({ do: 'skip' })}>Leave it out</Button>
          </>
        )}
        <Button variant="ghost" aria-pressed={decision?.do === 'review'} onClick={() => onDecide({ do: 'review' })}>Decide later</Button>
      </div>
    </div>
  )
}
