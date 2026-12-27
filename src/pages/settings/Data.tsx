import { CircleCheck, DatabaseBackup, FileSpreadsheet, FileUp, ShieldCheck, Sparkles, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { href, navigate, saveSettings, useToday } from '@/app'
import { diffDays, fmtDate, fromDate, todayISO } from '@/core/dates'
import { emptyData, snapshot, TABLES, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { Button, Card, confirm, Dialog, TextField, toast } from '@/ui'
import { download } from '../reports/parts'
import { formatBytes, TABLE_LABELS } from './logic'

const backUp = async () => {
  const { createBackup } = await import('@/data/export')
  const now = Date.now()
  const data = snapshot()
  download(`ledgerly-backup-${todayISO()}.json`, createBackup({ ...data, settings: { ...data.settings, lastBackupAt: now } }, now), 'application/json')
  saveSettings({ lastBackupAt: now })
  toast('Backup downloaded. Keep it somewhere safe.')
}
const failed = (e: unknown) => toast({ tone: 'error', message: `Nothing was changed. ${e instanceof Error ? e.message : String(e)}` })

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

type Restore = { name: string } & ({ errors: string[] } | { data: LedgerData; createdAt: string; warnings: string[] })

export function DataSettings() {
  const counts = useLedger((s) => s.transactions.length)
  const backup = useBackupAge()
  const file = useRef<HTMLInputElement>(null)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [erasing, setErasing] = useState(false)
  const [busy, setBusy] = useState(false)

  const read = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0]
    e.target.value = ''
    if (!chosen) return
    try {
      const { parseBackup } = await import('@/data/export')
      const r = parseBackup(await chosen.text())
      setRestore({ name: chosen.name, ...(r.ok ? { data: r.data, createdAt: r.createdAt, warnings: r.warnings } : { errors: r.errors }) })
    } catch (err) { failed(err) }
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
      const { theme, accent, density, sidebarCollapsed } = useLedger.getState().settings
      await useLedger.getState().replaceAll({ ...data, settings: { ...data.settings, theme, accent, density, sidebarCollapsed, onboarded: true } })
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
        <Action icon={<DatabaseBackup size={17} />} title="Download a backup" action={<Button variant="primary" onClick={() => void backUp().catch(failed)}>Download backup</Button>}>
          One JSON file with everything in Ledgerly. The file is not encrypted, so store it carefully.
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
        <Action icon={<Sparkles size={17} />} title="Load sample data" action={<Button disabled={busy} onClick={() => void loadSample()}>{busy ? 'Loading…' : 'Load sample data'}</Button>}>
          Replaces your data with a made-up household and two years of history.
        </Action>
        <Action icon={<Trash2 size={17} />} title="Erase everything" action={<Button variant="danger-ghost" onClick={() => setErasing(true)}>Erase…</Button>}>
          Removes all data and settings from this browser.
        </Action>
      </Card>
      {restore && <RestoreDialog restore={restore} onClose={() => setRestore(null)} />}
      {erasing && <EraseDialog onClose={() => setErasing(false)} />}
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

function RestoreDialog({ restore, onClose }: { restore: Restore; onClose: () => void }) {
  const current = useLedger()
  const [busy, setBusy] = useState(false)
  if ('errors' in restore) {
    return (
      <Dialog open onClose={onClose} title="This backup cannot be restored" description={restore.name} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
        <p className="text-2">Nothing was changed. These problems were found:</p>
        <ul className="st-problems" role="alert">{restore.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
      </Dialog>
    )
  }
  const { data, createdAt, warnings } = restore
  const dates = data.transactions.map((t) => t.date).sort()
  const made = new Date(createdAt)
  const apply = async () => {
    setBusy(true)
    try {
      await useLedger.getState().replaceAll({ ...data, settings: { ...data.settings, onboarded: true } })
      onClose()
      toast('Backup restored')
    } catch (e) {
      failed(e)
      setBusy(false)
    }
  }
  return (
    <Dialog
      open onClose={onClose} title="Restore this backup?" closeOnBackdrop={false}
      description={`${restore.name}${Number.isNaN(made.getTime()) ? '' : `, made ${fmtDate(fromDate(made))}`}`}
      footer={<><Button variant="ghost" onClick={() => void backUp().catch(failed)}>Back up current data</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button variant="danger" disabled={busy} onClick={() => void apply()}>{busy ? 'Restoring…' : 'Replace and restore'}</Button></>}
    >
      <p className="text-2">Everything now in Ledgerly, including settings, is replaced. This cannot be undone.</p>
      <table className="st-compare">
        <caption className="sr-only">What the backup contains</caption>
        <thead><tr><th scope="col">Contents</th><th scope="col">Now</th><th scope="col">In backup</th></tr></thead>
        <tbody>
          {(Object.keys(TABLE_LABELS) as (keyof typeof TABLE_LABELS)[]).filter((t) => data[t].length || current[t].length).map((t) => (
            <tr key={t}><th scope="row">{TABLE_LABELS[t]}</th><td>{current[t].length.toLocaleString('en-US')}</td><td>{data[t].length.toLocaleString('en-US')}</td></tr>
          ))}
        </tbody>
      </table>
      {dates.length > 0 && <p className="hint">Transactions from {fmtDate(dates[0])} to {fmtDate(dates[dates.length - 1])}, in {data.settings.currency}.</p>}
      {warnings.length > 0 && <><p className="st-space strong">Minor problems that do not prevent a restore</p><ul className="st-problems is-minor">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></>}
    </Dialog>
  )
}

function EraseDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('')
  const [tried, setTried] = useState(false)
  const ok = text.trim().toUpperCase() === 'ERASE'
  const erase = async () => {
    setTried(true)
    if (!ok) return
    try {
      await useLedger.getState().replaceAll(emptyData())
      navigate(href('dashboard'))
      toast('Everything was erased')
    } catch (e) { failed(e) }
  }
  return (
    <Dialog
      open onClose={onClose} size="sm" title="Erase everything?" onSubmit={() => void erase()}
      footer={<><Button variant="ghost" onClick={() => void backUp().catch(failed)}>Back up first</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="danger">Erase</Button></>}
    >
      <div className="stack-sm">
        <p className="text-2">All accounts, transactions, plans and settings are removed from this browser. This cannot be undone. Backup files you have saved are not affected.</p>
        <TextField label="Type ERASE to confirm" value={text} onChange={setText} error={tried && !ok ? 'Type the word ERASE.' : null} data-autofocus="" />
      </div>
    </Dialog>
  )
}
