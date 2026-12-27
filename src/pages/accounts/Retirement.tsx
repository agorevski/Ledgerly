import { Pencil, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href, useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { pct } from '@/core/money'
import { del, newId, put } from '@/core/store'
import type { Account, BalanceSnapshot, Cents, ContributionSource, ISODate, LedgerData, RetirementDetail } from '@/core/types'
import {
  contributionYears, Dec, dec, employerStockId, isDebt, planFees, positions, unmarkedTransfers, vesting,
  type EmployerStock, type VestingFact,
} from '@/engine'
import { Badge, Button, Card, DatePicker, Dialog, EmptyState, IconButton, Money, MoneyInput, ProgressBar, Select, TextField, toastUndo } from '@/ui'
import { decimalText, toDecimal } from '../investments/activity'
import { ActivityDialog } from '../investments/ActivityDialog'
import '../investments/investments.css'
import { SOURCES } from '../investments/parts'
import { reconcileBalance } from '@/integrations/pipeline'
import { onlyAccount } from '@/integrations/pipeline/reconcile'
import { save } from './actions'
import { DifferenceDialog, SOURCE_LABEL, useEvidence } from './Causes'
import { parseNumber, signed } from './logic'
import { plural } from './shared'

type Open = 'vesting' | 'contribution' | { limit: number } | null
const ORDER = Object.keys(SOURCES) as (ContributionSource | 'unspecified')[]

export function RetirementSection({ account, data }: { account: Account; data: LedgerData }) {
  const today = useToday()
  const thisYear = Number(today.slice(0, 4))
  const [open, setOpen] = useState<Open>(null)
  const years = useMemo(() => {
    const list = contributionYears(data, account.id)
    return list.some((y) => y.year === thisYear) ? list : [{ year: thisYear, bySource: {}, total: 0, employer: 0, counted: 0 }, ...list]
  }, [data, account.id, thisYear])
  const fees = useMemo(() => planFees(data, account.id), [data, account.id])
  const unmarked = useMemo(() => unmarkedTransfers(data, account.id), [data, account.id])
  const now = years.find((y) => y.year === thisYear)!
  const sources = ORDER.filter((s) => years.some((y) => y.bySource[s]))
  const mark = () => {
    save('Mark contributions', unmarked.map((t) => put('transactions', { ...t, classification: 'contribution' })))
    toastUndo(`${plural(unmarked.length, 'transfer')} counted as contributions`)
  }
  return (
    <>
      <div className="grid grid-main">
        <div className="stack">
        <Card
          padded={false} title="Contributions"
          aside={<><Button size="sm" variant="ghost" onClick={() => setOpen({ limit: thisYear })}>{now.limit === undefined ? 'Set a limit' : 'Change limit'}</Button><Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen('contribution')}>Add</Button></>}
        >
          <div className="ret-limit">
            {now.limit !== undefined ? (
              <>
                <div className="between"><span><Money value={now.counted} /> of <Money value={now.limit} precision="whole" /> in {thisYear}</span><span className={now.counted > now.limit ? 'text-negative' : 'text-3'}><Money value={Math.abs(now.limit - now.counted)} /> {now.counted > now.limit ? 'over your limit' : 'left'}</span></div>
                <ProgressBar value={now.limit ? now.counted / now.limit : 1} label={`Contributions in ${thisYear}`} tone={now.counted > now.limit ? 'negative' : 'accent'} />
                <p className="hint">You entered this limit. Traditional, Roth and unspecified contributions count towards it. Employer money, after-tax money and rollovers do not.</p>
              </>
            ) : <p className="text-2"><Money value={now.total} className="strong" /> so far in {thisYear}. Set your limit for the year to see how much is left.</p>}
          </div>
          {unmarked.length > 0 && (
            <div className="ret-ask">
              <span className="grow">{plural(unmarked.length, 'transfer')} into this account, <Money value={unmarked.reduce((s, t) => s + t.amount, 0)} /> in total, {unmarked.length === 1 ? 'is' : 'are'} not marked as contributions.</span>
              <Button size="sm" onClick={mark}>Count {unmarked.length === 1 ? 'it' : 'them'}</Button>
            </div>
          )}
          {sources.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Year</th>{sources.map((s) => <th key={s} className="t-right">{SOURCES[s]}</th>)}<th className="t-right">Total</th><th className="t-right">Limit</th></tr></thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={y.year}>
                      <td className="num">{y.year}</td>{sources.map((s) => <td key={s} className="t-right">{y.bySource[s] ? <Money value={y.bySource[s]!} /> : <span className="text-3">None</span>}</td>)}
                      <td className="t-right strong"><Money value={y.total} /></td>
                      <td className="t-right"><button type="button" className="link" aria-label={`Limit for ${y.year}`} onClick={() => setOpen({ limit: y.year })}>{y.limit === undefined ? 'Set' : <Money value={y.limit} precision="whole" />}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState compact title="No contributions yet">Add what you and your employer put in, or import a statement.</EmptyState>}
        </Card>
        <StatedBalances account={account} data={data} />
        </div>
        <div className="stack">
          <VestingCard account={account} data={data} today={today} onEdit={() => setOpen('vesting')} />
          <EmployerStockCard account={account} data={data} today={today} />
          <Card title="Plan fees">
            {fees.length ? <dl className="wl-dl">{fees.slice(0, 5).map((f) => <div key={f.year}><dt>{f.year}</dt><dd><Money value={f.amount} /></dd></div>)}</dl> : <p className="text-3">None recorded. Fund costs inside the price are on the Exposure page.</p>}
          </Card>
        </div>
      </div>
      {open === 'vesting' && <VestingDialog account={account} data={data} onClose={() => setOpen(null)} />}
      {open === 'contribution' && <ActivityDialog kind="contribution" accountId={account.id} onClose={() => setOpen(null)} />}
      {open && typeof open === 'object' && <LimitDialog account={account} data={data} year={open.limit} onClose={() => setOpen(null)} />}
    </>
  )
}

