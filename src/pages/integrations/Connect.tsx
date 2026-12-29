import { ExternalLink, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { href, navigate, useLedgerData } from '@/app'
import { useLedger } from '@/core/store'
import type { AccountKind, Connection, Institution } from '@/core/types'
import { plural } from '@/core/text'
import { ProviderError, type ConnectAdvice, type IntegrationProvider, type SourceAccountInfo } from '@/integrations/core'
import { connectAccounts, linkSource, suggestAccounts, type AccountChoice } from '@/integrations/pipeline'
import { AccountIcon, Button, Checkbox, Dialog, Money, Select, toast } from '@/ui'
import { KIND_LABEL } from '../accounts/shared'
import { messageOf, releaseHeld, synchronise } from './actions'

const current = (id: string) => useLedger.getState().connections.find((c) => c.id === id)
type Bank = Pick<Institution, 'name' | 'kind'>

export interface Linking { connection: Connection; infos: SourceAccountInfo[]; institution?: Bank; /** Nothing has been fetched yet. */ first: boolean }

/** Saves what is known at once, so that a closed tab cannot lose a connection. It fetches nothing until its accounts are chosen. */
export const saveConnection = async (providerId: string, made: { id: string; name: string; accounts: SourceAccountInfo[]; institution?: Bank }): Promise<Linking> => {
  await useLedger.getState().load()
  const existing = current(made.id)
  if (existing && existing.providerId !== providerId) throw new Error('Another provider already uses this connection’s id, so it was not saved.')
  const { lastError: _, ...rest } = existing ?? { id: made.id, providerId, name: made.name, createdAt: Date.now(), schedule: 'manual' as const, status: 'connected' as const }
  const connection: Connection = { ...rest, status: 'connected' }
  const links = new Map(useLedger.getState().sourceAccounts.filter((s) => s.connectionId === made.id && s.accountId).map((s) => [s.externalId, s.accountId!]))
  const choices = Object.fromEntries(made.accounts.map((a): [string, AccountChoice] => [a.externalId, links.has(a.externalId) ? { use: links.get(a.externalId)! } : { ignore: true }]))
  await connectAccounts(connection, made.accounts, choices, existing ? undefined : made.institution)
  return { connection, infos: made.accounts.filter((a) => !links.has(a.externalId)), ...(made.institution ? { institution: made.institution } : {}), first: !existing || existing.lastSyncAt === undefined }
}

/** Connects, or signs in again to `reconnect`. Called straight from a click, so that the provider can open its window. */
export const connectWith = async (provider: IntegrationProvider, options: { signal?: AbortSignal; reconnect?: Connection }): Promise<Linking> => {
  if (!provider.connect) throw new ProviderError('unsupported', `${provider.name} cannot connect to institutions.`)
  const made = await provider.connect(options)
  const accounts = made.accounts.length ? made.accounts : await accountsAt(provider, made).catch(() => [])
  return saveConnection(provider.id, { ...made, accounts })
}
/** For a connection that the ledger may not hold yet. */
export const accountsAt = async (provider: IntegrationProvider, { id, name }: Pick<Connection, 'id' | 'name'>) =>
  (await provider.discoverAccounts?.({ connection: { id, name, providerId: provider.id, status: 'connected', createdAt: Date.now(), schedule: 'manual' } })) ?? []

export function ConnectDialog({ provider, advice, reconnect, onClose, onLinked }: {
  provider: IntegrationProvider
  advice?: ConnectAdvice
  reconnect?: Connection
  onClose: () => void
  onLinked: (linking: Linking) => void
}) {
  const [agreed, setAgreed] = useState(false)
  const [tried, setTried] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controller = useRef<AbortController>(null)
  useEffect(() => () => controller.current?.abort(), [])
  // Signing in again uses the connection that already exists, so it costs nothing extra.
  const { note, warning } = (!reconnect && advice) || {}

  const go = async () => {
    setTried(true)
    if (warning && !agreed) return
    setError(null)
    setWaiting(true)
    const abort = (controller.current = new AbortController())
    try {
      onLinked(await connectWith(provider, { signal: abort.signal, ...(reconnect ? { reconnect } : {}) }))
    } catch (e) {
      if (abort.signal.aborted) return
      setWaiting(false)
      setError(e instanceof ProviderError && e.code === 'cancelled' ? 'The window was closed before it finished. Nothing was connected.' : messageOf(e))
    }
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={waiting ? undefined : () => void go()} closeOnBackdrop={false} title={reconnect ? `Sign in again to ${reconnect.name}` : 'Connect an institution'}
      footer={<><Button onClick={onClose}>Cancel</Button>{!waiting && <Button type="submit" variant="primary" icon={<ExternalLink size={16} />}>{error ? 'Try again' : 'Continue'}</Button>}</>}
    >
      <div className="stack-sm">
        {waiting ? (
          <p className="ig-waiting" role="status"><span className="ig-spinner" aria-hidden />Finish in the window that opened. Ledgerly continues by itself when you are done.</p>
        ) : (
          <>
            <p className="text-2">{provider.wording?.signIn ?? `You sign in with ${provider.name}. Ledgerly never sees your bank password.`}</p>
            {note && <p className="wl-note tone-info">{note}</p>}
            {warning && (
              <div className="ig-warning">
                <p><TriangleAlert size={17} aria-hidden /><b>{warning.title}</b></p>
                <ul>{warning.points.map((p) => <li key={p}>{p}</li>)}</ul>
                <Checkbox checked={agreed} onChange={setAgreed} label={warning.agree} />
                {tried && !agreed && <p className="field-error" role="alert">Tick the box to continue.</p>}
              </div>
            )}
          </>
        )}
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}

const deposit = (k?: AccountKind) => k === 'checking' || k === 'savings' || k === 'cash'
const KINDS = (Object.keys(KIND_LABEL) as AccountKind[]).filter((k) => k !== 'asset')

/** Decides which account each source account feeds. Used for a new connection and for accounts left unlinked. */
export function LinkAccountsDialog({ connection, infos, institution, first, onClose }: Linking & { onClose: () => void }) {
  const accounts = useLedger((s) => s.accounts)
  const suggested = useMemo(() => {
    const data = useLedger.getState()
    const taken = new Set<string>()
    return new Map(infos.map((info) => {
      const list = suggestAccounts(info, { connectionId: connection.id, kind: 'sync', ...(institution ? { institution } : {}) }, data)
      const best = list.find((s) => s.score >= 0.5 && !taken.has(s.accountId))
      if (best) taken.add(best.accountId)
      return [info.externalId, { list, best }]
    }))
  }, [connection.id, infos, institution])
  const [choice, setChoice] = useState<Record<string, string>>(() => Object.fromEntries(infos.map((i) => [i.externalId, suggested.get(i.externalId)?.best?.accountId ?? 'new'])))
  const [kinds, setKinds] = useState<Record<string, AccountKind>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = (i: SourceAccountInfo) => {
    const c = choice[i.externalId]
    if (c === 'new' && !i.kind && !kinds[i.externalId]) return 'Choose what kind of account this is.'
    if (c !== 'new' && c !== 'ignore' && infos.some((o) => o !== i && choice[o.externalId] === c)) return 'Two accounts of one connection cannot feed the same account.'
    return null
  }
  const save = async () => {
    setTried(true)
    if (infos.some(problem)) return
    setBusy(true)
    setError(null)
    try {
      await useLedger.getState().load()
      const latest = current(connection.id)
      if (!latest) throw new Error('This connection was removed in the meantime.')
      const choices = Object.fromEntries(infos.map((i): [string, AccountChoice] => {
        const c = choice[i.externalId]
        return [i.externalId, c === 'ignore' ? { ignore: true } : c === 'new' ? { create: { kind: i.kind ?? kinds[i.externalId] } } : { use: c }]
      }))
      await connectAccounts(first ? { ...latest, schedule: 'daily' } : latest, infos, choices, institution)
      onClose()
      if (first) return void synchronise({ ...latest, schedule: 'daily' })
      const ids = useLedger.getState().sourceAccounts.filter((s) => s.connectionId === connection.id && s.accountId && infos.some((i) => i.externalId === s.externalId)).map((s) => s.id)
      const left = await releaseHeld(ids)
      toast(left
        ? { message: `Accounts linked. ${plural(left, 'entry', 'entries')} still ${left === 1 ? 'needs' : 'need'} your review.`, action: { label: 'Review', onClick: () => navigate(href('import', ['review'], { connection: connection.id })) } }
        : 'Accounts linked')
    } catch (e) {
      setBusy(false)
      setError(messageOf(e))
    }
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={() => void save()} closeOnBackdrop={false} size="lg" title={`Accounts at ${connection.name}`}
      description="Choose where each one goes. Link it to an account you already have to avoid a duplicate."
      footer={<><Button onClick={onClose}>{first ? 'Decide later' : 'Cancel'}</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : first ? 'Save and synchronise' : 'Save'}</Button></>}
    >
      <ul className="ig-link list-lined">
        {infos.map((i) => {
          const s = suggested.get(i.externalId)!
          const fits = accounts.filter((a) => a.kind !== 'asset' && (!i.kind || a.kind === i.kind || (deposit(i.kind) && deposit(a.kind))) && (!i.currency || !a.currency || a.currency === i.currency))
          const chosen = s.list.find((x) => x.accountId === choice[i.externalId])
          const reasons = (id: string) => s.list.find((x) => x.accountId === id)?.reasons.join('. ')
          return (
            <li key={i.externalId}>
              <div className="between">
                <span className="grow"><span className="strong">{i.name}{i.mask && ` ··${i.mask}`}</span><span className="hint">{[i.kind ? KIND_LABEL[i.kind] : 'Type not stated', i.owner].filter(Boolean).join(' · ')}</span></span>
                {i.balance !== undefined && <Money value={i.balance} />}
              </div>
              <Select
                label={`Where ${i.name} goes`} hideLabel value={choice[i.externalId]} onChange={(v) => setChoice({ ...choice, [i.externalId]: v })} error={tried ? problem(i) : null}
                hint={chosen ? `Suggested. ${chosen.reasons.join('. ')}.` : choice[i.externalId] === 'ignore' ? 'Its entries wait for review and are not in your totals.' : undefined}
                options={[
                  { value: 'new', label: 'Create a new account' }, { value: 'ignore', label: 'Do not use this account' },
                  ...fits.map((a) => ({ value: a.id, label: a.name, description: reasons(a.id) ?? [KIND_LABEL[a.kind], a.institution].filter(Boolean).join(' · '), icon: <AccountIcon account={a} size="sm" />, group: 'Link to' })),
                ]}
              />
              {choice[i.externalId] === 'new' && !i.kind && <Select label="Type of account" value={kinds[i.externalId]} onChange={(k) => setKinds({ ...kinds, [i.externalId]: k })} options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} />}
            </li>
          )
        })}
      </ul>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  )
}

/** Points one source at another account. */
export function MoveSourceDialog({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  const { sourceAccounts, accounts } = useLedgerData()
  const source = sourceAccounts.find((s) => s.id === sourceId)
  const [to, setTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!source) return null
  const options = accounts.filter((a) => a.kind !== 'asset' && a.id !== source.accountId && (!source.kind || a.kind === source.kind || (deposit(source.kind) && deposit(a.kind))))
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
