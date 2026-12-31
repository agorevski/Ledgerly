import { CircleCheck, DatabaseBackup, FileSpreadsheet, FileUp, ShieldCheck, Sparkles, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { href, navigate, useToday } from '@/app'
import { isActive } from '@/app/sync'
import { diffDays, fmtDate, fromDate, todayISO } from '@/core/dates'
import { emptyData, snapshot, TABLES, useLedger } from '@/core/store'
import { download } from '@/core/text'
import { forgetPublished } from '@/data/exposure-live'
import { Button, Card, confirm, Dialog, TextField, toast } from '@/ui'
import { BackupProblemDialog } from './Backup'
import { forgetPairing, formatBytes, providerNames } from './logic'
import { readBackup, RestoreDialog, type Restore } from './Restore'
import { useProvidersOf } from '@/app/providers'
import { type BackupProblem, failed, saveBackup } from '@/app/backup'


export const useBackupAge = () => {
  const at = useLedger((s) => s.settings.lastBackupAt)
  const today = useToday()
  if (!at) return { at: null, days: null, text: 'Never' }
  const date = fromDate(new Date(at))
  const days = Math.max(0, diffDays(date, today))
  return { at, days, text: `${fmtDate(date)}${days === 0 ? ', today' : days === 1 ? ', yesterday' : `, ${days} days ago`}` }
}

function Action({ icon, title, children, action }: { icon: ReactNode; title: string; children: ReactNode; action: ReactNode }) {
  return (
    <div className="st-action">
      <span className="tile tile-md tone-neutral">{icon}</span>
      <div className="grow"><h3>{title}</h3><p className="hint">{children}</p></div>
      {action}
    </div>
  )
}

/** Replacing the ledger forgets connections, but they go on at the provider. */
function ConnectedNote() {
  const connections = useLedger((s) => s.connections)
  const active = connections.filter(isActive)
  const providers = useProvidersOf(active)
  const live = active.length
  if (!live) return null
  const names = providerNames(providers)
  return <p className="st-status is-warning"><TriangleAlert size={18} aria-hidden /><span>{live === 1 ? 'One institution is' : `${live} institutions are`} connected through {names}. Replacing or erasing your data does not end that, and {names} may keep charging. <a className="link" href={href('settings', ['integrations'])}>Disconnect first</a> if you no longer want {live === 1 ? 'it' : 'them'}. {providers.length === 1 && providers[0].wording?.disconnect}</span></p>
}

export function DataSettings() {
  const counts = useLedger((s) => s.transactions.length)
  const backup = useBackupAge()
  const file = useRef<HTMLInputElement>(null)
  const [problem, setProblem] = useState<BackupProblem | null>(null)
  const backUp = () => void saveBackup().then(setProblem).catch(failed)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [erasing, setErasing] = useState(false)
  const [busy, setBusy] = useState(false)

  const read = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0]
    e.target.value = ''
    if (!chosen) return
    try { setRestore(await readBackup(chosen)) } catch (err) { failed(err) }
  }
  const exportCsv = async () => {
    const { transactionsToCsv } = await import('@/data/export')
    download(`ledgerly-transactions-${todayISO()}.csv`, transactionsToCsv(snapshot()), 'text/csv')
    toast(`${counts.toLocaleString('en-US')} transactions exported`)
  }
  const loadSample = async () => {
    const s = useLedger.getState()
    const has = TABLES.some((t) => t !== 'categories' && s[t].length > 0)
    if (has && !(await confirm({
      title: 'Replace everything with sample data?', tone: 'danger', confirmLabel: 'Replace my data',
      message: 'Your current accounts, transactions and plans will be removed from this device. This cannot be undone, so download a backup first if you want to keep them.',
    }))) return
    setBusy(true)
    try {
      const { createSampleData } = await import('@/data/sample')
      const data = createSampleData(todayISO())
      const { theme, accent, density, sidebarCollapsed, menus } = useLedger.getState().settings
      await useLedger.getState().replaceAll({ ...data, settings: { ...data.settings, theme, accent, density, sidebarCollapsed, ...(menus ? { menus } : {}), onboarded: true } })
      toast('Sample data loaded')
    } catch (e) { failed(e) }
    setBusy(false)
  }
  return (
    <>
      <Card title="Backup and restore">
        <div className={`st-status ${backup.days === null || backup.days >= 30 ? 'is-warning' : ''}`}>
          {backup.days === null || backup.days >= 30 ? <TriangleAlert size={18} aria-hidden /> : <CircleCheck size={18} aria-hidden />}
          <span><b>Last backup:</b> {backup.text}</span>
        </div>
        <Action icon={<DatabaseBackup size={17} />} title="Download a backup" action={<Button variant="primary" onClick={backUp}>Download backup</Button>}>
          One JSON file with everything in Ledgerly. Your data is checked first, so you know the file can be restored. The file is not encrypted, so store it carefully.
        </Action>
        <Action icon={<FileUp size={17} />} title="Restore a backup" action={<Button onClick={() => file.current?.click()}>Choose file</Button>}>
          The file is checked first, and you see what is in it before anything changes.
        </Action>
        <input ref={file} type="file" accept=".json,application/json" hidden data-testid="restore-file" onChange={(e) => void read(e)} />
        <Action icon={<FileSpreadsheet size={17} />} title="Export transactions" action={<Button disabled={!counts} onClick={() => void exportCsv().catch(failed)}>Export CSV</Button>}>
          A spreadsheet of all transactions, with one line per split. It is not a full backup.
        </Action>
      </Card>
      <Storage />
      <Card title="Start over">
        <ConnectedNote />
        <Action icon={<Sparkles size={17} />} title="Load sample data" action={<Button disabled={busy} onClick={() => void loadSample()}>{busy ? 'Loading…' : 'Load sample data'}</Button>}>
          Replaces your data with a made-up household and two years of history.
        </Action>
        <Action icon={<Trash2 size={17} />} title="Erase everything" action={<Button variant="danger-ghost" onClick={() => setErasing(true)}>Erase…</Button>}>
          Removes all data and settings from this browser.
        </Action>
      </Card>
      {restore && <RestoreDialog restore={restore} onBackUp={backUp} onClose={() => setRestore(null)} />}
      {erasing && <EraseDialog onBackUp={backUp} onClose={() => setErasing(false)} />}
      {problem && <BackupProblemDialog problem={problem} onClose={() => setProblem(null)} />}
    </>
  )
}

