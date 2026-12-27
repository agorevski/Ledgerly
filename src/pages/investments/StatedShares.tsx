import { useEffect, useState } from 'react'
import { fmtDate } from '@/core/dates'
import { coldTable, newId, put } from '@/core/store'
import type { Holding, LedgerData, SourceRecord } from '@/core/types'
import { Dec, dec, quantityChecks, type HoldingFact } from '@/engine'
import { Badge, Button, Card, toastUndo } from '@/ui'
import { save } from '../accounts/actions'
import { shareText } from './parts'

/** Reads the shares an import stated. Anything incomplete is left out rather than guessed. */
export const factOf = (r: Pick<SourceRecord, 'kind' | 'targetId' | 'applied'>): HoldingFact | null => {
  const a = r.applied as Partial<HoldingFact> | null | undefined
  if (r.kind !== 'holding' || !r.targetId || !a || typeof a.quantity !== 'string' || !dec(a.quantity) || typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) return null
  return { holdingId: r.targetId, date: a.date, quantity: a.quantity, ...(Number.isSafeInteger(a.costBasis) ? { costBasis: a.costBasis } : {}), ...(Number.isSafeInteger(a.value) ? { value: a.value } : {}) }
}

/** Shares stated by imported statements beside the shares worked out from activity. Hidden until there are any. */
export function StatedShares({ holding: h, data }: { holding: Holding; data: LedgerData }) {
  const [facts, setFacts] = useState<HoldingFact[]>([])
  useEffect(() => {
    let current = true
    coldTable('sourceRecords').where('targetId').equals(h.id).toArray()
      .then((rows) => { if (current) setFacts(rows.flatMap((r) => factOf(r) ?? [])) }, () => undefined)
    return () => { current = false }
  }, [h.id, data.importBatches])
  const checks = quantityChecks(data, facts).sort((a, b) => (a.fact.date < b.fact.date ? 1 : -1))
  if (!checks.length) return null
  const latest = checks[0]
  const addMissing = () => {
    save('Add missing shares', [put('activities', { id: newId(), accountId: h.accountId, holdingId: h.id, date: latest.fact.date, kind: 'transfer-in', quantity: latest.difference, fee: 0, cash: 0, description: 'Shares on the statement without a recorded purchase', createdAt: Date.now() })])
    toastUndo('Shares added with an unknown cost')
  }
  return (
    <Card padded={false} title="Shares on your statements" aside={new Dec(latest.difference).gt(0) && <Button size="sm" onClick={addMissing}>Add missing shares</Button>}>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Date</th><th className="t-right">Statement</th><th className="t-right">Ledgerly</th><th>Result</th></tr></thead>
          <tbody>
            {checks.slice(0, 12).map((c, i) => (
              <tr key={`${c.fact.date} ${i}`}>
                <td className="inv-nowrap num">{fmtDate(c.fact.date)}</td><td className="t-right">{shareText(c.fact.quantity)}</td><td className="t-right">{shareText(c.calculated)}</td>
                <td>{c.matches ? <Badge tone="positive">Matches</Badge> : <Badge tone="warning">{shareText(new Dec(c.difference).abs().toString())} {new Dec(c.difference).gt(0) ? 'missing here' : 'too many here'}</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
