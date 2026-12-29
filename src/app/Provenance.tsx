import { useEffect, useMemo, useState } from 'react'
import { HIDDEN_AMOUNT } from '@/core/money'
import { fmtDate } from '@/core/dates'
import { coldTable, useLedger } from '@/core/store'
import type { SourceAccount, SourceRecord } from '@/core/types'
import { fmtStampDate } from '@/core/text'
import { recordsOf } from '@/integrations/pipeline'
import { Button, Dialog, Masked, usePrivacy } from '@/ui'
import { useLedgerData } from './hooks'
import './provenance.css'
import { MANUAL } from '@/app/sources'

const OUTCOME: Record<SourceRecord['outcome'], string> = {
  created: 'Added', updated: 'Changed an entry', matched: 'Confirmed an entry', duplicate: 'Already present', review: 'Waiting for review', rejected: 'Could not be used', removed: 'Taken out again',
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** The original as label and text pairs, one level of nesting written out. Everything is shown as text. */
export const flatten = (original: unknown): [string, string][] => {
  if (!isObject(original)) return Array.isArray(original) ? original.map((v, i) => [String(i + 1), textOf(v)]) : [['Value', textOf(original)]]
  return Object.entries(original).flatMap(([k, v]): [string, string][] => {
    if (v === null || v === undefined || v === '') return []
    return isObject(v) ? Object.entries(v).filter(([, x]) => x !== null && x !== '').map(([kk, x]) => [`${k}, ${kk}`, textOf(x)]) : [[k, textOf(v)]]
  })
}
const textOf = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? '').slice(0, 500)
/** In privacy mode anything that could be an amount is hidden, also inside longer text. Dates stay readable. */
const hideAmounts = (s: string) => (/^\d{4}-\d\d-\d\d/.test(s) ? s : /\d/.test(s) ? HIDDEN_AMOUNT : s)

function Original({ record }: { record: SourceRecord }) {
  const privacy = usePrivacy()
  const { location: at } = record
  const place = [at?.file, at?.page && `page ${at.page}`, at?.row && `row ${at.row}`].filter(Boolean).join(', ')
  return (
    <details className="ig-original">
      <summary>Original values</summary>
      {place && <p className="hint">{place}</p>}
      <dl>{flatten(record.original).map(([k, v], i) => <div key={i}><dt>{k}</dt><dd><Masked>{privacy ? hideAmounts(v) : v}</Masked></dd></div>)}</dl>
    </details>
  )
}

function useOrigins() {
  const { connections, importBatches, sourceAccounts } = useLedgerData()
  return useMemo(() => {
    const names = new Map(connections.map((c) => [c.id, c.name]))
    const batches = new Map(importBatches.map((b) => [b.id, b]))
    const accounts = new Map(sourceAccounts.map((s) => [s.id, s]))
    return (r: SourceRecord) => {
      const b = batches.get(r.batchId)
      const from = b?.fileName ?? (b && b.connectionId !== MANUAL ? names.get(b.connectionId) : undefined) ?? 'A file'
      return { from, account: r.sourceAccountId ? accounts.get(r.sourceAccountId)?.name : undefined, on: b ? fmtStampDate(b.createdAt) : undefined }
    }
  }, [connections, importBatches, sourceAccounts])
}

/** Every source that has this entry, with what each one originally said. Shows nothing for entries made by hand. */
export function Provenance({ targetId }: { targetId: string }) {
  const [records, setRecords] = useState<SourceRecord[]>([])
  const batches = useLedger((s) => s.importBatches)
  const describe = useOrigins()
  useEffect(() => {
    let current = true
    recordsOf(targetId).then((r) => { if (current) setRecords(r) }, () => undefined)
    return () => { current = false }
  }, [targetId, batches])
  if (!records.length) return null
  return (
    <section className="ig-provenance" aria-label="Where this came from">
      <h3 className="field-label">Where this came from</h3>
      <ul className="list-lined">
        {records.map((r) => {
          const o = describe(r)
          return <li key={r.id}><span className="strong">{o.from}</span><span className="hint">{[OUTCOME[r.outcome], o.on, o.account].filter(Boolean).join(' · ')}</span><Original record={r} /></li>
        })}
      </ul>
    </section>
  )
}

const PAGE = 50
const nameOf = (r: SourceRecord) => {
  const applied = r.applied as { row?: { payee?: string; description?: string } } | undefined
  const o = isObject(r.original) ? r.original : {}
  const text = applied?.row?.payee ?? applied?.row?.description ?? o.name ?? o.description ?? o.Description ?? o.payee
  return typeof text === 'string' && text ? text : { transaction: 'Transaction', activity: 'Investment activity', balance: 'Balance', holding: 'Holding', retirement: 'Retirement details' }[r.kind]
}
/** Fingerprints start with the source account and the date. */
const dateOf = (r: SourceRecord) => /\|(\d{4}-\d\d-\d\d)\|/.exec(r.fingerprint)?.[1]

/** Everything one source ever sent, newest first. */
export function SourceRowsDialog({ source, onClose }: { source: SourceAccount; onClose: () => void }) {
  const [rows, setRows] = useState<SourceRecord[] | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const describe = useOrigins()
  useEffect(() => {
    let current = true
    coldTable('sourceRecords').where('fingerprint').between(`${source.id}|`, `${source.id}|\uffff`).reverse().limit(limit + 1).toArray()
      .then((r) => { if (current) setRows(r) }, () => { if (current) setRows([]) })
    return () => { current = false }
  }, [source.id, limit])
  return (
    <Dialog open onClose={onClose} size="lg" title="What this source sent" description={source.name} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      {rows === null ? <p className="text-3" role="status">Loading…</p> : !rows.length ? <p className="text-2">Nothing yet.</p> : (
        <ul className="list-lined ig-rows">
          {rows.slice(0, limit).map((r) => {
            const o = describe(r)
            const day = dateOf(r)
            return (
              <li key={r.id}>
                <div className="between"><span className="strong truncate">{nameOf(r)}</span><span className="text-3 num">{day && fmtDate(day)}</span></div>
                <span className="hint">{OUTCOME[r.outcome]} · {o.from}{o.on && `, ${o.on}`}{r.message && ` · ${r.message}`}</span>
                <Original record={r} />
              </li>
            )
          })}
        </ul>
      )}
      {rows && rows.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + PAGE)}>Show more</Button>}
    </Dialog>
  )
}