const Fact = ({ fact }: { fact: VestingFact }) => (
  <>{fact.balance !== undefined && <Money value={fact.balance} className="strong" />}{fact.balance !== undefined && fact.ratio !== undefined && ', '}{fact.ratio !== undefined && <span className="strong">{pct(fact.ratio, 1)}</span>}</>
)
/** Facts from the plan and the user's own estimates are labelled and never mixed. */
function VestingCard({ account, data, today, onEdit }: { account: Account; data: LedgerData; today: ISODate; onEdit: () => void }) {
  const v = useMemo(() => vesting(data, account.id, today), [data, account.id, today])
  const formula = data.retirementDetails.find((r) => r.accountId === account.id && r.matchFormula)
  const any = v.imported || v.estimate || v.scheduled
  return (
    <Card title="Vesting" aside={<Button size="sm" variant="ghost" onClick={onEdit}>{v.estimate || v.scheduled || formula ? 'Edit estimate' : 'Add estimate'}</Button>}>
      {any || formula ? (
        <dl className="ret-facts">
          {v.imported && <div><dt><Badge tone="info">From your plan</Badge></dt><dd><Fact fact={v.imported} /> vested<span className="hint">Stated on {fmtDate(v.imported.asOf)}</span></dd></div>}
          {v.estimate && <div><dt><Badge tone="warning">Your estimate</Badge></dt><dd><Fact fact={v.estimate} /> vested<span className="hint">Entered for {fmtDate(v.estimate.asOf)}</span></dd></div>}
          {v.scheduled && <div><dt><Badge tone="warning">Estimate from the schedule</Badge></dt><dd><span className="strong">{pct(v.scheduled.ratio, 1)}</span> of employer money<span className="hint">After {plural(v.scheduled.years, 'full year')}{v.scheduled.next ? `. Rises to ${pct(v.scheduled.next.ratio, 1)} on ${fmtDate(v.scheduled.next.date)}` : ''}</span></dd></div>}
          {formula && <div><dt className="text-3">Employer match</dt><dd>{formula.matchFormula}<span className="hint">{formula.origin === 'imported' ? 'From your plan' : 'Entered by you'}</span></dd></div>}
        </dl>
      ) : <p className="text-3">Not known. Your plan statement says how much of the employer’s money is yours to keep.</p>}
    </Card>
  )
}

