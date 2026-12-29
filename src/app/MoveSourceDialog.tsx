import { useState } from 'react'
import { plural } from '@/core/text'
import { isLiquid } from '@/engine'
import { linkSource, releaseHeld } from '@/integrations/pipeline'
import { AccountIcon, Button, Dialog, KIND_LABEL, Select, toast } from '@/ui'
import { messageOf } from './errors'
import { useLedgerData } from './hooks'

/** Points one source at another account. */
export function MoveSourceDialog({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  const { sourceAccounts, accounts } = useLedgerData()
  const source = sourceAccounts.find((s) => s.id === sourceId)
  const [to, setTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!source) return null
  const options = accounts.filter((a) => a.kind !== 'asset' && a.id !== source.accountId && (!source.kind || a.kind === source.kind || (isLiquid(source.kind) && isLiquid(a.kind))))
  const save = async () => {
    if (!to) return setError('Choose an account.')
    try {
      await linkSource(source.id, to)
      onClose()
      const left = await releaseHeld([source.id])
      toast(left ? `Linked. ${plural(left, 'entry', 'entries')} still ${left === 1 ? 'needs' : 'need'} your review.` : 'Linked. New entries go there from now on.')
    } catch (e) { setError(messageOf(e)) }
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={() => void save()} size="sm" title={source.accountId ? 'Send to another account' : 'Link to an account'} description={source.name}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Link</Button></>}
    >
      <div className="stack-sm">
        <Select label="Account" value={to} onChange={(v) => { setTo(v); setError(null) }} error={error} options={options.map((a) => ({ value: a.id, label: a.name, description: [KIND_LABEL[a.kind], a.institution].filter(Boolean).join(' · '), icon: <AccountIcon account={a} size="sm" /> }))} />
        {source.accountId && <p className="hint">Only new entries go there. To move the entries already imported as well, merge the two accounts instead.</p>}
      </div>
    </Dialog>
  )
}
