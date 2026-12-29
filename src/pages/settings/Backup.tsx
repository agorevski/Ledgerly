import { useState } from 'react'
import { todayISO } from '@/core/dates'
import { readCold, snapshot, useLedger } from '@/core/store'
import type { RepairStep } from '@/data/export'
import { Button, Dialog, toast } from '@/ui'
import { failed, saveBackup, type BackupProblem } from '@/app/backup'

/** Everything a repair would do. Nothing is left out, so that consent is informed. */
export function RepairSteps({ steps }: { steps: RepairStep[] }) {
  return (
    <ul className="st-repair">
      {steps.map((s, i) => (
        <li key={i}>
          <span>{s.text}.</span>
          <details open={s.items.length <= 5}>
            <summary>{s.items.length === 1 ? '1 record' : `${s.items.length.toLocaleString('en-US')} records`}</summary>
            <ul tabIndex={0} aria-label="Records">{s.items.map((item, j) => <li key={j}>{item}</li>)}</ul>
          </details>
        </li>
      ))}
    </ul>
  )
}

export function BackupProblemDialog({ problem, onClose }: { problem: BackupProblem; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const { errors, steps } = problem
  const anyway = async () => {
    setBusy(true)
    try { await saveBackup(true); onClose() } catch (e) { failed(e); setBusy(false) }
  }
  const repair = async () => {
    setBusy(true)
    try {
      const { checkBackup } = await import('@/data/export')
      // Planned again from the current data. If it no longer matches what was shown, show the new plan instead of applying it.
      const latest = checkBackup(snapshot(), await readCold(), todayISO())?.repair
      if (latest && JSON.stringify(latest.steps) !== JSON.stringify(steps)) throw new Error('Your data has changed since this check. Please download the backup again.')
      if (latest) await useLedger.getState().commit('Repair data', latest.changes)
      const again = await saveBackup()
      if (again) throw new Error(again.errors[0])
      onClose()
      toast('Data repaired and backup downloaded. You can undo the repair.')
    } catch (e) { failed(e); setBusy(false) }
  }
  return (
    <Dialog
      open onClose={onClose} title="Your data has a problem" closeOnBackdrop={false}
      description={steps ? 'A backup made now could only be restored after a repair.' : 'A backup made now could not be restored.'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button><span className="grow" />
          <Button disabled={busy} variant={steps ? 'secondary' : 'primary'} onClick={() => void anyway()}>Download anyway</Button>
          {steps && <Button variant="primary" disabled={busy} onClick={() => void repair()}>Repair and download</Button>}
        </>
      }
    >
      <p className="strong">What is wrong</p>
      <ul className="st-problems" role="alert">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
      {steps ? (
        <>
          <p className="strong st-space">What the repair would change in Ledgerly</p>
          <RepairSteps steps={steps} />
          <p className="hint st-space">Nothing changes unless you choose Repair and download. You can undo it afterwards.</p>
        </>
      ) : <p className="text-2 st-space">Ledgerly cannot repair this by itself. You can still download the file, to keep a copy of your data. If you can, correct or delete the records above first.</p>}
    </Dialog>
  )
}
