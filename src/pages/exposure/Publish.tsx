import { Copy, ExternalLink, RefreshCw, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { put } from '@/core/store'
import type { ExposureProfile, Holding, ISODate, LedgerData } from '@/core/types'
import { findReference, referencesVersion, subscribeReferences } from '@/data/exposure'
import { getLauncher, launch, launchGroups, readCli, refreshReferences, rememberCli, type Answer, type CliId, type FileProblem, type Launched, type Launcher } from '@/data/exposure-live'
import { Badge, Button, Checkbox, Dialog, Select, toast, toastUndo } from '@/ui'
import { save } from '../accounts/actions'
import { plural } from '../accounts/shared'
import { isSimilar, nameOf } from './logic'
import { accept, andList, currentHoldings, isSuggested, launchList, OFFLINE, oldReport, partNames, refreshError, whatsNew, type Offer } from './published'

/** Renders again when published data changes. The version is for the dependencies of a memo that calls findReference. */
export const useReferences = () => useSyncExternalStore(subscribeReferences, referencesVersion)

export const useRefresh = (today: ISODate) => {
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    setBusy(true)
    try { return await refreshReferences(today) } finally { setBusy(false) }
  }, [today])
  return { busy, refresh }
}
export const RefreshButton = ({ busy, onClick }: { busy: boolean; onClick: () => void }) => (
  <Button size="sm" icon={<RefreshCw size={15} aria-hidden />} aria-disabled={busy} onClick={() => { if (!busy) onClick() }}>{busy ? 'Refreshing' : 'Refresh'}</Button>
)

/* Where figures come from */

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'source' } }
export function SourceText({ profile }: { profile: ExposureProfile }) {
  return (
    <>
      {profile.asOf ? `As of ${fmtDate(profile.asOf)}` : 'Date not known'}
      {profile.sourceUrl && <>, from <a className="link exp-url" href={profile.sourceUrl} target="_blank" rel="noreferrer">{host(profile.sourceUrl)}<ExternalLink size={12} aria-hidden /><span className="sr-only"> (opens the website)</span></a></>}
    </>
  )
}
/** Nothing for a fund’s own published figures. A similar fund is a warning, because its figures can be mistaken for the fund’s own. */
export function BasisNote({ profile }: { profile: Pick<ExposureProfile, 'source' | 'basis' | 'note'> }) {
  if (profile.basis === 'similar-fund') return (
    <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span><b>{profile.source === 'user' ? 'Includes figures' : 'Figures'} of a similar fund, not this one.</b> {profile.note}</span></p>
  )
  if (profile.basis === 'calculated') return <p className="hint"><b>Calculated from the funds inside it.</b> {profile.note}</p>
  return profile.note ? <p className="hint">{profile.note}</p> : null
}

/** Only for figures from an annual report that should have been replaced by a newer one. */
export function OldReportNote({ profile }: { profile: ExposureProfile }) {
  const old = oldReport(profile, useToday())
  return old && (
    <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span><b>From a {old.form} that is more than a year old.</b> It covers the period ending {fmtDate(old.period)}, so these figures may be out of date. A newer one is probably available.</span></p>
  )
}

export function FileProblems({ list }: { list: FileProblem[] }) {
  if (!list.length) return null
  return (
    <div className="wl-note tone-warning">
      <TriangleAlert size={17} aria-hidden />
      <div className="exp-problems">
        <b>{list.length === 1 ? 'One entry could not be used' : `${list.length} entries could not be used`}</b>
        <ul>{list.map((p) => <li key={p.file}><b>{p.file}</b> {andList(p.problems.slice(0, 4), 'could not be read')}{p.problems.length > 4 && `, with ${plural(p.problems.length - 4, 'more problem')}`}.</li>)}</ul>
        <span>Any earlier good version stays in use.</span>
      </div>
    </div>
  )
}

/* Asking an AI tool for new figures */

/** A reason from the server as a sentence of its own. */
const full = (reason?: string) => (reason ? ` ${reason.trim().replace(/[.\s]*$/, '')}.` : '')

