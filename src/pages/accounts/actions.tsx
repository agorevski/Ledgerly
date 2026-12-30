import { useMemo, useState } from 'react'
import { save, useLedgerData, useToday } from '@/app'
import { isActive } from '@/app/sync'
import { put, snapshot } from '@/core/store'
import type { Account } from '@/core/types'
import { plural } from '@/core/text'
import { balances, isFinished } from '@/engine'
import { AccountIcon, Button, confirm, Dialog, inOrder, KIND_LABEL, Select } from '@/ui'
import { moveTargets, planDelete } from '@/data/accounts'

/** Still imported from here by the exposure page. */
export { save }

export async function archiveAccount(account: Account, today: string) {
  const data = snapshot()
  const active = data.recurring.filter((r) => (r.accountId === account.id || r.toAccountId === account.id) && !r.paused && !isFinished(r))
  const balance = balances(data, today)[account.id]
  const ok = await confirm({
    title: `Archive ${account.name}?`, confirmLabel: 'Archive',
    message: <>
      It moves out of your everyday lists. Its history is kept{balance ? ', and its balance still counts towards your net worth' : ''}.
      {active.length > 0 && ` ${plural(active.length, 'recurring payment')} that ${active.length === 1 ? 'uses' : 'use'} it will be paused.`}
    </>,
  })
  if (!ok) return
  save('Archive account', [put('accounts', { ...account, archived: true }), ...active.map((r) => put('recurring', { ...r, paused: true }))], { undo: `${account.name} archived` })
}

export function restoreAccount(account: Account) {
  save('Restore account', [put('accounts', { ...account, archived: false })], { undo: `${account.name} is active again. Recurring payments stay paused until you resume them.` })
}

export function DeleteAccountDialog({ account, onClose, onDeleted }: { account: Account; onClose: () => void; onDeleted?: () => void }) {
  const data = useLedgerData()
  const today = useToday()
  const targets = useMemo(() => inOrder(moveTargets(data, account.id)), [data, account.id])
  const [mode, setMode] = useState<'delete' | 'move'>('delete')
  const [target, setTarget] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const moving = mode === 'move'
  const to = moving ? targets.find((a) => a.id === target) : undefined
  const plan = useMemo(() => planDelete(data, account.id, to?.id), [data, account.id, to?.id])

  const submit = () => {
    setTried(true)
    if (moving && !to) return
    save('Delete account', plan.changes, { undo: to ? `${account.name} was merged into ${to.name}` : `${account.name} deleted` })
    onClose()
    onDeleted?.()
  }

  const live = data.connections.find((c) => isActive(c) && data.sourceAccounts.some((s) => s.connectionId === c.id && s.accountId === account.id))
  const lines = moving && !to ? ['Choose an account to preview the move.'] : [...plan.effects]
  if (live && (!moving || to)) lines.push(to ? `New entries from ${live.name} will go to the account you choose.` : `${live.name} stays connected. Its new entries for this account will wait for your review.`)
  if (!lines.length) lines.push('Nothing else uses this account.')
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} title={`Delete ${account.name}?`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger">{moving ? 'Move and delete' : 'Delete account'}</Button></>}
    >
      <div className="stack-sm">
        {(moving || plan.effects.length > 0) && targets.length > 0 && (
          <fieldset className="acc-choice">
            <legend className="sr-only">What should happen to its history?</legend>
            <label><input type="radio" name="mode" checked={!moving} onChange={() => setMode('delete')} /><span><b>Delete its history</b><span className="hint">For an account added by mistake</span></span></label>
            <label><input type="radio" name="mode" checked={moving} onChange={() => setMode('move')} /><span><b>Move its history to another account</b><span className="hint">Combines the two balances</span></span></label>
          </fieldset>
        )}
        {moving && (
          <Select
            label="Move to" value={to?.id ?? null} onChange={setTarget} placeholder="Choose an account" error={tried && !to ? 'Choose where the history should go.' : null}
            options={targets.map((a) => ({ value: a.id, label: a.name, description: KIND_LABEL[a.kind], icon: <AccountIcon account={a} size="sm" /> }))}
          />
        )}
        <ul className="acc-effects">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
        {!account.archived && (
          <p className="hint">
            If you closed this account, <button type="button" className="link" onClick={() => { onClose(); void archiveAccount(account, today) }}>archive it instead</button> to keep past reports correct.
          </p>
        )}
      </div>
    </Dialog>
  )
}