function Storage() {
  const [info, setInfo] = useState<{ usage?: number; quota?: number; persisted: boolean | null } | null>(null)
  const [refused, setRefused] = useState(false)
  // Reading again after each change keeps the figure current.
  const revision = useLedger((s) => s.transactions)
  const read = async () => {
    try {
      const estimate = await navigator.storage?.estimate?.()
      setInfo({ usage: estimate?.usage, quota: estimate?.quota, persisted: (await navigator.storage?.persisted?.()) ?? null })
    } catch { setInfo({ persisted: null }) }
  }
  useEffect(() => { void read() }, [revision])
  const protect = async () => {
    const ok = await navigator.storage.persist().catch(() => false)
    setRefused(!ok)
    if (ok) toast('Storage is protected')
    await read()
  }
  return (
    <Card title="Storage on this device">
      <dl className="st-facts">
        <div><dt>Used by Ledgerly</dt><dd>{info?.usage === undefined ? 'Not reported by this browser' : `${formatBytes(info.usage)}${info.quota ? ` of ${formatBytes(info.quota)} available` : ''}`}</dd></div>
        <div><dt>Automatic clean-up</dt><dd>{!info ? 'Checking' : info.persisted === null ? 'Unknown in this browser' : info.persisted ? 'Protected' : 'Not protected'}</dd></div>
      </dl>
      {info?.persisted === false && (
        <Action icon={<ShieldCheck size={17} />} title="Protect this storage" action={<Button onClick={() => void protect()}>Protect</Button>}>
          {refused ? 'The browser declined for now. Installing Ledgerly as an app or using it more often usually helps. Backups matter more until then.' : 'Without protection, the browser may remove data when the disk is nearly full.'}
        </Action>
      )}
      <p className="hint st-space">The figure includes the app itself, saved for offline use. Protection does not stop you from clearing browser data yourself.</p>
    </Card>
  )
}

function EraseDialog({ onBackUp, onClose }: { onBackUp: () => void; onClose: () => void }) {
  const [text, setText] = useState('')
  const [tried, setTried] = useState(false)
  const ok = text.trim().toUpperCase() === 'ERASE'
  const erase = async () => {
    setTried(true)
    if (!ok) return
    try {
      await useLedger.getState().replaceAll(emptyData())
      await forgetPairing()
      forgetPublished()
      navigate(href('dashboard'))
      toast('Everything was erased')
    } catch (e) { failed(e) }
  }
  return (
    <Dialog
      open onClose={onClose} size="sm" title="Erase everything?" onSubmit={() => void erase()}
      footer={<><Button variant="ghost" onClick={onBackUp}>Back up first</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger">Erase</Button></>}
    >
      <div className="stack-sm">
        <p className="text-2">All accounts, transactions, plans and settings are removed from this browser. This cannot be undone. Backup files you have saved are not affected.</p>
        <TextField label="Type ERASE to confirm" value={text} onChange={setText} error={tried && !ok ? 'Type the word ERASE.' : null} data-autofocus="" />
      </div>
    </Dialog>
  )
}