export function PublishDialog({ holdings, onClose }: { holdings: Holding[]; onClose: () => void }) {
  const { symbols: all, skipped } = launchList(holdings)
  const groups = launchGroups(all)
  const [group, setGroup] = useState(0)
  const symbols = groups[group] ?? []
  const [launcher, setLauncher] = useState<Answer<Launcher> | null>(null)
  const [cli, setCli] = useState<CliId | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<Answer<Launched> | null>(null)
  const load = useCallback(async () => {
    setLauncher(null)
    const answer = await getLauncher()
    setLauncher(answer)
    if (!answer.ok) return
    const usable = answer.value.clis.filter((c) => c.installed)
    const last = readCli()
    setCli((usable.find((c) => c.id === last) ?? usable[0])?.id ?? null)
  }, [])
  useEffect(() => { void load() }, [load])

  const ready = launcher?.ok ? launcher.value : null
  const label = ready?.clis.find((c) => c.id === cli)?.label
  const done = sent?.ok ? sent.value : null
  const canSend = !!ready && !!cli && symbols.length > 0
  const submit = async () => {
    if (done) { onClose(); return }
    if (!canSend || busy) return
    setBusy(true)
    setSent(null)
    rememberCli(cli)
    setSent(await launch(cli, symbols))
    setBusy(false)
  }
  const failure = [launcher, sent].find((a) => a && !a.ok)
  return (
    <Dialog
      open onClose={onClose} onSubmit={() => void submit()} title="Get published data"
      description={symbols.length === 1 ? `For ${symbols[0].symbol}` : symbols.length ? `For ${symbols.length}${groups.length > 1 ? ` of ${all.length}` : ''} symbols` : undefined}
      footer={<>
        <span className="grow" />
        {done ? <Button type="submit" variant="primary">Done</Button> : <>
          <Button onClick={onClose}>Cancel</Button>
          {failure && !launcher?.ok ? <Button variant="primary" onClick={() => void load()}>Try again</Button>
            : symbols.length > 0 && <Button type="submit" variant="primary" disabled={!canSend || busy}>{ready && !ready.canOpen ? 'Show the command' : label ? `Open ${label}` : 'Open'}</Button>}
        </>}
      </>}
    >
      <div className="stack-sm">
        {!done && <>
          <p className="text-2">An AI tool on this computer looks up what {symbols.length === 1 ? 'this fund holds' : 'these funds hold'} in the issuer’s own documents, and saves the figures for Ledgerly.</p>
          {!launcher && <p className="hint" role="status">Checking which tools are installed</p>}
          {ready && (
            <fieldset className="acc-choice">
              <legend className="field-label">AI tool</legend>
              {ready.clis.map((c) => (
                <label key={c.id} className={c.installed ? '' : 'exp-off'}>
                  <input type="radio" name="cli" checked={cli === c.id} disabled={!c.installed} onChange={() => setCli(c.id)} />
                  <span><b>{c.label}</b>{!c.installed && <span className="hint">Not installed</span>}</span>
                </label>
              ))}
            </fieldset>
          )}
          {ready && !ready.clis.some((c) => c.installed) && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>None of these tools is installed. Install one and sign in to it, then open this again.</span></p>}
          {ready && !ready.canOpen && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>A terminal cannot be opened from here.{full(ready.reason)} You get a command to run yourself.</span></p>}
          {groups.length > 1 && (
            <Select
              label="Funds" value={String(group)} onChange={(v) => setGroup(Number(v))} hint="That is too many to look up at once. Do one group, then come back for the next."
              options={groups.map((g, i) => ({ value: String(i), label: `${g[0].symbol} to ${g.at(-1)!.symbol} (${g.length})` }))}
            />
          )}
          {symbols.length > 0 && <>
            <p className="text-2">The AI provider behind the tool sees the tickers and fund names below, but no balances, shares or accounts. The tool asks you before it acts.</p>
            <details className="exp-sent"><summary>What is sent</summary><ul>{symbols.map((s) => <li key={s.symbol}><b>{s.symbol}</b> {s.name !== s.symbol && s.name}</li>)}</ul></details>
          </>}
        </>}
        {!symbols.length && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>There is nothing to look up. Add a ticker or plan code to a holding first.</span></p>}
        {skipped.length > 0 && !done && <p className="hint">Skipped, because {skipped.length === 1 ? 'it has' : 'they have'} no usable symbol: {andList(skipped)}.</p>}
        <div role="status" className="stack-sm">
          {failure && !failure.ok && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>{failure.offline ? OFFLINE : failure.message}{failure === sent && !failure.offline && failure.timedOut && ' The terminal may still open, so check for it, and for a question from your computer, before you try again.'}</span></p>}
          {busy && <p className="hint">Opening a terminal. Your computer may ask you to allow it.</p>}
          {done?.opened && <p>{label ?? 'The tool'} is open in a terminal. Answer its questions there. When it has finished, come back and press <b>Refresh</b>.</p>}
          {done && group < groups.length - 1 && <p>After that, choose <b>Update all</b> again for the next group.</p>}
          {done && !done.opened && <>
            <p>The terminal could not be opened.{full(done.reason)}</p>
            <p>Run this command in a terminal yourself. When it has finished, come back and press <b>Refresh</b>.</p>
            <Command text={done.command} />
          </>}
        </div>
      </div>
    </Dialog>
  )
}

