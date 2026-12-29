import { useEffect, useState } from 'react'
import { fmtDate, fromDate, todayISO } from '@/core/dates'
import { COLD, coldTable, TABLES, useLedger } from '@/core/store'
import type { ColdTable } from '@/core/types'
import type { BackupContents, RepairStep } from '@/data/export'
import { Button, Dialog, toast } from '@/ui'
import { useLedgerData } from '@/app'
import { RepairSteps } from './Backup'
import { COLD_LABELS, TABLE_LABELS } from './logic'
import { failed } from '@/app/backup'

export interface Restore {
  name: string
  errors: string[]
  /** Missing when the file cannot be used. With errors, these are the contents after `steps`. */
  contents?: BackupContents
  steps?: RepairStep[]
}

/** Reads and checks a chosen file. Changes nothing. */
export const readBackup = async (file: File): Promise<Restore> => {
  const { parseBackup } = await import('@/data/export')
  const r = parseBackup(await file.text(), todayISO())
  if (r.ok) return { name: file.name, errors: [], contents: r }
  return { name: file.name, errors: r.errors, ...(r.repaired ? { contents: r.repaired, steps: r.repaired.steps } : {}) }
}

/** `onBackUp` is left out where there is nothing yet to back up. */
export function RestoreDialog({ restore, onBackUp, onClose }: { restore: Restore; onBackUp?: () => void; onClose: () => void }) {
  const current = useLedgerData()
  const [busy, setBusy] = useState(false)
  const [coldNow, setColdNow] = useState<Record<ColdTable, number> | null>(null)
  useEffect(() => {
    void Promise.all(COLD.map(async (t) => [t, await coldTable(t).count()])).then((rows) => setColdNow(Object.fromEntries(rows))).catch(() => undefined)
  }, [])
  const { name, errors, contents, steps } = restore
  if (!contents) {
    return (
      <Dialog open onClose={onClose} title="This backup cannot be restored" description={name} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
        <p className="text-2">Nothing was changed. These problems were found:</p>
        <ul className="st-problems" role="alert">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
      </Dialog>
    )
  }
  const { data, cold, createdAt, warnings } = contents
  const dates = data.transactions.map((t) => t.date).sort()
  const made = new Date(createdAt)
  const apply = async () => {
    setBusy(true)
    try {
      await useLedger.getState().replaceAll({ ...data, settings: { ...data.settings, onboarded: true } }, cold)
      onClose()
      toast(steps ? 'Backup repaired and restored' : 'Backup restored')
    } catch (e) {
      failed(e)
      setBusy(false)
    }
  }
  const rows = [
    ...(Object.keys(TABLE_LABELS) as (typeof TABLES)[number][]).map((t) => ({ label: TABLE_LABELS[t], now: current[t].length, then: data[t].length })),
    ...COLD.map((t) => ({ label: COLD_LABELS[t], now: coldNow?.[t] ?? 0, then: cold[t].length })),
  ].filter((r) => r.now || r.then)
  return (
    <Dialog
      open onClose={onClose} title={steps ? 'Repair and restore this backup?' : 'Restore this backup?'} closeOnBackdrop={false}
      description={`${name}${Number.isNaN(made.getTime()) ? '' : `, made ${fmtDate(fromDate(made))}`}`}
      footer={
        <>
          {onBackUp && <Button variant="ghost" onClick={onBackUp}>Back up current data</Button>}<span className="grow" /><Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void apply()}>{busy ? 'Restoring…' : steps ? 'Repair and restore' : 'Replace and restore'}</Button>
        </>
      }
    >
      {steps && (
        <>
          <p className="strong">This backup cannot be restored as it is</p>
          <ul className="st-problems" role="alert">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          <p className="strong st-space">What the repair would change</p>
          <RepairSteps steps={steps} />
          <p className="hint st-space">Your backup file is not altered. Everything not listed here is restored exactly as it was saved.</p>
        </>
      )}
      <p className={`text-2 ${steps ? 'st-space' : ''}`}>Everything now in Ledgerly, including settings, is replaced. This cannot be undone.</p>
      <table className="st-compare">
        <caption className="sr-only">What the backup contains</caption>
        <thead><tr><th scope="col">Contents</th><th scope="col">Now</th><th scope="col">{steps ? 'After repair' : 'In backup'}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.label}><th scope="row">{r.label}</th><td>{r.now.toLocaleString('en-US')}</td><td>{r.then.toLocaleString('en-US')}</td></tr>)}</tbody>
      </table>
      {dates.length > 0 && <p className="hint">Transactions from {fmtDate(dates[0])} to {fmtDate(dates[dates.length - 1])}, in {data.settings.currency}.</p>}
      {warnings.length > 0 && <><p className="st-space strong">Minor problems that do not prevent a restore</p><ul className="st-problems is-minor">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></>}
    </Dialog>
  )
}
