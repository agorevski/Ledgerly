import { Ellipsis, FileUp, GitMerge, Link2Off, ListTree, Plug, Star } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href, navigate } from '@/app'
import { isActive } from '@/app/sync'
import { fmtDate, fromDate } from '@/core/dates'
import { del } from '@/core/store'
import type { Account, BalanceSnapshot, LedgerData, SourceAccount } from '@/core/types'
import { isDebt } from '@/engine'
import { balanceConflicts, linkSource, setPrimarySource } from '@/integrations/pipeline'
import { Badge, Button, Card, confirm, IconButton, Menu, Money, toast, toastUndo } from '@/ui'
import { failed } from '../integrations/actions'
import { MoveSourceDialog } from '../integrations/Connect'
import { SourceRowsDialog } from '../integrations/Provenance'
import { balanceSource, entriesBySource, MANUAL, when } from '../integrations/sources'
import { useProvidersOf } from '../settings/providers'
import '../integrations/integrations.css'
import { save } from './actions'
import { plural } from './shared'

/** Where an account's data comes from, which source leads, and days on which they disagree. */
export function Sources({ account, data, onMerge }: { account: Account; data: LedgerData; onMerge: () => void }) {
  const [rows, setRows] = useState<SourceAccount | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const mine = useMemo(() => data.sourceAccounts.filter((s) => s.accountId === account.id), [data.sourceAccounts, account.id])
  const { counts, byHand } = useMemo(() => entriesBySource(data, account.id), [data, account.id])
  const files = useMemo(() => data.importBatches.filter((b) => b.kind === 'file' && b.accountIds.includes(account.id)).sort((a, b) => b.createdAt - a.createdAt), [data.importBatches, account.id])
  const providers = useProvidersOf(data.connections.filter((c) => mine.some((s) => s.connectionId === c.id)))
  const connectionOf = (id: string) => data.connections.find((c) => c.id === id)
  const ids = [...new Set(mine.map((s) => s.connectionId))]
  const primary = account.primarySource ?? (ids.length === 1 ? ids[0] : undefined)
  const several = new Set([...ids, ...(byHand ? [MANUAL] : [])]).size > 1

  const lead = (id: string) => void setPrimarySource(account.id, id).then(() => toast(`${id === MANUAL ? 'Files and your own entries now lead' : `${connectionOf(id)?.name ?? 'This source'} now leads`} for ${account.name}`), failed)
  const unlink = async (s: SourceAccount) => {
    if (!(await confirm({
      title: `Unlink ${s.name}?`, confirmLabel: 'Unlink',
      message: `Everything it brought in stays in ${account.name}. ${s.connectionId === MANUAL ? 'The next file for it asks where to go.' : 'New entries from it wait for your review until you link it again.'}`,
    }))) return
    try {
      await linkSource(s.id, null)
      if (account.primarySource === s.connectionId && s.connectionId !== MANUAL) await setPrimarySource(account.id, MANUAL)
      toast(`${s.name} is unlinked`)
    } catch (e) { failed(e) }
  }
  return (
    <Card title="Where this data comes from" aside={<Button size="sm" icon={<GitMerge size={15} />} onClick={onMerge}>Merge accounts</Button>}>
      <Conflicts account={account} data={data} primary={primary} onLead={lead} />
      <ul className="list-lined">
        {mine.map((s) => {
          const c = connectionOf(s.connectionId)
          const live = c && isActive(c)
          const name = providers.find((p) => p.id === c?.providerId)?.name
          const added = counts.get(s.connectionId) ?? 0
          return (
            <li key={s.id} className="acc-source">
              <span className="grow">
                <span className="strong">{s.name}{s.mask && ` ··${s.mask}`}</span>
                <span className="hint">
                  {c ? <a className="link" href={href('settings', ['integrations'])}>{c.name}{!live ? ', disconnected' : name ? `, through ${name}` : ', connected'}</a> : 'Files'}
                  {` · ${plural(added, 'entry', 'entries')} added`}{c?.lastSyncAt ? ` · updated ${when(c.lastSyncAt)}` : s.lastSeenAt ? ` · last seen ${fmtDate(fromDate(new Date(s.lastSeenAt)))}` : ''}
                </span>
              </span>
              {several && primary === s.connectionId && <Badge tone="accent">Main source</Badge>}
              <Menu
                label={`Actions for ${s.name}`} trigger={<IconButton size="sm" label={`Actions for source ${s.name}`} icon={<Ellipsis size={17} />} />}
                items={[
                  { label: 'See what it sent', icon: <ListTree size={16} />, onSelect: () => setRows(s) },
                  several && primary !== s.connectionId && { label: 'Make it the main source', icon: <Star size={16} />, onSelect: () => lead(s.connectionId) },
                  { label: 'Send to another account…', icon: <Plug size={16} />, onSelect: () => setMoving(s.id) },
                  { label: 'Unlink…', icon: <Link2Off size={16} />, tone: 'danger', onSelect: () => void unlink(s) },
                ]}
              />
            </li>
          )
        })}
        <li className="acc-source">
          <span className="grow"><span className="strong">Entered by you</span><span className="hint">{plural(byHand, 'entry', 'entries')}{!ids.includes(MANUAL) && counts.get(MANUAL) ? `, and ${counts.get(MANUAL)} from earlier files` : ''}</span></span>
          {several && primary === MANUAL && !ids.includes(MANUAL) && <Badge tone="accent">Main source</Badge>}
          {several && primary !== MANUAL && !ids.includes(MANUAL) && <Button size="sm" variant="ghost" onClick={() => lead(MANUAL)}>Make it the main source</Button>}
        </li>
      </ul>
      {files.length > 0 && <p className="hint st-space">Files: {files.slice(0, 3).map((b, i) => <span key={b.id}>{i > 0 && ', '}<a className="link" href={href('import', ['history', b.id])}>{b.fileName ?? 'Import'}</a>{b.status === 'rolled-back' && ' (undone)'}</span>)}{files.length > 3 && <> and <a className="link" href={href('import', ['history'])}>{files.length - 3} more</a></>}</p>}
      {!mine.length && (
        <div className="row-wrap ig-actions">
          <Button size="sm" icon={<FileUp size={15} />} onClick={() => navigate(href('import'))}>Import a file</Button>
          <Button size="sm" icon={<Plug size={15} />} onClick={() => navigate(href('settings', ['integrations']))}>Automatic updates</Button>
        </div>
      )}
      {rows && <SourceRowsDialog source={rows} onClose={() => setRows(null)} />}
      {moving && <MoveSourceDialog sourceId={moving} onClose={() => setMoving(null)} />}
    </Card>
  )
}

