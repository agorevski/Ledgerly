import { Copy, Ellipsis, ExternalLink, FileUp, Link2, Plus, Plug, RefreshCw, TriangleAlert, Unplug } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { href, navigate, useLedgerData } from '@/app'
import { clearInterrupted, isActive, loadSync, patchConnection, useSyncProgress } from '@/app/sync'
import { useLedger } from '@/core/store'
import type { Connection, SyncRun } from '@/core/types'
import { fmtStamp, plural } from '@/core/text'
import { supports, type Capability, type ConnectAdvice, type IntegrationProvider, type ProviderSetup, type SetupAction, type SetupForm, type SetupView } from '@/integrations/core'
import { Badge, Button, Card, confirm, IconButton, Menu, MerchantAvatar, Select, TextField, toast } from '@/ui'
import { endAtProvider, synchronise, unlinked } from './actions'
import { MoveSourceDialog } from '@/app/MoveSourceDialog'
import { accountsAt, ConnectDialog, LinkAccountsDialog, saveConnection, type Linking } from './Connect'
import { DisconnectDialog } from './Disconnect'
import './integrations.css'
import { failed, messageOf } from '@/app/errors'
import { capabilityLabels, infoOf, plainError, runningElsewhere } from '@/app/sources'
import { isEnabled, type Source, useProviders } from '@/app/providers'

const importHref = (path: string[] = [], query = {}) => href('import', path, query)

type Open = { connect: IntegrationProvider; advice?: ConnectAdvice; reconnect?: Connection } | { linking: Linking } | { disconnect: Connection } | { move: string } | null