function EmployerStockCard({ account, data, today }: { account: Account; data: LedgerData; today: ISODate }) {
  const held = useMemo(() => positions(data, today, account.id), [data, today, account.id])
  const id = employerStockId(data, account.id)
  const p = held.find((x) => x.holding.id === id)
  const total = held.reduce((s, x) => s + x.value, 0)
  const choose = (holdingId: string) => {
    const existing = (data.retirementDetails as EmployerStock[]).filter((r) => r.accountId === account.id && r.employerStockId !== undefined)
    const row = existing[0] ?? { id: newId(), accountId: account.id, asOf: today, origin: 'user-estimate' as const }
    const { employerStockId: _, ...rest } = row as EmployerStock
    const bare = Object.keys(rest).every((k) => ['id', 'accountId', 'asOf', 'origin'].includes(k))
    save('Choose employer stock', [holdingId ? put('retirementDetails', { ...rest, employerStockId: holdingId } as EmployerStock) : bare ? del('retirementDetails', rest.id) : put('retirementDetails', rest)])
    toastUndo(holdingId ? 'Employer stock chosen' : 'Employer stock cleared')
  }
  if (!held.length) return null
  return (
    <Card title="Employer stock">
      <Select label="Holding" hideLabel value={id ?? ''} onChange={choose} options={[{ value: '', label: 'None' }, ...held.map((x) => ({ value: x.holding.id, label: x.holding.symbol || x.holding.name, description: x.holding.symbol ? x.holding.name : undefined }))]} />
      {p && (
        <dl className="wl-dl ret-gap">
          <div><dt>Value</dt><dd><a className="link" href={href('investments', p.holding.id)}><Money value={p.value} /></a></dd></div>
          <div><dt>Share of the holdings here</dt><dd>{total > 0 ? pct(p.value / total, 1) : 'None'}</dd></div>
          <div><dt>Cost</dt><dd>{p.basis === 'unknown' ? 'Not known' : <><Money value={p.costBasis} />{p.basis === 'partial' && ' where known'}</>}</dd></div>
        </dl>
      )}
    </Card>
  )
}

const estimateRow = (data: LedgerData, accountId: string) =>
  data.retirementDetails.find((r) => r.accountId === accountId && r.origin === 'user-estimate' && !r.contributionLimit && !(r as EmployerStock).employerStockId)

