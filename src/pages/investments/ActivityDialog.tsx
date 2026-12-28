import { useEffect, useMemo, useState } from 'react'
import { useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { currencySymbol } from '@/core/money'
import { coldTable, newId, put, snapshot, type Change } from '@/core/store'
import type { ActivityKind, Cents, ContributionSource, Holding, LedgerData, Trade } from '@/core/types'
import { bookRows, Dec, investmentBook, openLots, portfolio, type OpenLot } from '@/engine'
import { AccountIcon, Button, Checkbox, DatePicker, Dialog, Masked, MerchantAvatar, Money, MoneyInput, Segmented, Select, Switch, TextField, toastUndo, useMoneyText } from '@/ui'
import { openingChanges, planOpenings } from '@/data/opening'
import { statedCounts, withStatedShares, type StatedCount } from '@/integrations/pipeline/positions'
import '../transactions/transactions.css'
import { undecided, type OpeningChoices } from '../transactions/opening'
import { OpeningNote } from '../transactions/OpeningNote'
import { save } from '../accounts/actions'
import { inOrder, useData } from '../accounts/shared'
import {
  chosenShares, decimalText, disposalOf, emptyForm, formChanges, grossOf, moved, partnerOf, preview, pricedRows, removalChanges, shortage, staysTrade, toDecimal, toForm, uses, validate,
  type ActivityForm, type FormErrors, type Original,
} from './activity'
import { deleteEntry, nameOf, PrivateField, toPrice } from './dialogs'
import { quotePlan } from './logic'
import { KINDS, SOURCES, shareText, TERMS, usePriceText } from './parts'

const isTrade = (o: Original): o is Trade => 'shares' in o
const centsOf = (price: string) => new Dec(price).times(100).toNumber()

/** Adds or edits any investment activity. Older trades open here too. */
export function ActivityDialog({ original, kind = 'buy', accountId, holdingId, onClose }: {
  original?: Original; kind?: ActivityKind; accountId?: string; holdingId?: string; onClose: () => void
}) {
  const data = useData()
  const today = useToday()
  const text = useMoneyText()
  const priceText = usePriceText()
  const accounts = inOrder(data.accounts.filter((a) => a.kind === 'investment' && (!a.archived || a.id === (original && 'accountId' in original ? original.accountId : accountId))))
  const [form, setForm] = useState<ActivityForm>(() => (original ? toForm(data, original)
    : emptyForm(kind, data.holdings.find((h) => h.id === holdingId)?.accountId ?? accountId ?? (accounts.length === 1 ? accounts[0].id : ''), holdingId ?? '', today)))
  // Remembers which question was answered, because the question changes with the date and price.
  const [answer, setAnswer] = useState<{ to: string; yes: boolean } | null>(null)
  const [choices, setChoices] = useState<OpeningChoices>({})
  const [tried, setTried] = useState(false)
  const set = (patch: Partial<ActivityForm>) => setForm((f) => ({ ...f, ...patch }))
  const u = uses(form)
  const holding = data.holdings.find((h) => h.id === form.holdingId)
  const account = data.accounts.find((a) => a.id === form.accountId)
  const pickHolding = (id: string) => {
    const next = data.holdings.find((h) => h.id === id)
    set({ holdingId: id, picks: {}, ...(next ? { accountId: next.accountId } : {}), ...(next && next.accountId !== form.accountId ? { otherId: '' } : {}) })
  }
  const paired = !!original && !isTrade(original) && !!partnerOf(data, original)

  /** Counts from statements. Shares that only stand in for unrecorded activity give way to what is typed here. */
  const [stated, setStated] = useState<StatedCount[]>([])
  useEffect(() => {
    let current = true
    if (form.holdingId) coldTable('sourceRecords').where('targetId').equals(form.holdingId).toArray().then((r) => { if (current) setStated(statedCounts(r)) }, () => undefined)
    return () => { current = false }
  }, [form.holdingId, data.importBatches])
  const settle = (d: LedgerData, changes: Change[]) => withStatedShares(d, changes, stated.filter((f) => f.holdingId === form.holdingId), { createId: newId, now: Date.now() })

  const without = useMemo(() => (original ? preview(data, removalChanges(data, isTrade(original) ? { id: original.id, trade: original } : { id: original.id, activity: original })) : data), [data, original])
  const lots = useMemo(() => (u.lots && form.holdingId ? byActivity(openLots(without, form.holdingId, form.date)) : []), [u.lots, form.holdingId, form.date, without])
  const held = lots.reduce((s, l) => s.plus(l.quantity), new Dec(0))

  const problems = validate(form)
  const valid = !Object.values(problems).some(Boolean)
  const result = useMemo(() => {
    if (!valid) return null
    const typed = formChanges(data, form, original, Date.now())
    const changes = settle(data, typed)
    const after = preview(data, changes)
    const id = typed.at(-1)!.id
    return { after, id, openings: planOpenings(data, moved(data, changes), today), short: form.holdingId ? shortage(data, after, form.holdingId) : null, disposal: disposalOf(after, id) ?? disposalOf(after, typed.at(-2)?.id ?? ''), cash: portfolio(after, form.date, form.accountId).cash }
  }, [data, form, original, valid, today, stated])
  const openings = result?.openings ?? []
  const short = !result?.short ? undefined
    : result.short.id !== result.id ? `This leaves too few shares for the sale on ${fmtDate(result.short.date)}.`
    : result.short.held ? `You held ${shareText(result.short.held)} on ${fmtDate(form.date)}.` : `You held no shares on ${fmtDate(form.date)}.`
  const show: FormErrors = { ...(tried ? problems : {}), ...(short ? { shares: short } : {}) }

  const priced = holding && (form.kind === 'buy' || form.kind === 'sell' || form.kind === 'reinvest') && toDecimal(form.price) !== null && !problems.price ? { date: form.date, price: centsOf(toDecimal(form.price)!) } : null
  const before = original && (isTrade(original) ? { date: original.date, price: original.price } : original.price ? { date: original.date, price: centsOf(original.price) } : undefined)
  const plan = priced && holding ? quotePlan(holding, pricedRows(data, holding.id, original?.id), before, priced) : null
  const question = plan ? `${form.holdingId} ${plan.kind} ${form.date}` : ''
  const quote = !!plan && (answer?.to === question ? answer.yes : plan.suggested)
  const quoteLabel = !plan || !priced ? null : {
    none: null,
    add: 'Save this as the price for the date',
    update: `Correct the price saved from this entry to ${priceText(priced.price)}`,
    move: `Move the price saved from this entry on ${fmtDate(original?.date ?? form.date)} to ${fmtDate(form.date)}`,
    replace: `Replace the price already saved for ${fmtDate(form.date)}, ${priceText(plan.saved ?? 0)}, with ${priceText(priced.price)}`,
  }[plan.kind]

  const submit = () => {
    setTried(true)
    if (!valid || short || undecided(openings, choices)) return
    const latest = snapshot()
    const changes = settle(latest, formChanges(latest, form, original, Date.now()))
    const entries = moved(latest, changes)
    const next = plan && (quote ? plan.accept : plan.decline)
    save(original ? 'Edit activity' : `Add ${KINDS[form.kind].label.toLowerCase()}`, [...changes, ...openingChanges(latest, entries, planOpenings(latest, entries, today), choices), ...(next && next !== holding ? [put('holdings', next)] : [])])
    onClose()
    toastUndo(original ? 'Activity saved' : `${KINDS[form.kind].label} added`)
  }
  const remove = async () => {
    const entry = bookRows(investmentBook(data)).find((e) => e.id === original!.id)
    if (entry && await deleteEntry(entry)) onClose()
  }

  const gross = grossOf(form)
  const total = form.kind === 'buy' || form.kind === 'reinvest' ? gross + (form.fee ?? 0) : gross - (form.fee ?? 0)
  const kinds = Object.keys(KINDS) as ActivityKind[]
  const holdingOptions = (list: Holding[]) => [...list].sort((a, b) => nameOf(a).localeCompare(nameOf(b))).map((h) => ({
    value: h.id, label: nameOf(h), description: [h.symbol && h.name, data.accounts.find((a) => a.id === h.accountId)?.name].filter(Boolean).join(' · '), icon: <MerchantAvatar name={nameOf(h)} color={h.color} size="sm" />,
  }))
  const inAccount = data.holdings.filter((h) => h.accountId === form.accountId)
  const sharesLabel = u.pair ? 'Shares received' : 'Shares'
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} title={original ? 'Edit activity' : 'Add activity'}
      footer={<>
        {original && <><Button variant="danger-ghost" onClick={() => void remove()}>Delete</Button><span className="grow" /></>}
        <Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{original ? 'Save' : 'Add activity'}</Button>
      </>}
    >
      <div className="form-grid">
        <Select
          className="span" label="What happened" value={form.kind} disabled={paired} searchable={false} onChange={(k) => set({ kind: k, method: k === 'sell' && original && isTrade(original) ? 'average' : 'fifo', picks: {}, inShares: false })}
          options={kinds.map((k) => ({ value: k, label: KINDS[k].label, description: KINDS[k].description, group: KINDS[k].group }))}
        />
        {u.holding === 'required' ? (
          <Select className="span" label={u.pair ? 'Original holding' : 'Holding'} value={form.holdingId || null} onChange={pickHolding} error={show.holding} placeholder="Choose a holding" options={holdingOptions(data.holdings)} />
        ) : (
          <>
            <Select
              className={u.holding || u.choice ? '' : 'span'} label="Account" value={form.accountId || null} onChange={(id) => set({ accountId: id, holdingId: '' })} error={show.account} placeholder="Choose an account"
              options={accounts.map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" /> }))}
            />
            {u.holding && <Select label="Holding" value={form.holdingId} onChange={pickHolding} options={[{ value: '', label: 'Not linked to one' }, ...holdingOptions(inAccount)]} />}
          </>
        )}
        {u.choice && (
          <div className="field">
            <span className="field-label">What moved</span>
            <Segmented block label="What moved" value={form.inShares ? 'shares' : 'cash'} onChange={(v) => set({ inShares: v === 'shares' })} options={[{ value: 'cash', label: 'Cash' }, { value: 'shares', label: 'Shares' }]} />
          </div>
        )}
        {u.pair && (
          <Select
            className="span" label="Holding you received" value={form.otherId || null} onChange={(id) => set({ otherId: id })} error={show.other} placeholder="Choose a holding" options={holdingOptions(inAccount.filter((h) => h.id !== form.holdingId))}
            hint="Not in the list? Close this, add it as a holding without shares, and come back."
          />
        )}
        {u.shares && (
          <TextField
            label={sharesLabel} value={form.shares} onChange={(shares) => set({ shares })} error={show.shares} inputMode="decimal" placeholder="0" data-autofocus={form.holdingId ? '' : undefined}
            suffix={u.lots && held.gt(0) ? <button type="button" className="link text-sm" onClick={() => set({ shares: decimalText(held.toString()) })}>All</button> : undefined}
            hint={u.lots && holding ? `${shareText(held.toString())} held on this date` : undefined}
          />
        )}
        {u.price && <PrivateField label="Price per share" value={form.price} onChange={(price) => set({ price })} error={show.price} prefix={currencySymbol()} placeholder={u.priceRequired ? '0.00' : 'Optional'} />}
        {form.kind === 'split' && (
          <div className="field span">
            <span className="field-label">Ratio</span>
            <div className="inv-ratio">
              <TextField label="New shares" hideLabel value={form.ratioNew} onChange={(ratioNew) => set({ ratioNew })} inputMode="decimal" placeholder="2" data-autofocus />
              <span>new for every</span>
              <TextField label="Old shares" hideLabel value={form.ratioOld} onChange={(ratioOld) => set({ ratioOld })} inputMode="decimal" placeholder="1" />
              <span>old</span>
            </div>
            {holding?.prices.some((q) => q.date === form.date) && <span className="hint">You already saved a price for this date. It is taken as the price after the split, so update it if it is not.</span>}
            {show.ratio ? <span className="field-error" role="alert">{show.ratio}</span> : <span className="hint">For a reverse split, enter 1 for every 10.</span>}
          </div>
        )}
        {u.amount && (
          <MoneyInput
            label={form.kind === 'split' ? 'Cash for a part share' : form.kind === 'merger' ? 'Cash received' : 'Amount'} value={form.amount} onChange={(amount) => set({ amount })} error={show.amount} allowNegative placeholder={u.amount === 'optional' ? 'Optional' : '0.00'}
            hint={form.kind === 'interest' ? 'Use a minus for interest you were charged.' : form.kind === 'other' ? 'Use a minus for money out.' : form.kind === 'split' ? 'If the part left over was paid out.' : undefined}
          />
        )}
        <DatePicker label="Date" value={form.date} onChange={(date) => set({ date })} max={today} />
        {u.fee && <MoneyInput label="Fee" value={form.fee} onChange={(fee) => set({ fee })} error={show.fee} placeholder="Optional" />}
        {u.source && (
          <Select
            className={form.inShares ? '' : 'span'} label="Who paid it" value={form.source} onChange={(source) => set({ source })}
            options={[{ value: '' as ContributionSource | '', label: SOURCES.unspecified }, ...(Object.keys(SOURCES) as (ContributionSource | 'unspecified')[]).flatMap((k) => (k === 'unspecified' ? [] : [{ value: k, label: SOURCES[k] }]))]}
          />
        )}
        {u.cost && (
          <MoneyInput
            className="span" label={form.kind === 'transfer-in' ? 'What they cost in total' : form.kind === 'spin-off' ? 'Cost that moved to the new shares' : 'Cost of the new shares'} value={form.cost} onChange={(cost) => set({ cost })} placeholder="Leave empty if not known"
            hint={form.kind === 'transfer-in' ? 'The original cost, not today’s value. If you leave it empty, gains on these shares are shown as unknown.'
              : form.kind === 'spin-off' ? 'The company publishes the share of your cost that moves. Without it, the cost of both holdings is unknown.'
              : 'Leave it empty when you received only shares, and your cost and dates carry over. With cash as well, the gain is unknown without it.'}
          />
        )}
        {quoteLabel && <Checkbox className="span" checked={quote} onChange={(yes) => setAnswer({ to: question, yes })} label={quoteLabel} />}
        {plan?.dropped && <p className="hint span">The price this entry saved for {fmtDate(plan.dropped)} is removed.</p>}
        {form.kind === 'buy' && (
          <div className="span"><Switch checked={form.owned} onChange={(owned) => set({ owned })} label="I already owned these" description={form.owned ? 'The cash balance of the account stays the same.' : 'The cost is paid from the cash in the account.'} /></div>
        )}
        {u.lots && holding && held.gt(0) && (
          <div className="field span">
            <span className="field-label">Which shares</span>
            <Segmented
              block label="Which shares" value={form.method} onChange={(method) => set({ method })}
              options={[...(original && isTrade(original) && form.kind === 'sell' ? [{ value: 'average' as const, label: 'Average cost' }] : []), { value: 'fifo' as const, label: 'Oldest first' }, { value: 'specific' as const, label: 'Choose lots' }]}
            />
            {form.method === 'average' && <span className="hint">How this sale was worked out before lots were tracked. Other choices change its gain.</span>}
            {form.method === 'specific' && <LotPicker lots={lots} form={form} onPick={(id, v) => set({ picks: { ...form.picks, [id]: v } })} error={show.lots} />}
          </div>
        )}
        {(form.kind === 'buy' || form.kind === 'sell' || form.kind === 'reinvest') && <div className="inv-total span"><span>{form.kind === 'buy' ? 'Total cost' : form.kind === 'sell' ? 'You receive' : 'Dividend used'}</span><Money value={total} className="strong" /></div>}
        {result?.disposal && !short && <GainPreview disposal={result.disposal} />}
        {(form.kind === 'dividend' || form.kind === 'contribution' || form.kind === 'distribution' || form.kind === 'interest') && !original && (
          <p className="hint span">{form.kind === 'contribution' || form.kind === 'distribution' ? 'If the money moved to or from another account in Ledgerly, add a transfer instead, so that it is not counted twice.' : 'If you already added this as an income transaction, do not add it again here.'}</p>
        )}
        {result && form.kind === 'buy' && !form.owned && result.cash < 0 && account && (
          <p className="wl-note tone-warning span"><span><Masked>This takes the cash in {account.name} to {text.money(result.cash)}. If you moved money in to pay for it, add that transfer too.</Masked></span></p>
        )}
        {openings.length > 0 && <div className="span"><OpeningNote plans={openings} choices={choices} onChange={setChoices} tried={tried} /></div>}
        {!staysTrade(form, original) && <TextField className="span" label="Note" value={form.note} onChange={(note) => set({ note })} placeholder="Optional" maxLength={200} />}
      </div>
    </Dialog>
  )
}