export default function Integrations() {
  const connections = useLedger((s) => s.connections)
  const batches = useLedger((s) => s.importBatches)
  const { sources, error, check } = useProviders()
  const sourceOf = (c: Connection) => sources?.find((s) => s.provider.id === c.providerId)
  const [open, setOpen] = useState<Open>(null)
  const close = () => { setOpen(null); void check() }
  const active = connections.filter(isActive)
  // A run shows whether a provider answers, so what is said about the provider follows it.
  const lastResult = active.map((c) => Math.max(c.lastSyncAt ?? 0, c.lastError?.at ?? 0)).join()
  useEffect(() => { void check() }, [check, lastResult])
  const ended = connections.filter((c) => !isActive(c) && (c.lastError || sourceOf(c)))
  const filled = new Set(batches.filter((b) => b.status === 'applied').map((b) => b.connectionId))
  const known = (id: string, providerId: string) => connections.some((c) => c.id === id && c.providerId === providerId && (isActive(c) || c.lastError?.code === 'still-connected'))

  return (
    <>
      <Card title="Files from your bank" aside={<Badge tone="positive">Always available</Badge>}>
        <div className="ig-status">
          <p className="text-2 grow">Import CSV, Excel, OFX, QFX, QIF, JSON and PDF files. They are read on this device and never uploaded.</p>
          <Button icon={<FileUp size={16} />} onClick={() => navigate(importHref())}>Import a file</Button>
        </div>
      </Card>
      {error && <Card title="Automatic updates"><p className="text-2" role="alert">{error}</p></Card>}
      {sources?.map((s) => <ProviderCard key={s.provider.id} source={s} check={check} onConnect={() => setOpen({ connect: s.provider, advice: s.view?.advice })} />)}
      {active.map((c) => (
        <ConnectionCard
          key={c.id} connection={c} source={sourceOf(c)}
          onReconnect={(provider) => setOpen({ connect: provider, reconnect: c })} onDisconnect={() => setOpen({ disconnect: c })} onMove={(id) => setOpen({ move: id })} onLink={(linking) => setOpen({ linking })}
        />
      ))}
      {sources?.map(({ provider, view }) => {
        const orphans = view?.connections?.filter((c) => !known(c.id, provider.id)) ?? []
        return orphans.length > 0 && <Orphans key={provider.id} provider={provider} list={orphans} onLink={(linking) => setOpen({ linking })} onDone={check} />
      })}
      {ended.length > 0 && (
        <Card title="Disconnected">
          <ul className="list-lined">
            {ended.map((c) => (
              <li key={c.id} className="ig-line">
                <span className="grow"><span className="strong">{c.name}</span><span className="hint">{c.lastError?.message ?? (c.lastSyncAt ? `Last updated ${fmtStamp(c.lastSyncAt)}` : 'Never updated')}</span></span>
                {(c.lastError || filled.has(c.id)) && <Button size="sm" onClick={() => setOpen({ disconnect: c })}>{c.lastError ? 'Finish disconnecting' : 'Remove its entries…'}</Button>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {open && 'connect' in open && <ConnectDialog provider={open.connect} advice={open.advice} reconnect={open.reconnect} onClose={close} onLinked={(linking) => { void check(); if (linking.infos.length) setOpen({ linking }); else { setOpen(null); void afterLinking(linking) } }} />}
      {open && 'linking' in open && <LinkAccountsDialog {...open.linking} onClose={close} />}
      {open && 'disconnect' in open && <DisconnectDialog connection={open.disconnect} provider={sourceOf(open.disconnect)?.provider} onClose={close} />}
      {open && 'move' in open && <MoveSourceDialog sourceId={open.move} onClose={close} />}
    </>
  )
}

/** Every account is linked already, or the institution has not listed any yet. */
const afterLinking = async ({ connection, first }: Linking) => {
  if (first) await patchConnection(connection.id, { schedule: 'daily' })
  await synchronise(connection)
}

function Code({ children }: { children: string }) {
  const copy = () => void navigator.clipboard.writeText(children).then(() => toast('Copied'), () => toast({ tone: 'error', message: 'The browser did not allow copying. Select the text instead.' }))
  return <div className="ig-code"><code>{children}</code><IconButton size="sm" label="Copy" icon={<Copy size={15} />} onClick={copy} /></div>
}

function Details({ list }: { list: ProviderSetup['details'] }) {
  return <div className="ig-share">{list.map((d) => <Fragment key={d.title}><h3>{d.title}</h3><ul>{d.points.map((p) => <li key={p}>{p}</li>)}</ul></Fragment>)}</div>
}

function ProviderCard({ source: { provider, view }, check, onConnect }: { source: Source; check: () => Promise<void>; onConnect: () => void }) {
  const [busy, setBusy] = useState(false)
  const setup = provider.setup
  const enabled = isEnabled(provider)
  const act = async (a: SetupAction) => {
    if (a.confirm && !(await confirm(a.confirm))) return
    try {
      const done = await a.run()
      if (done) toast(done)
    } catch (e) { failed(e) }
    await check()
  }
  const again = async () => { setBusy(true); await check(); setBusy(false) }
  const onDone = async () => { if (isEnabled(provider)) await clearInterrupted(provider.id); await check() }
  return (
    <Card className="ig-service" title={`Automatic updates through ${provider.name}`} aside={<Badge tone={view?.badge.tone ?? 'neutral'}>{view?.badge.label ?? 'Checking'}</Badge>}>
      <div className="stack-sm">
        {!enabled && setup && <p className="text-2">{setup.summary}</p>}
        {view?.message && <p className="text-2" role="status">{view.message}</p>}
        {view?.code && <Code>{view.code}</Code>}
        {view && (view.ready || enabled || !!view.actions?.length) && (
          <div className="row-wrap">
            {view.ready && <Button variant="primary" icon={<Plus size={16} />} onClick={onConnect}>Connect an institution</Button>}
            {view.actions?.map((a) => <Button key={a.label} variant={a.primary ? 'primary' : a.confirm ? 'ghost' : 'secondary'} onClick={() => void act(a)}>{a.label}</Button>)}
            {!view.ready && enabled && <Button icon={<RefreshCw size={16} />} disabled={busy} onClick={() => void again()}>Check again</Button>}
          </div>
        )}
        {view?.hint && <p className="hint">{view.hint}</p>}
        {view?.steps && <>
          {setup && <Details list={setup.details} />}
          <details className="ig-more">
            <summary>Set it up</summary>
            <ol className="ig-steps st-space">
              {view.steps.map((s) => <li key={s.title}><div><span className="strong">{s.title}</span>{s.text && <span className="hint">{s.text}</span>}{s.code && <Code>{s.code}</Code>}{s.form && <Form form={s.form} onDone={onDone} />}</div></li>)}
            </ol>
          </details>
        </>}
        {view?.form && <Form form={view.form} onDone={onDone} />}
        {enabled && setup && <details className="ig-more"><summary>What is shared, and what it can cost</summary><div className="st-space"><Details list={setup.details} /></div></details>}
      </div>
    </Card>
  )
}

function Form({ form, onDone }: { form: SetupForm; onDone: () => Promise<void> }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const done = await form.run(values)
      if (done) toast(done)
      await onDone()
    } catch (e) { setError(messageOf(e)) }
    setBusy(false)
  }
  const visible = form.fields.filter((f) => !f.reveal || shown.includes(f.id))
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="stack-sm">
      <div className="ig-pair">
        {visible.map((f, i) => (
          <TextField
            key={f.id} label={f.label} value={values[f.id] ?? ''} onChange={(v) => setValues((now) => ({ ...now, [f.id]: v }))} spellCheck={false} error={i ? null : error}
            placeholder={f.placeholder} hint={f.hint} maxLength={f.maxLength}
          />
        ))}
        <Button type="submit" variant="primary" icon={<Link2 size={16} />} disabled={busy}>{busy ? 'Working…' : form.submit}</Button>
      </div>
      {form.fields.filter((f) => !visible.includes(f)).map((f) => <div key={f.id}><button type="button" className="link text-sm" onClick={() => setShown([...shown, f.id])}>{f.reveal}</button></div>)}
    </form>
  )
}

const SCHEDULES = [{ value: 'daily', label: 'Once a day' }, { value: 'twice-daily', label: 'Twice a day' }, { value: 'manual', label: 'Only when I ask' }] as const
const TRIGGER: Record<SyncRun['trigger'], string> = { initial: 'First update', manual: 'Started by you', scheduled: 'Scheduled' }

function ConnectionCard({ connection: c, source, onReconnect, onDisconnect, onMove, onLink }: {
  connection: Connection; source?: Source; onReconnect: (provider: IntegrationProvider) => void; onDisconnect: () => void; onMove: (sourceId: string) => void; onLink: (linking: Linking) => void
}) {
  const { sourceAccounts, accounts, syncRuns, importBatches, institutions } = useLedgerData()
  const progress = useSyncProgress((s) => s[c.id])
  const provider = source?.provider
  const name = provider?.name ?? c.providerId
  const [detail, setDetail] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), progress ? 1000 : 15_000); return () => clearInterval(t) }, [progress])
  const mine = useMemo(() => sourceAccounts.filter((s) => s.connectionId === c.id), [sourceAccounts, c.id])
  const runs = useMemo(() => syncRuns.filter((r) => r.connectionId === c.id).sort((a, b) => b.startedAt - a.startedAt), [syncRuns, c.id])
  const waiting = useMemo(() => importBatches.filter((b) => b.connectionId === c.id && b.status !== 'rolled-back').some((b) => b.counts.review > 0), [importBatches, c.id])
  const open = unlinked(mine, c.id)
  const elsewhere = !progress && runningElsewhere(runs, c.id, now)
  const bank = institutions.find((i) => i.id === c.institutionId)
  const undecided = mine.length > 0 && open.length === mine.length
  const link = () => onLink({ connection: c, infos: open.map(infoOf), first: c.lastSyncAt === undefined, ...(bank ? { institution: { name: bank.name, kind: bank.kind } } : {}) })
  const [tone, label] = c.status === 'needs-login' ? ['warning', 'Sign in again'] as const : undecided && !c.lastSyncAt ? ['warning', 'Choose accounts'] as const : c.status === 'error' ? ['warning', 'Last update failed'] as const : ['positive', 'Connected'] as const
  const seconds = progress?.retryAt ? Math.max(0, Math.round((progress.retryAt - now) / 1000)) : 0
  const activity = progress
    ? progress.phase === 'waiting' ? `Attempt ${progress.attempt} did not work. Trying again in ${seconds < 90 ? plural(seconds, 'second') : plural(Math.round(seconds / 60), 'minute')}.` : progress.phase === 'saving' ? 'Saving the new data.' : 'Fetching new data.'
    : elsewhere ? 'Being updated in another tab.' : null
  const refresh = async () => {
    if (await confirm({ title: `Ask ${c.name} for newer data?`, confirmLabel: 'Ask now', message: provider?.wording?.refresh ?? `This asks ${name} to check now, which it may charge for.` })) void synchronise(c, true)
  }
  return (
    <Card>
      <div className="ig-head">
        <MerchantAvatar name={c.name} />
        <div className="grow"><h3 className="truncate">{c.name}</h3><span className="hint">Through {name}</span></div>
        <Badge tone={tone}>{label}</Badge>
        <Menu
          label={`Actions for ${c.name}`} trigger={<IconButton size="sm" label={`More for ${c.name}`} icon={<Ellipsis size={17} />} />}
          items={[
            ...(provider ? [{ label: 'Sign in again…', icon: <ExternalLink size={16} />, onSelect: () => onReconnect(provider) }] : []),
            ...(provider && supports(provider, 'refresh') ? [{ label: 'Ask the bank for newer data…', icon: <RefreshCw size={16} />, disabled: !!progress || undecided, onSelect: () => void refresh() }] : []),
            ...(provider ? ['separator' as const] : []), { label: 'Disconnect…', icon: <Unplug size={16} />, tone: 'danger', onSelect: onDisconnect },
          ]}
        />
      </div>
      {undecided && <div className="ig-error"><TriangleAlert size={17} aria-hidden /><span>{c.lastSyncAt ? 'None of its accounts is linked, so its entries wait for review.' : 'Nothing is fetched until you choose where its accounts go.'}</span><Button size="sm" onClick={link}>Choose accounts</Button></div>}
      {c.lastError && !progress && (
        <div className="ig-error" role="status">
          <TriangleAlert size={17} aria-hidden /><span>{plainError(c.lastError)}<span className="hint">{fmtStamp(c.lastError.at)}</span></span>
          {c.status === 'needs-login' && provider && <Button size="sm" variant="primary" onClick={() => onReconnect(provider)}>Sign in again</Button>}
        </div>
      )}
      <dl className="st-facts">
        <div><dt>Last successful update</dt><dd>{c.lastSyncAt ? fmtStamp(c.lastSyncAt) : 'Not yet'}</dd></div>
        <div><dt>Accounts</dt><dd>{mine.length ? `${mine.length - open.length} of ${mine.length} linked` : 'Not known yet'}</dd></div>
      </dl>
      {activity && <p className="ig-waiting st-space" role="status"><span className="ig-spinner" aria-hidden />{activity}</p>}
      <div className="ig-actions">
        {progress
          ? <Button onClick={() => void loadSync().then((s) => s.engine.cancel(c.id))}>Stop</Button>
          : <Button icon={<RefreshCw size={16} />} disabled={elsewhere || undecided} onClick={() => void synchronise(c)}>Synchronise now</Button>}
        <Select label="Update automatically" value={c.schedule} disabled={undecided} onChange={(schedule) => void patchConnection(c.id, { schedule }).catch(failed)} options={[...SCHEDULES]} />
        {waiting && <a className="link" href={importHref(['review'], { connection: c.id })}>Entries to review</a>}
      </div>
      <p className="hint st-space">Automatic updates run while Ledgerly is open and {name} can be reached.</p>
      <details className="ig-more" onToggle={(e) => setDetail(e.currentTarget.open)}>
        <summary>Accounts, data and history</summary>
        {detail && (
          <>
            <h4>Accounts</h4>
            {mine.length ? (
              <ul className="list-lined">
                {mine.map((s) => {
                  const a = accounts.find((x) => x.id === s.accountId)
                  return (
                    <li key={s.id} className="ig-line">
                      <span className="grow"><span className="strong">{s.name}{s.mask && ` ··${s.mask}`}</span><span className="hint">{a ? <>Feeds <a className="link" href={href('accounts', a.id)}>{a.name}</a></> : 'Not linked. Its entries wait for review.'}</span></span>
                      <Button size="sm" variant="ghost" onClick={() => (a ? onMove(s.id) : onLink({ connection: c, infos: [infoOf(s)], first: false, ...(bank ? { institution: { name: bank.name, kind: bank.kind } } : {}) }))}>{a ? 'Change' : 'Link'}</Button>
                    </li>
                  )
                })}
              </ul>
            ) : <p className="text-3">They are listed after the first update.</p>}
            <Capabilities connection={c} name={name} provider={source?.view?.ready ? provider : undefined} />
            <History runs={runs} />
          </>
        )}
      </details>
    </Card>
  )
}

