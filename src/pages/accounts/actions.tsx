import { useMemo, useState, type ReactNode } from 'react'
import { useToday } from '@/app'
import { isActive } from '@/app/sync'
import { put, snapshot, useLedger, type Change } from '@/core/store'
import type { Account } from '@/core/types'
import { balances, isFinished } from '@/engine'
import { AccountIcon, Button, confirm, Dialog, Select, toastUndo } from '@/ui'
import { accountUse, moveTargets, planDelete } from './logic'
import { inOrder, KIND_LABEL, plural, useData } from './shared'

export const save = (label: string, changes: Change[]) => void useLedger.getState().commit(label, changes).catch(() => undefined)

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
  save('Archive account', [put('accounts', { ...account, archived: true }), ...active.map((r) => put('recurring', { ...r, paused: true }))])
  toastUndo(`${account.name} archived`)
}

export function restoreAccount(account: Account) {
  save('Restore account', [put('accounts', { ...account, archived: false })])
  toastUndo(`${account.name} is active again. Recurring payments stay paused until you resume them.`)
}

export function DeleteAccountDialog({ account, onClose, onDeleted }: { account: Account; onClose: () => void; onDeleted?: () => void }) {
  const data = useData()
  const today = useToday()
  const use = useMemo(() => accountUse(data, account.id), [data, account.id])
  const targets = useMemo(() => inOrder(moveTargets(data, account.id)), [data, account.id])
  const [mode, setMode] = useState<'delete' | 'move'>('delete')
  const [target, setTarget] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const hasHistory = use.transactions + use.holdings + use.recurring + use.activity + use.records > 0
  const moving = mode === 'move'
  const to = data.accounts.find((a) => a.id === target)

  const submit = () => {
    setTried(true)
    if (moving && !target) return
    save('Delete account', planDelete(data, account.id, moving ? target! : undefined))
    onClose()
    onDeleted?.()
    toastUndo(moving ? `${account.name} was merged into ${to!.name}` : `${account.name} deleted`)
  }

  const own = use.transactions - use.transfers
  const live = data.connections.find((c) => isActive(c) && data.sourceAccounts.some((s) => s.connectionId === c.id && s.accountId === account.id))
  const lines: ReactNode[] = moving
    ? [
        use.transactions > 0 && `${plural(use.transactions, 'transaction')} will move. Transfers between the two accounts are removed, because they cancel out.`,
        use.holdings > 0 && `${plural(use.holdings, 'holding')} will move.`,
        use.activity > 0 && `${plural(use.activity, 'investment entry', 'investment entries')} will move.`,
        (use.records > 0 || data.balanceSnapshots.some((x) => x.accountId === target)) && 'Balances from statements are deleted, because they do not describe the combined account. Retirement details move.',
        use.recurring > 0 && `${plural(use.recurring, 'recurring payment')} will use the new account.`,
        'The two balances are added together. If both are the same real account, cancel and use “Merge with another account” instead.',
        live && `New entries from ${live.name} will go to the account you choose.`,
      ]
    : [
        own > 0 && `${plural(own, 'transaction')} will be deleted.`,
        use.transfers > 0 && `${plural(use.transfers, 'transfer')} will become uncategorized income or spending in the other account, so that its balance stays right.`,
        use.holdings > 0 && `${plural(use.holdings, 'holding')} will be deleted.`,
        use.activity > 0 && `${plural(use.activity, 'investment entry', 'investment entries')} will be deleted.`,
        use.records > 0 && `${plural(use.records, 'balance or retirement record')} will be deleted.`,
        use.recurring > 0 && `${plural(use.recurring, 'recurring payment')} will be deleted.`,
        use.goals > 0 && `${plural(use.goals, 'savings goal')} will no longer be linked to an account. The money saved is kept.`,
        use.scenarios > 0 && `${plural(use.scenarios, 'saved scenario')} will lose the extra payment towards this account.`,
        live && `${live.name} stays connected. Its new entries for this account will wait for your review.`,
        !hasHistory && 'Nothing else uses this account.',
      ]
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} title={`Delete ${account.name}?`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger">{moving ? 'Move and delete' : 'Delete account'}</Button></>}
    >
      <div className="stack-sm">
        {hasHistory && targets.length > 0 && (
          <fieldset className="acc-choice">
            <legend className="sr-only">What should happen to its history?</legend>
            <label><input type="radio" name="mode" checked={!moving} onChange={() => setMode('delete')} /><span><b>Delete its history</b><span className="hint">For an account added by mistake</span></span></label>
            <label><input type="radio" name="mode" checked={moving} onChange={() => setMode('move')} /><span><b>Move its history to another account</b><span className="hint">Keeps every transaction</span></span></label>
          </fieldset>
        )}
        {moving && (
          <Select
            label="Move to" value={target} onChange={setTarget} placeholder="Choose an account" error={tried && !target ? 'Choose where the history should go.' : null}
            options={targets.map((a) => ({ value: a.id, label: a.name, description: KIND_LABEL[a.kind], icon: <AccountIcon account={a} size="sm" /> }))}
          />
        )}
        <ul className="acc-effects">{lines.filter(Boolean).map((l, i) => <li key={i}>{l}</li>)}</ul>
        {!account.archived && (
          <p className="hint">
            If you closed this account, <button type="button" className="link" onClick={() => { onClose(); void archiveAccount(account, today) }}>archive it instead</button> to keep past reports correct.
          </p>
        )}
      </div>
    </Dialog>
  )
}