function Command({ text }: { text: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast('Copied')
    } catch { toast({ tone: 'error', message: 'The browser did not allow copying. Select the text instead.' }) }
  }
  return <div className="exp-command"><code>{text}</code><Button size="sm" icon={<Copy size={15} aria-hidden />} onClick={() => void copy()}>Copy</Button></div>
}

/* Accepting published figures */

/** Everything that can be filled in or updated from published data. Nothing changes until it is accepted. */
export function ReviewDialog({ data, today, only, outcome, onClose }: {
  data: LedgerData
  today: ISODate
  /** Limits the list to these holdings. */
  only?: string[]
  /** The refresh that led here. */
  outcome?: Answer<FileProblem[]>
  onClose: () => void
}) {
  useReferences()
  const holdings = only ? data.holdings.filter((h) => only.includes(h.id)) : currentHoldings(data, today)
  const { offers, own } = whatsNew(holdings, findReference)
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  const isOn = (o: Offer) => ticks[o.holding.id] ?? isSuggested(o)
  const chosen = offers.filter(isOn)
  const error = outcome && refreshError(outcome)
  const submit = () => {
    if (!offers.length) { onClose(); return }
    if (!chosen.length) return
    save('Use published data', accept(chosen).map((h) => put('holdings', h)))
    onClose()
    toastUndo(`Published data used for ${plural(chosen.length, 'holding')}`)
  }
  const groups = [
    { title: 'Not classified yet', list: offers.filter((o) => !o.stored) },
    { title: 'Different from what you have', list: offers.filter((o) => o.stored) },
  ].filter((g) => g.list.length)
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} size="lg" title={outcome ? 'Published data' : 'Use published data'}
      description={offers.length ? 'Choose where to use it. Nothing changes until you accept.' : undefined}
      footer={<>
        <span className="grow" />
        {offers.length > 0 ? <>
          <Button onClick={onClose}>{outcome ? 'Not now' : 'Cancel'}</Button>
          <Button type="submit" variant="primary" disabled={!chosen.length}>{chosen.length ? `Use for ${plural(chosen.length, 'holding')}` : 'Choose a holding'}</Button>
        </> : <Button type="submit" variant="primary">Close</Button>}
      </>}
    >
      <div className="stack-sm">
        {error && <p className="wl-note tone-warning"><TriangleAlert size={17} aria-hidden /><span>{error}</span></p>}
        {outcome?.ok && <FileProblems list={outcome.value} />}
        {!offers.length && !error && <p>{outcome ? 'Nothing new. Your holdings already use the latest published data there is for them.' : 'There is nothing left to fill in.'}</p>}
        {groups.map((g) => (
          <section key={g.title}>
            <h3 className="exp-offer-head">{g.title}</h3>
            <ul className="exp-offers list-lined">
              {g.list.map((o) => <OfferRow key={o.holding.id} offer={o} account={data.accounts.find((a) => a.id === o.holding.accountId)?.name} on={isOn(o)} onChange={(v) => setTicks((t) => ({ ...t, [o.holding.id]: v }))} />)}
            </ul>
          </section>
        ))}
        {own.length > 0 && <p className="hint">Published data is also available for {andList([...new Set(own.map((h) => `${nameOf(h)}${isSimilar(h) ? ' (partly figures of a similar fund)' : ''}`))])}, where you entered your own figures. They stay as they are. To compare them, choose Re-classify for the holding.</p>}
      </div>
    </Dialog>
  )
}

function OfferRow({ offer: { holding, reference, stored, lost, older }, account, on, onChange }: { offer: Offer; account?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <li>
      <Checkbox
        checked={on} onChange={onChange}
        label={<span className="exp-offer-name"><span className="strong">{nameOf(holding)}</span>{account && <span className="text-3">{account}</span>}{reference.basis === 'similar-fund' && <Badge tone="warning">Similar fund, not this one</Badge>}</span>}
      />
      <div className="exp-offer-text">
        {nameOf(holding) !== holding.name && <span className="hint">{holding.name}</span>}
        <span className="hint"><SourceText profile={reference} />.{stored && ` You have figures ${stored.basis === 'similar-fund' ? 'of a similar fund ' : ''}${stored.asOf ? `as of ${fmtDate(stored.asOf)}` : 'without a date'}.`}</span>
        <BasisNote profile={reference} />
        <OldReportNote profile={reference} />
        {older && <p className="hint text-warning">This version is older than yours.</p>}
        {lost.length > 0 && <p className="hint text-warning">It does not cover {andList(partNames(lost))}, so that becomes unknown.</p>}
      </div>
    </li>
  )
}