function Capabilities({ connection, name, provider }: { connection: Connection; name: string; /** Only while it can be reached. */ provider?: IntegrationProvider }) {
  const [list, setList] = useState<ReadonlySet<Capability> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!provider) return
    let current = true
    Promise.resolve(provider.capabilitiesOf?.(connection) ?? provider.capabilities).then((l) => { if (current) { setList(l); setError(null) } }, (e: unknown) => { if (current) setError(messageOf(e)) })
    return () => { current = false }
  }, [provider, connection.id, connection.lastSyncAt])
  const labels = list && capabilityLabels(list)
  return (
    <>
      <h4>What it provides</h4>
      {labels?.length ? <div className="ig-chips">{labels.map((l) => <Badge key={l}>{l}</Badge>)}</div>
        : <p className="text-3">{!provider ? `Shown when ${name} can be reached.` : list ? `${name} does not know this connection.` : error ?? 'Checking…'}</p>}
    </>
  )
}

function History({ runs }: { runs: SyncRun[] }) {
  const batches = useLedger((s) => s.importBatches)
  const [all, setAll] = useState(false)
  return (
    <>
      <h4>Update history</h4>
      {runs.length ? (
        <ul className="list-lined">
          {runs.slice(0, all ? 200 : 5).map((r) => {
            const b = batches.find((x) => x.id === r.batchId)
            const parts = b ? ([[b.counts.created, 'new'], [b.counts.updated, 'changed'], [b.counts.removed, 'removed'], [b.counts.review, 'to review'], [b.counts.rejected, 'not usable']] as const).filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(', ') : ''
            return (
              <li key={r.id} className="ig-line">
                <span className="grow"><span>{fmtStamp(r.startedAt)}</span><span className="hint">{TRIGGER[r.trigger]}{r.attempts > 1 && `, ${r.attempts} attempts`}{b?.status === 'rolled-back' && ', undone'}</span></span>
                {r.status === 'failed' ? <span className="text-warning ig-reason">{r.error?.code === 'cancelled' ? 'Stopped' : r.error ? plainError(r.error) : 'Failed'}</span>
                  : r.status === 'running' ? <span className="text-3">Running</span>
                  : b ? <a className="link" href={importHref(['history', b.id])}>{parts || 'Details'}</a> : <span className="text-3">Nothing new</span>}
              </li>
            )
          })}
        </ul>
      ) : <p className="text-3">No updates yet.</p>}
      {runs.length > 5 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show more'}</Button>}
    </>
  )
}

/** Made while this tab was closed, or in another browser. Each one may count towards the trial or cost money, so it is never hidden. */
type Remote = NonNullable<SetupView['connections']>[number]
function Orphans({ provider, list, onLink, onDone }: { provider: IntegrationProvider; list: Remote[]; onLink: (linking: Linking) => void; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const run = async (work: () => Promise<void>) => { setBusy(true); try { await work() } catch (e) { failed(e) } setBusy(false) }
  const adopt = (r: Remote) => void run(async () => {
    const accounts = await accountsAt(provider, r)
    const kinds = new Set(accounts.map((a) => a.institution?.kind))
    onLink(await saveConnection(provider.id, { id: r.id, name: r.name, accounts, institution: { name: r.name, kind: (kinds.size === 1 && accounts[0].institution?.kind) || 'other' } }))
    await onDone()
  })
  const remove = (r: Remote) => void run(async () => {
    if (!(await confirm({ title: `Disconnect ${r.name} at ${provider.name}?`, tone: 'danger', confirmLabel: 'Disconnect', message: `${provider.wording?.disconnect ?? ''} It will stop working in every browser that uses it.`.trim() }))) return
    await endAtProvider({ id: r.id, name: r.name, providerId: provider.id, status: 'connected', createdAt: Date.now(), schedule: 'manual' })
    toast(`${r.name} is disconnected`)
    await onDone()
  })
  return (
    <Card title="Connections this browser does not use">
      <p className="text-2">{provider.name} has {list.length === 1 ? 'a connection' : 'connections'} that {list.length === 1 ? 'is' : 'are'} not in this ledger. Another browser may use {list.length === 1 ? 'it' : 'them'}, or connecting was interrupted.</p>
      <ul className="list-lined st-space">
        {list.map((r) => (
          <li key={r.id} className="ig-line">
            <span className="grow"><span className="strong">{r.name}</span>{r.note && <span className="hint">{r.note}</span>}</span>
            <Button size="sm" icon={<Plug size={15} />} disabled={busy} onClick={() => adopt(r)}>Use here</Button>
            <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => remove(r)}>Disconnect</Button>
          </li>
        ))}
      </ul>
    </Card>
  )
}
