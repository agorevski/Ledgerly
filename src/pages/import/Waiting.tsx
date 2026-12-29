import { ListChecks } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { fmtDate, fromDate } from '@/core/dates'
import { plural } from '@/core/text'
import { href, navigate, useLedgerData } from '@/app'
import { heldRows, type HeldRow } from '@/integrations/pipeline'
import { Button, Checkbox, EmptyState, toast } from '@/ui'
import { openHeld } from './flow'
import type { SourceRow } from './logic'
import { described, Line, Notice, WindowList } from './parts'
import { useTarget } from './Compare'

/** Rows that earlier imports and syncs set aside. They go through the same check as a new file. */
export function Waiting({ connection }: { connection?: string }) {
  const { importBatches, accounts, sourceAccounts, connections } = useLedgerData()
  const target = useTarget()
  const [all, setAll] = useState<HeldRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let gone = false
    heldRows().then((r) => { if (!gone) setAll(r) }, (e: Error) => { if (!gone) setError(e.message) })
    return () => { gone = true }
  }, [importBatches])
  const batches = useMemo(() => new Map(importBatches.map((b) => [b.id, b])), [importBatches])
  const rows = useMemo(() => (all ?? []).filter((r) => !connection || batches.get(r.batchId)?.connectionId === connection), [all, connection, batches])
  const picked = rows.filter((r) => !off.has(r.id))
  const start = async () => {
    setBusy(true)
    try {
      if (await openHeld(picked.map((r) => r.id))) navigate(href('import'))
      else toast({ message: 'These rows were already decided', tone: 'info' })
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  if (error) return <Notice tone="error"><p>{error}</p></Notice>
  if (!all) return <p className="text-2" role="status">Loading</p>
  if (!rows.length) return <section className="card"><EmptyState icon={<ListChecks size={22} />} title="Nothing is waiting">Rows that you decide about later, or that could not be read with certainty, are kept here.</EmptyState></section>
  const sources = new Map(sourceAccounts.map((s) => [s.id, s]))
  return (
    <section className="card im-card">
      <header className="im-head"><div className="grow"><h2 className="section-title">{plural(rows.length, 'row')} waiting for you</h2><p className="text-2">They are not part of your balances yet.{connection && ` From ${connections.find((c) => c.id === connection)?.name ?? 'one connection'} only.`}</p></div></header>
      <div className="im-body">
        <Checkbox checked={picked.length === rows.length} indeterminate={picked.length > 0} label="Select all" onChange={(v) => setOff(v ? new Set() : new Set(rows.map((r) => r.id)))} />
        <WindowList
          rows={rows} height={56} tall={62} label="Rows waiting for review" keyOf={(r) => r.id}
          render={(r) => {
            const s = sources.get(r.sourceAccountId ?? '')
            const b = batches.get(r.batchId)
            const d = r.kind === 'removal' ? (() => { const t = target({ table: 'transactions', id: r.targetId ?? '' }) ?? target({ table: 'activities', id: r.targetId ?? '' }); return { date: t?.date ?? fromDate(new Date(b?.createdAt ?? 0)), title: `Removed by the source: ${t?.title ?? 'an entry'}`, detail: [], amount: t?.amount } })() : described(r.kind, r.item as SourceRow)
            return <Line d={d} lead={<Checkbox hideLabel label={`Select ${d.title}, ${fmtDate(d.date)}`} checked={!off.has(r.id)} onChange={(v) => setOff((o) => { const n = new Set(o); if (v) n.delete(r.id); else n.add(r.id); return n })} />} sub={[r.message, accounts.find((a) => a.id === s?.accountId)?.name ?? s?.name, b?.fileName].filter(Boolean).join(' · ')} />
          }}
        />
      </div>
      <footer className="im-foot"><span className="grow" /><Button variant="primary" disabled={!picked.length || busy} onClick={() => void start()}>Review {plural(picked.length, 'row')}</Button></footer>
    </section>
  )
}