function VestingDialog({ account, data, onClose }: { account: Account; data: LedgerData; onClose: () => void }) {
  const today = useToday()
  const row = estimateRow(data, account.id)
  const [ratio, setRatio] = useState(row?.vestedRatio ? decimalText(new Dec(row.vestedRatio).times(100).toString()) : '')
  const [balance, setBalance] = useState<Cents | null>(row?.vestedBalance ?? null)
  const [start, setStart] = useState(row?.serviceStart ?? '')
  const [steps, setSteps] = useState(() => (row?.vestingSchedule ?? []).map((s) => ({ years: String(s.years), ratio: decimalText(new Dec(s.ratio).times(100).toString()) })))
  const [formula, setFormula] = useState(row?.matchFormula ?? '')
  const [tried, setTried] = useState(false)
  /** A typed percentage as a fraction, or null when it is not one. */
  const fraction = (s: string) => { const d = dec(toDecimal(s) ?? undefined); return d && d.gte(0) && d.lte(100) ? d.div(100).toString() : null }
  const filled = steps.filter((s) => s.years.trim() || s.ratio.trim())
  const bad = (s: { years: string; ratio: string }) => { const y = parseNumber(s.years); return y === null || y < 0 || y > 60 || fraction(s.ratio) === null }
  const errors = {
    ratio: ratio.trim() && fraction(ratio) === null ? 'Enter a percentage from 0 to 100.' : null,
    steps: filled.some(bad) ? 'Each line needs years and a percentage from 0 to 100.' : null,
    start: filled.length && !start ? 'Add when you started, to work out how far along you are.' : null,
  }
  const setStep = (i: number, patch: Partial<(typeof steps)[number]>) => setSteps((l) => l.map((s, k) => (k === i ? { ...s, ...patch } : s)))
  const submit = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    const next: RetirementDetail = {
      id: row?.id ?? newId(), accountId: account.id, asOf: today, origin: 'user-estimate', ...(ratio.trim() ? { vestedRatio: fraction(ratio)! } : {}), ...(balance !== null ? { vestedBalance: balance } : {}),
      ...(start ? { serviceStart: start } : {}), ...(filled.length ? { vestingSchedule: filled.map((s) => ({ years: parseNumber(s.years)!, ratio: fraction(s.ratio)! })) } : {}), ...(formula.trim() ? { matchFormula: formula.trim() } : {}),
    }
    const empty = !ratio.trim() && balance === null && !start && !filled.length && !formula.trim()
    if (!empty || row) save('Edit vesting estimate', [empty ? del('retirementDetails', row!.id) : put('retirementDetails', next)])
    onClose()
    toastUndo(empty ? 'Estimate removed' : 'Estimate saved')
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} title="Vesting estimate" description="Your own figures. Anything your plan states is kept and shown separately."
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></>}
    >
      <div className="form-grid">
        <TextField label="Vested share of employer money" value={ratio} onChange={setRatio} suffix="%" inputMode="decimal" placeholder="Optional" error={tried ? errors.ratio : null} data-autofocus />
        <MoneyInput label="Vested balance" value={balance} onChange={setBalance} placeholder="Optional" />
        <DatePicker className="span" label="Started working there" value={start} onChange={setStart} onClear={() => setStart('')} max={today} error={tried ? errors.start : null} />
        <div className="field span">
          <span className="field-label">Vesting schedule</span>
          {steps.map((s, i) => (
            <div key={i} className="inv-ratio">
              <span>After</span><TextField label={`Years, line ${i + 1}`} hideLabel value={s.years} onChange={(years) => setStep(i, { years })} inputMode="decimal" placeholder="1" />
              <span>years</span><TextField label={`Percent, line ${i + 1}`} hideLabel value={s.ratio} onChange={(r) => setStep(i, { ratio: r })} inputMode="decimal" placeholder="20" suffix="%" />
              <Button size="sm" variant="ghost" onClick={() => setSteps((l) => l.filter((_, k) => k !== i))}>Remove</Button>
            </div>
          ))}
          <div><Button size="sm" icon={<Plus size={16} />} onClick={() => setSteps((l) => [...l, { years: '', ratio: '' }])}>Add a line</Button></div>
          {tried && errors.steps && <span className="field-error" role="alert">{errors.steps}</span>}
        </div>
        <TextField className="span" label="Employer match" value={formula} onChange={setFormula} placeholder="50% of the first 6% of pay" maxLength={120} hint="For your reference. Nothing is worked out from it." />
      </div>
    </Dialog>
  )
}

function LimitDialog({ account, data, year, onClose }: { account: Account; data: LedgerData; year: number; onClose: () => void }) {
  const today = useToday()
  const rows = data.retirementDetails.filter((r) => r.accountId === account.id && r.contributionLimit?.year === year)
  const [amount, setAmount] = useState<Cents | null>(rows.at(-1)?.contributionLimit?.amount ?? null)
  const submit = () => {
    const mine = rows.find((r) => r.origin === 'user-estimate')
    if (amount !== null) save('Set contribution limit', [put('retirementDetails', { ...(mine ?? { id: newId(), accountId: account.id, origin: 'user-estimate' }), asOf: today, contributionLimit: { year, amount } })])
    else if (mine) save('Remove contribution limit', [del('retirementDetails', mine.id)])
    onClose()
    toastUndo(amount === null ? 'Limit removed' : `Limit for ${year} saved`)
  }
  return (
    <Dialog open onClose={onClose} onSubmit={submit} size="sm" title={`Contribution limit for ${year}`} footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></>}>
      <MoneyInput label="Your limit" value={amount} onChange={setAmount} placeholder="Leave empty for none" hint="Limits change every year and depend on your age and plan, so look yours up and enter it here." data-autofocus />
    </Dialog>
  )
}