interface LotChoice extends OpenLot { count: number }
/** Lots that came from one activity are chosen together. */
const byActivity = (lots: OpenLot[]): LotChoice[] => {
  const map = new Map<string, LotChoice>()
  for (const l of lots) {
    const m = map.get(l.activityId)
    if (!m) map.set(l.activityId, { ...l, count: 1 })
    else map.set(l.activityId, { ...m, count: m.count + 1, quantity: new Dec(m.quantity).plus(l.quantity).toString(), value: m.value + l.value, cost: m.cost === null || l.cost === null ? null : m.cost + l.cost })
  }
  return [...map.values()]
}

function LotPicker({ lots, form, onPick, error }: { lots: LotChoice[]; form: ActivityForm; onPick: (id: string, v: string) => void; error?: string }) {
  const priceText = usePriceText()
  const wanted = toDecimal(form.shares)
  const left = wanted === null ? null : new Dec(wanted).minus(chosenShares(form))
  const each = toPrice(form.price)
  return (
    <>
      <ul className="inv-lots list-lined">
        {lots.map((l) => {
          const cost = l.cost === null ? null : new Dec(l.cost).div(l.quantity).toNumber()
          const rest = left?.plus(toDecimal(form.picks[l.activityId] ?? '') ?? 0)
          return (
            <li key={l.activityId}>
              <span className="grow">
                <span className="strong">{l.acquired ? fmtDate(l.acquired) : `Arrived ${fmtDate(l.arrived)}`}</span>
                <span className="hint">{shareText(l.quantity)} at <Masked>{cost === null ? 'an unknown cost' : priceText(cost)}</Masked> · {TERMS[l.term]}{cost !== null && each !== null && each !== cost ? (each > cost ? ' · gain' : ' · loss') : ''}</span>
              </span>
              {rest?.gt(0) && !Dec.min(rest, l.quantity).eq(toDecimal(form.picks[l.activityId] ?? '') ?? 0) && <Button size="sm" variant="ghost" aria-label={`Use shares from ${fmtDate(l.acquired ?? l.arrived)}`} onClick={() => onPick(l.activityId, decimalText(Dec.min(rest, l.quantity).toString()))}>Use</Button>}
              <TextField label={`Shares from ${fmtDate(l.acquired ?? l.arrived)}`} hideLabel inputMode="decimal" placeholder="0" value={form.picks[l.activityId] ?? ''} onChange={(v) => onPick(l.activityId, v)} />
            </li>
          )
        })}
      </ul>
      {error ? <span className="field-error" role="alert">{error}</span> : left && <span className="hint">{left.isZero() ? 'Every share is chosen.' : left.gt(0) ? `${shareText(left.toString())} left to choose.` : `${shareText(left.abs().toString())} too many.`}</span>}
    </>
  )
}

function GainPreview({ disposal: d }: { disposal: NonNullable<ReturnType<typeof disposalOf>> }) {
  const terms = (['short', 'long', 'unknown'] as const).flatMap((term) => {
    const parts = d.parts.filter((p) => p.term === term && p.gain !== null)
    return parts.length ? [{ term, gain: parts.reduce((s, p) => s + p.gain!, 0) as Cents }] : []
  })
  return (
    <div className="inv-total inv-gain span" aria-live="polite">
      <span>{!terms.length ? 'Gain not known' : d.gain < 0 ? 'Loss' : 'Gain'}{terms.length > 0 && <span className="hint">{terms.map((t) => t.term === 'unknown' ? 'purchase date not known' : TERMS[t.term].toLowerCase()).join(' and ')}</span>}</span>
      <span className="wl-end">{terms.length > 0 && <Money value={d.gain} tone="auto" sign="always" className="strong" />}{!d.complete && <span className="hint">Some of the cost is unknown</span>}</span>
    </div>
  )
}