function Conflicts({ account, data, primary, onLead }: { account: Account; data: LedgerData; primary?: string; onLead: (id: string) => void }) {
  const [older, setOlder] = useState(false)
  const conflicts = useMemo(() => balanceConflicts(data, account.id), [data, account.id])
  const sourceOf = (s: BalanceSnapshot) => balanceSource(s, data.importBatches)
  // Settled when the main source gave exactly one of the figures.
  const open = conflicts.filter(({ preferred, others }) => sourceOf(preferred) !== account.primarySource || others.some((o) => sourceOf(o) === sourceOf(preferred) && o.balance !== preferred.balance))
  const settled = conflicts.length - open.length
  const nameOf = (s: BalanceSnapshot) => (s.source === 'user' ? 'Entered by you' : s.source === 'statement' ? 'Statement' : data.connections.find((c) => c.id === sourceOf(s))?.name ?? 'Institution')
  const remove = (s: BalanceSnapshot) => { save('Delete stated balance', [del('balanceSnapshots', s.id)]); toastUndo('Balance deleted') }
  if (!open.length) return settled ? <p className="hint">Sources gave different balances on {plural(settled, 'day')}. The main source is used{primary === MANUAL ? ': files and your own figures' : ''}.</p> : null
  return (
    <div className="acc-conflict" role="group" aria-label="Balances that disagree">
      <p><b>Your sources disagree about the balance</b><span className="hint">Choose which one to trust. The others are kept for reference, and no entry changes.</span></p>
      {open.slice(0, older ? undefined : 2).map(({ date, preferred, others }) => (
        <div key={date}>
          <p className="hint">{fmtDate(date)}</p>
          <ul>
            {[preferred, ...others].map((s) => {
              const from = sourceOf(s)
              const twin = [preferred, ...others].some((o) => o !== s && sourceOf(o) === from)
              const feeds = from === MANUAL || data.sourceAccounts.some((x) => x.connectionId === from && x.accountId === account.id)
              return (
                <li key={s.id}>
                  <span>{nameOf(s)} <Money value={isDebt(account.kind) ? -s.balance || 0 : s.balance} className="strong" /></span>
                  {twin && s.source === 'user' && !s.batchId ? <Button size="sm" onClick={() => remove(s)}>Delete this figure</Button>
                    : !twin && feeds && from !== account.primarySource && <Button size="sm" onClick={() => onLead(from)}>Trust this source</Button>}
                  {twin && s.batchId && <a className="link" href={href('import', ['history', s.batchId])}>See the import</a>}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {open.length > 2 && <div><Button size="sm" variant="ghost" onClick={() => setOlder(!older)}>{older ? 'Show fewer' : `Show ${open.length - 2} more`}</Button></div>}
    </div>
  )
}