/** Balances somebody stated, beside what the ledger works out for the same day. Nothing is adjusted. */
export function StatedBalances({ account, data }: { account: Account; data: LedgerData }) {
  const [open, setOpen] = useState<BalanceSnapshot | 'new' | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  const [limit, setLimit] = useState(8)
  // Rows named "opening-" remember a starting balance and are not statements.
  const all = useMemo(() => data.balanceSnapshots.filter((s) => s.accountId === account.id && !s.id.startsWith('opening-')).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)), [data.balanceSnapshots, account.id])
  const { held, facts } = useEvidence(account, data)
  const checks = useMemo(() => {
    const own = onlyAccount(data, account.id)
    return all.slice(0, limit).map((snapshot) => ({ snapshot, result: reconcileBalance(own, snapshot, held, facts) }))
  }, [data, account.id, all, limit, held, facts])
  const asked = checks.find((c) => c.snapshot.id === why)
  if (account.kind !== 'investment' && !all.length) return null
  const show = (v: Cents) => (isDebt(account.kind) ? -v || 0 : v)
  return (
    <Card padded={false} title="Balances to compare" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen('new')}>Add</Button>}>
      {checks.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Date</th><th>Source</th><th className="t-right">{isDebt(account.kind) ? 'Owed' : 'Stated'}</th><th className="t-right">Ledgerly</th><th className="t-right">Difference</th><th aria-label="Edit" /></tr></thead>
            <tbody>
              {checks.map(({ snapshot: s, result: { calculated, difference } }) => (
                <tr key={s.id}>
                  <td className="acc-nowrap num">{fmtDate(s.date)}</td><td className="text-2">{SOURCE_LABEL[s.source]}</td><td className="t-right strong"><Money value={show(s.balance)} /></td><td className="t-right"><Money value={show(calculated)} /></td>
                  <td className="t-right">{difference ? <button type="button" className="link acc-why" aria-label={`Why the balance on ${fmtDate(s.date)} differs`} onClick={() => setWhy(s.id)}><Money value={show(difference)} tone="warning" sign="always" /> Why?</button> : <Badge tone="positive">Matches</Badge>}</td>
                  <td className="t-right acc-cell-action">{!s.batchId && <IconButton size="sm" label={`Edit balance on ${fmtDate(s.date)}`} icon={<Pencil size={15} />} onClick={() => setOpen(s)} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {all.length > 8 && <div className="wl-more"><Button size="sm" variant="ghost" onClick={() => setLimit(limit >= all.length ? 8 : limit + 50)}>{limit >= all.length ? 'Show fewer' : 'Show more'}</Button></div>}
          <p className="inv-foot hint">{account.kind === 'investment' ? 'Ledgerly uses the prices saved for that day or before, so a small difference can come from an older price.' : 'Statements, balances the institution reported, and figures you entered. Pending entries are left out.'}</p>
        </div>
      ) : <EmptyState compact title="Nothing to compare yet">Enter the total value from a statement to check it against Ledgerly.</EmptyState>}
      {open && <BalanceDialog account={account} original={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
      {asked && <DifferenceDialog account={account} data={data} snapshot={asked.snapshot} result={asked.result} onClose={() => setWhy(null)} />}
    </Card>
  )
}

function BalanceDialog({ account, original, onClose }: { account: Account; original?: BalanceSnapshot; onClose: () => void }) {
  const today = useToday()
  const [date, setDate] = useState(original?.date ?? today)
  const [balance, setBalance] = useState<Cents | null>(original ? signed(account.kind, original.balance) : null)
  const [tried, setTried] = useState(false)
  const submit = () => {
    setTried(true)
    if (balance === null) return
    save('Save stated balance', [put('balanceSnapshots', { ...(original ?? { id: newId(), accountId: account.id, source: 'user' }), date, balance: signed(account.kind, balance) })])
    onClose()
    toastUndo('Balance saved')
  }
  const remove = () => {
    save('Delete stated balance', [del('balanceSnapshots', original!.id)])
    onClose()
    toastUndo('Balance deleted')
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} size="sm" title={original ? 'Edit stated balance' : 'Add stated balance'} description={account.name}
      footer={<>{original && <><Button variant="danger-ghost" onClick={remove}>Delete</Button><span className="grow" /></>}<Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></>}
    >
      <div className="stack-sm">
        <MoneyInput label={account.kind === 'investment' ? 'Total value, with holdings and cash' : isDebt(account.kind) ? 'You owe' : 'Balance'} value={balance} onChange={setBalance} allowNegative error={tried && balance === null ? 'Enter the balance.' : null} hint="Only used for comparing. It does not change your account." data-autofocus />
        <DatePicker label="On" value={date} onChange={setDate} max={today} />
      </div>
    </Dialog>
  )
}
