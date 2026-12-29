import { useMemo, useState } from 'react'
import { loadSync } from '@/app/sync'
import type { Connection } from '@/core/types'
import { plural } from '@/core/text'
import type { IntegrationProvider } from '@/integrations/core'
import { Button, Dialog, toast } from '@/ui'
import { useLedgerData } from '@/app'
import { endAtProvider, endConnection, removeImported } from './actions'
import { failed, messageOf } from '@/app/errors'
import { plainError } from '@/app/sources'
import { saveBackup } from '@/app/backup'

/** Also finishes a disconnection that the provider does not know about yet, and later takes out the entries of an ended connection. */
export function DisconnectDialog({ connection: c, provider, onClose }: { connection: Connection; provider?: IntegrationProvider; onClose: () => void }) {
  const { importBatches, transactions, activities } = useLedgerData()
  const rows = useMemo(() => {
    const mine = new Set(importBatches.filter((b) => b.connectionId === c.id).map((b) => b.id))
    return [...transactions, ...activities].filter((t) => t.batchId && mine.has(t.batchId)).length
  }, [importBatches, transactions, activities, c.id])
  const ended = c.status === 'disconnected'
  const gone = ended && !c.lastError
  const [keep, setKeep] = useState(!gone)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const at = provider?.name ?? 'the service it was made with'

  const finish = async (atProvider: boolean) => {
    if (!ended || atProvider) await endConnection(c, atProvider ? undefined : { code: 'still-connected', message: `Ledgerly no longer uses this connection, but it still exists at ${at}.`, at: Date.now() })
    let text = gone ? `${c.name}:` : atProvider ? `${c.name} is disconnected.` : `Ledgerly no longer uses ${c.name}.`
    if (!keep) {
      const { removed, kept } = await removeImported(c.id, (i, n) => setBusy(`Removing entries, step ${i + 1} of ${n}`))
      text += ` ${plural(removed, 'record')} removed.${kept ? ` ${plural(kept, 'entry', 'entries')} you changed or that another source confirms ${kept === 1 ? 'was' : 'were'} kept.` : ''}`
    }
    toast({ message: text, duration: 12000 })
    onClose()
  }
  const run = async (work: () => Promise<void>) => {
    setError(null)
    try { await work() } catch (e) { setError(messageOf(e)) }
    setBusy(null)
  }
  const disconnect = () => void run(async () => {
    if (gone) return finish(true)
    setBusy(`Disconnecting at ${at}`)
    try { await endAtProvider(c) } catch (e) {
      throw new Error(`${plainError(e as { code: string; message: string })} Nothing was changed.`)
    }
    await finish(true)
  })
  const here = () => void run(async () => {
    setBusy('Disconnecting')
    ;(await loadSync()).engine.cancel(c.id)
    await finish(false)
  })
  return (
    <Dialog
      open onClose={busy ? () => undefined : onClose} onSubmit={disconnect} closeOnBackdrop={false} title={gone ? `Remove the entries from ${c.name}?` : `Disconnect ${c.name}?`}
      footer={<><Button variant="ghost" onClick={() => void saveBackup().then((p) => { if (p) toast({ tone: 'error', message: 'Your data has a problem. Make the backup under Data and backup, where it is explained.' }) }, failed)}>Back up first</Button><span className="grow" /><Button disabled={!!busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="danger" disabled={!!busy}>{busy ? 'Working…' : gone ? 'Remove entries' : 'Disconnect'}</Button></>}
    >
      <div className="stack-sm">
        {gone ? <p className="text-2">Everything it added is taken out. Entries you changed or reconciled, or that another source confirms, stay. Accounts are kept. This cannot be undone.</p> : <><p className="text-2">{provider?.wording?.disconnect ?? `The connection is ended at ${at}.`}</p>
        <fieldset className="acc-choice">
          <legend className="sr-only">What should happen to its entries?</legend>
          <label><input type="radio" name="keep" checked={keep} onChange={() => setKeep(true)} /><span><b>Keep everything it brought in</b><span className="hint">{plural(rows, 'entry', 'entries')} stay. You carry on by hand or with files.</span></span></label>
          <label><input type="radio" name="keep" checked={!keep} onChange={() => setKeep(false)} /><span><b>Take its entries out</b><span className="hint">Entries you changed or reconciled, or that another source confirms, stay. Accounts are kept. This cannot be undone.</span></span></label>
        </fieldset></>}
        {busy && <p className="hint" role="status">{busy}…</p>}
        {error && (
          <div className="ig-warning" role="alert">
            <p>{error}</p>
            {!ended && <><p className="hint">{provider?.wording?.leave ?? `Ledgerly can stop using this connection. It then still exists at ${at}, which may charge for it.`}</p>
              <Button size="sm" disabled={!!busy} onClick={here}>Stop using it here only</Button></>}
          </div>
        )}
      </div>
    </Dialog>
  )
}
