import { useEffect, useState } from 'react'
import { href, navigate, openTransaction } from '@/app'
import { HIDDEN_AMOUNT } from '@/core/money'
import { fmtDate } from '@/core/dates'
import type { Account, BalanceSnapshot, Cents, ISODate, LedgerData } from '@/core/types'
import { isDebt, type HoldingFact } from '@/engine'
import { heldRows, holdingFacts, type Reconciliation } from '@/integrations/pipeline'
import type { HeldAmount } from '@/integrations/pipeline/reconcile'
import { Button, Dialog, Masked, Money, usePrivacy } from '@/ui'

/** Rows waiting for review and stated share counts, which live on disk and can explain a difference. */
export function useEvidence(account: Account, data: LedgerData) {
  const [evidence, setEvidence] = useState<{ held: HeldAmount[]; facts: HoldingFact[] }>({ held: [], facts: [] })
  const { sourceAccounts, importBatches, holdings } = data
  useEffect(() => {
    let current = true
    const mine = new Set(sourceAccounts.filter((s) => s.accountId === account.id).map((s) => s.id))
    void Promise.all([heldRows(), account.kind === 'investment' ? holdingFacts(account.id) : []]).then(([rows, facts]) => {
      if (!current) return
      const held = rows.flatMap((r): HeldAmount[] => {
        const item = r.item as { date?: ISODate; amount?: Cents }
        return r.kind === 'transaction' && mine.has(r.sourceAccountId ?? '') && item.date && item.amount ? [{ accountId: account.id, date: item.date, amount: item.amount }] : []
      })
      setEvidence({ held, facts })
    }, () => undefined)
    return () => { current = false }
  }, [account.id, account.kind, sourceAccounts, importBatches, holdings])
  return evidence
}

/** Likely causes, most telling first, each with the way to look at it. */
export function Causes({ causes, data }: { causes: Reconciliation['causes']; data: LedgerData }) {
  const privacy = usePrivacy()
  // The sentences are made by the pipeline, which does not know about privacy mode.
  const shown = (text: string) => (privacy ? text.replace(/\p{Sc}?\s?\d[\d.,’'\u00a0\u202f]*[.,]\d\d(?!\d)(?:\s?\p{Sc})?/gu, ` ${HIDDEN_AMOUNT}`) : text)
  return (
    <ul className="acc-causes">
      {causes.map((c, i) => {
        const ids = 'transactionIds' in c ? c.transactionIds : 'transactionId' in c ? [c.transactionId] : []
        return (
          <li key={i}>
            <span><Masked>{shown(c.text)}</Masked></span>
            {ids.map((id) => data.transactions.find((t) => t.id === id)).map((t) => t && <button key={t.id} type="button" className="link" onClick={() => openTransaction({ id: t.id })}>{t.payee || 'Entry'}, {fmtDate(t.date)}</button>)}
            {c.kind === 'missing-row' && c.held > 0 && <a className="link" href={href('import', ['review'])}>Review them</a>}
            {c.kind === 'holdings' && <a className="link" href={href('investments')}>See holdings</a>}
          </li>
        )
      })}
    </ul>
  )
}

export const SOURCE_LABEL: Record<BalanceSnapshot['source'], string> = { statement: 'Statement', provider: 'Institution', user: 'Entered by you' }

/** Why a stated balance and the ledger differ, and the way into reconciling. */
export function DifferenceDialog({ account, data, snapshot, result, onClose }: { account: Account; data: LedgerData; snapshot: BalanceSnapshot; result: Reconciliation; onClose: () => void }) {
  const show = (v: Cents) => (isDebt(account.kind) ? -v || 0 : v)
  const invested = account.kind === 'investment'
  return (
    <Dialog
      open onClose={onClose} title="Why the balances differ" description={`${account.name}, ${fmtDate(snapshot.date)}`}
      footer={<><Button onClick={onClose}>Close</Button>{!invested && snapshot.date >= (account.reconciledThrough ?? account.openingDate) && <Button variant="primary" onClick={() => navigate(href('accounts', [account.id, 'reconcile'], { balance: snapshot.id }))}>Reconcile</Button>}</>}
    >
      <dl className="wl-dl">
        <div><dt>{SOURCE_LABEL[snapshot.source]}</dt><dd><Money value={show(result.stated)} /></dd></div>
        <div><dt>Ledgerly, without pending entries</dt><dd><Money value={show(result.calculated)} /></dd></div>
        <div><dt>Difference</dt><dd className="strong"><Money value={show(result.difference)} sign="always" /></dd></div>
      </dl>
      <p className="strong acc-lead-in">Likely causes</p>
      <Causes causes={result.causes} data={data} />
      <p className="hint acc-lead-in">These are hints. Nothing is corrected by itself.</p>
    </Dialog>
  )
}
