import { useMemo, useState } from 'react'
import { useToday } from '@/app'
import { fmtDate } from '@/core/dates'
import { currencySymbol, pct } from '@/core/money'
import { newId, put, snapshot } from '@/core/store'
import type { Account, AssetClass, Cents, Holding, ISODate, Trade } from '@/core/types'
import { portfolio, positions } from '@/engine'
import { AccountIcon, Badge, Button, Checkbox, confirm, DatePicker, Dialog, MerchantAvatar, Money, MoneyInput, Segmented, Select, Switch, TextField, toast, toastUndo, useMoneyText, usePrivacy } from '@/ui'
import { save } from '../accounts/actions'
import { numberText, parseNumber } from '../accounts/logic'
import { ColorField, COLORS, inOrder, plural, useData } from '../accounts/shared'
import { addHolding, oversold, quotePlan, removeHolding, removeTrade, sharesOn, staleFor, withPrice } from './logic'
import { CLASSES, priceInput, shareText, usePriceText } from './parts'

const nameOf = (h: Holding) => h.symbol || h.name
const investmentAccounts = (accounts: Account[], keep?: string) => inOrder(accounts.filter((a) => a.kind === 'investment' && (!a.archived || a.id === keep)))
/** Typed currency units to cents per share. */
const toPrice = (s: string) => {
  const n = parseNumber(s)
  return n === null || n < 0 ? null : Number((n * 100).toFixed(8))
}

export function HoldingDialog({ holding, accountId, onClose }: { holding?: Holding; accountId?: string; onClose: () => void }) {
  const data = useData()
  const today = useToday()
  const accounts = investmentAccounts(data.accounts, holding?.accountId)
  const [account, setAccount] = useState(holding?.accountId ?? (accounts.find((a) => a.id === accountId) ?? accounts[0])?.id ?? '')
  const [name, setName] = useState(holding?.name ?? '')
  const [symbol, setSymbol] = useState(holding?.symbol ?? '')
  const [assetClass, setClass] = useState<AssetClass>(holding?.assetClass ?? 'us-stock')
  const [color, setColor] = useState(holding?.color ?? COLORS[data.holdings.length % COLORS.length][0])
  const [shares, setShares] = useState('')
  const [cost, setCost] = useState('')
  const [now, setNow] = useState('')
  const [date, setDate] = useState(today)
  const [owned, setOwned] = useState(true)
  const [tried, setTried] = useState(false)
  const n = parseNumber(shares)
  const price = toPrice(cost)
  const current = toPrice(now)
  const starting = !!(shares.trim() || cost.trim())
  const errors = {
    name: name.trim() || symbol.trim() ? null : 'Enter a name or a symbol.',
    account: account ? null : 'Choose an account.',
    shares: starting && (n === null || n <= 0) ? 'Enter the number of shares.' : null,
    cost: starting && price === null ? 'Enter the price you paid per share.' : null,
    now: now.trim() && current === null ? 'Enter a price of zero or more.' : null,
  }
  const show = tried ? errors : ({} as Partial<typeof errors>)
  const submit = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    const base: Holding = { ...holding, id: holding?.id ?? newId(), accountId: account, name: name.trim() || symbol.trim(), symbol: symbol.trim().toUpperCase(), assetClass, color, prices: holding?.prices ?? [] }
    if (holding) save('Edit holding', [put('holdings', base)])
    else {
      let row = starting ? withPrice(base, date, price!) : base
      if (current !== null && now.trim()) row = withPrice(row, today, current)
      save('Add holding', addHolding(row, starting ? { shares: n!, price: price!, date, fee: 0 } : null, owned))
    }
    onClose()
    toastUndo(`${nameOf(base)} ${holding ? 'saved' : 'added'}`)
  }
  const symbolText = currencySymbol()
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} title={holding ? 'Edit holding' : 'Add holding'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{holding ? 'Save' : 'Add holding'}</Button></>}
    >
      <div className="form-grid">
        <TextField label="Name" value={name} onChange={setName} error={show.name} placeholder="Total market fund" maxLength={80} data-autofocus />
        <TextField label="Symbol" value={symbol} onChange={setSymbol} placeholder="Optional" maxLength={16} autoCapitalize="characters" />
        <Select label="Type" value={assetClass} onChange={setClass} options={(Object.keys(CLASSES) as AssetClass[]).map((c) => ({ value: c, label: CLASSES[c].label }))} />
        <Select
          label="Account" value={account} onChange={setAccount} error={show.account} options={accounts.map((a) => ({ value: a.id, label: a.name, icon: <AccountIcon account={a} size="sm" /> }))}
          hint={holding && account !== holding.accountId ? 'Its trades move too, including the cash they used.' : undefined}
        />
        <ColorField value={color} onChange={setColor} />
        {!holding && (
          <>
            <div className="span inv-form-head"><h3>What you hold</h3><p className="hint">Leave this empty to record purchases later.</p></div>
            <TextField label="Shares" value={shares} onChange={setShares} error={show.shares} inputMode="decimal" placeholder="0" />
            <PrivateField label="Average price paid" value={cost} onChange={setCost} error={show.cost} prefix={symbolText} />
            <DatePicker label="Bought on" value={date} onChange={setDate} max={today} />
            <PrivateField label="Price today" value={now} onChange={setNow} error={show.now} prefix={symbolText} placeholder="Optional" />
            {starting && (
              <div className="span">
                <Switch checked={owned} onChange={setOwned} label="I already owned these" description={owned ? 'The cash balance of the account stays the same.' : 'The cost is paid from the cash in the account.'} />
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}

/** Price per share. Accepts fractions of a cent, and is blurred in privacy mode like MoneyInput. */
function PrivateField(props: Parameters<typeof TextField>[0]) {
  const hidden = usePrivacy()
  return <TextField inputMode="decimal" placeholder="0.00" {...props} className={`${props.className ?? ''} ${hidden ? 'wl-private' : ''}`} />
}

export function TradeDialog({ holdingId, trade, kind: initialKind = 'buy', onClose }: { holdingId?: string; trade?: Trade; kind?: Trade['kind']; onClose: () => void }) {
  const data = useData()
  const today = useToday()
  const text = useMoneyText()
  const priceText = usePriceText()
  const [kind, setKind] = useState(trade?.kind ?? initialKind)
  const [target, setTarget] = useState(trade?.holdingId ?? holdingId ?? '')
  const [date, setDate] = useState(trade?.date ?? today)
  const [shares, setShares] = useState(trade ? numberText(trade.shares) : '')
  const [price, setPrice] = useState(trade ? priceInput(trade.price) : '')
  const [fee, setFee] = useState<Cents | null>(trade?.fee || null)
  const [owned, setOwned] = useState(!!trade?.alreadyOwned)
  // Remembers which question was answered, because the question changes with the date and price.
  const [answer, setAnswer] = useState<{ to: string; yes: boolean } | null>(null)
  const [tried, setTried] = useState(false)
  const holding = data.holdings.find((h) => h.id === target)
  const account = data.accounts.find((a) => a.id === holding?.accountId)
  const others = useMemo(() => data.trades.filter((t) => t.holdingId === target && t.id !== trade?.id), [data.trades, target, trade])
  const held = sharesOn(others, date)
  const n = parseNumber(shares)
  const each = toPrice(price)
  const row: Trade | null = holding && n !== null && n > 0 && each !== null ? { id: trade?.id ?? 'new', holdingId: holding.id, kind, date, shares: n, price: each, fee: fee ?? 0, ...(kind === 'buy' && owned ? { alreadyOwned: true } : {}) } : null
  const problem = row ? oversold([...others, row]) : null
  const short = !problem ? null
    : problem.trade.id === row!.id ? (problem.held ? `You held ${shareText(problem.held)} on ${fmtDate(date)}.` : `You held no shares on ${fmtDate(date)}.`)
    : `This leaves too few shares for the sale on ${fmtDate(problem.trade.date)}.`
  const errors = {
    holding: holding ? null : 'Choose a holding.',
    shares: n === null || n <= 0 ? 'Enter the number of shares.' : short,
    price: each === null ? 'Enter the price per share.' : null,
    fee: row && kind === 'sell' && row.fee > Math.round(row.shares * row.price) ? 'The fee is more than the sale.' : null,
  }
  const show = tried ? errors : { shares: short } as Partial<typeof errors>
  const gross = row ? Math.round(row.shares * row.price) : 0
  const total = kind === 'buy' ? gross + (fee ?? 0) : gross - (fee ?? 0)
  const cash = useMemo(
    () => (row && account ? portfolio({ ...data, trades: [...data.trades.filter((t) => t.id !== row.id), row] }, date, account.id).cash : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, account, kind, date, n, each, fee, target, owned],
  )
  const plan = row && holding ? quotePlan(holding, others, trade, row) : null
  const question = plan ? `${target} ${plan.kind} ${date}` : ''
  const quote = !!plan && (answer?.to === question ? answer.yes : plan.suggested)
  const quoteLabel = !plan || !row ? null : {
    none: null,
    add: 'Save this as the price for the date',
    update: `Correct the price saved from this trade to ${priceText(row.price)}`,
    move: `Move the price saved from this trade on ${fmtDate(trade?.date ?? date)} to ${fmtDate(date)}`,
    replace: `Replace the price already saved for ${fmtDate(date)}, ${priceText(plan.saved ?? 0)}, with ${priceText(row.price)}`,
  }[plan.kind]

  const submit = () => {
    setTried(true)
    if (Object.values(errors).some(Boolean) || !row || !holding || !plan) return
    const priced = quote ? plan.accept : plan.decline
    save(trade ? 'Edit trade' : kind === 'buy' ? 'Record purchase' : 'Record sale', [
      put('trades', { ...row, id: trade?.id ?? newId() }),
      ...(priced !== holding ? [put('holdings', priced)] : []),
    ])
    onClose()
    toastUndo(trade ? 'Trade saved' : `${kind === 'buy' ? 'Bought' : 'Sold'} ${shareText(row.shares)} ${nameOf(holding)}`)
  }
  const remove = async () => { if (await deleteTrade(trade!)) onClose() }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} title={trade ? 'Edit trade' : 'Record trade'}
      footer={<>
        {trade && <><Button variant="danger-ghost" onClick={() => void remove()}>Delete</Button><span className="grow" /></>}
        <Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{trade ? 'Save' : kind === 'buy' ? 'Record purchase' : 'Record sale'}</Button>
      </>}
    >
      <div className="form-grid">
        <Segmented className="span" block label="Trade type" value={kind} onChange={setKind} options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]} />
        <Select
          className="span" label="Holding" value={target} onChange={setTarget} error={show.holding} disabled={!!trade} placeholder="Choose a holding"
          options={[...data.holdings].sort((a, b) => nameOf(a).localeCompare(nameOf(b))).map((h) => ({
            value: h.id, label: nameOf(h), description: [h.symbol && h.name, data.accounts.find((a) => a.id === h.accountId)?.name].filter(Boolean).join(' · '), icon: <MerchantAvatar name={nameOf(h)} color={h.color} size="sm" />,
          }))}
        />
        <TextField
          label="Shares" value={shares} onChange={setShares} error={show.shares} inputMode="decimal" placeholder="0" data-autofocus={holding ? '' : undefined}
          suffix={kind === 'sell' && held > 0 ? <button type="button" className="link text-sm" onClick={() => setShares(numberText(held))}>All</button> : undefined}
          hint={kind === 'sell' && holding ? `${shareText(held)} held on this date` : undefined}
        />
        <PrivateField label="Price per share" value={price} onChange={setPrice} error={show.price} prefix={currencySymbol()} />
        <DatePicker label="Date" value={date} onChange={setDate} max={today} />
        <MoneyInput label="Fee" value={fee} onChange={setFee} error={show.fee} placeholder="Optional" />
        {quoteLabel && <Checkbox className="span" checked={quote} onChange={(yes) => setAnswer({ to: question, yes })} label={quoteLabel} />}
        {plan?.dropped && <p className="hint span">The price this trade saved for {fmtDate(plan.dropped)} is removed.</p>}
        {kind === 'buy' && (
          <div className="span">
            <Switch
              checked={owned} onChange={setOwned} label="I already owned these"
              description={!owned ? 'The cost is paid from the cash in the account.' : trade && !trade.alreadyOwned ? 'No cash is used, so what this trade took goes back to the cash in the account.' : 'The cash balance of the account stays the same.'}
            />
          </div>
        )}
        <div className="inv-total span"><span>{kind === 'buy' ? 'Total cost' : 'You receive'}</span><Money value={total} className="strong" /></div>
        {row && kind === 'buy' && cash < 0 && account && (
          <p className="wl-note tone-warning span"><span>This takes the cash in {account.name} to {text.money(cash)}. If you moved money in to pay for it, add that transfer too.</span></p>
        )}
      </div>
    </Dialog>
  )
}

/** Confirms, then deletes, unless a later sale depends on these shares. */
export async function deleteTrade(trade: Trade): Promise<boolean> {
  const problem = oversold(snapshot().trades.filter((t) => t.holdingId === trade.holdingId && t.id !== trade.id))
  if (problem) {
    toast({ tone: 'error', message: `The sale on ${fmtDate(problem.trade.date)} needs these shares. Change or delete that sale first.` })
    return false
  }
  const changes = removeTrade(snapshot(), trade)
  const what = trade.kind === 'buy' && trade.alreadyOwned ? 'The shares are removed and the cash in the account stays the same.' : 'The shares and the cash it moved go back to what they were.'
  const ok = await confirm({ title: 'Delete this trade?', message: `${what}${changes.length > 1 ? ` The price it saved for ${fmtDate(trade.date)} is deleted too.` : ''}`, confirmLabel: 'Delete', tone: 'danger' })
  if (!ok) return false
  save('Delete trade', changes)
  toastUndo('Trade deleted')
  return true
}

export async function deleteHolding(h: Holding): Promise<boolean> {
  const data = snapshot()
  const list = data.trades.filter((t) => t.holdingId === h.id)
  const trades = list.length
  const cash = list.some((t) => t.kind === 'sell' || !t.alreadyOwned)
  const account = data.accounts.find((a) => a.id === h.accountId)
  const ok = await confirm({
    title: `Delete ${nameOf(h)}?`, confirmLabel: 'Delete', tone: 'danger',
    message: trades
      ? `Its ${plural(trades, 'trade')} and price history are deleted too${cash ? `, and the cash those trades moved goes back to ${account?.name ?? 'the account'}` : ''}. If you sold it, record a sale instead.`
      : 'Its price history is deleted too.',
  })
  if (!ok) return false
  save('Delete holding', removeHolding(data, h.id))
  toastUndo(`${nameOf(h)} deleted`)
  return true
}

export function PriceDialog({ holding, original, onClose }: { holding: Holding; original?: { date: ISODate; price: number }; onClose: () => void }) {
  const today = useToday()
  const [date, setDate] = useState(original?.date ?? today)
  const [value, setValue] = useState(original ? priceInput(original.price) : '')
  const [tried, setTried] = useState(false)
  const price = toPrice(value)
  const rest = { ...holding, prices: holding.prices.filter((p) => p.date !== original?.date) }
  const submit = () => {
    setTried(true)
    if (price === null) return
    save('Update price', [put('holdings', withPrice(rest, date, price))])
    onClose()
    toastUndo(`${nameOf(holding)} price saved`)
  }
  const remove = () => {
    save('Delete price', [put('holdings', rest)])
    onClose()
    toastUndo('Price deleted')
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} size="sm" title={original ? 'Edit price' : 'Update price'} description={nameOf(holding)}
      footer={<>{original && <><Button variant="danger-ghost" onClick={remove}>Delete</Button><span className="grow" /></>}<Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save</Button></>}
    >
      <div className="stack-sm">
        <PrivateField label="Price per share" value={value} onChange={setValue} prefix={currencySymbol()} error={tried && price === null ? 'Enter a price of zero or more.' : null} data-autofocus />
        <DatePicker label="On" value={date} onChange={setDate} max={today} hint={rest.prices.some((p) => p.date === date) ? 'This replaces the price already saved for this date.' : undefined} />
      </div>
    </Dialog>
  )
}

/** One field per holding still held. Empty fields keep their price. */
export function BulkPrices({ onClose }: { onClose: () => void }) {
  const data = useData()
  const today = useToday()
  const priceText = usePriceText()
  const [date, setDate] = useState(today)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [tried, setTried] = useState(false)
  const rows = useMemo(() => positions(data, today).filter((p) => p.shares).sort((a, b) => b.value - a.value), [data, today])
  const entries = rows.map((p) => ({ p, text: typed[p.holding.id]?.trim() ?? '', price: toPrice(typed[p.holding.id] ?? '') }))
  const filled = entries.filter((e) => e.text)
  const submit = () => {
    setTried(true)
    if (!filled.length || filled.some((e) => e.price === null)) return
    save('Update prices', filled.map((e) => put('holdings', withPrice(e.p.holding, date, e.price!))))
    onClose()
    toastUndo(`${plural(filled.length, 'price')} updated`)
  }
  return (
    <Dialog
      open onClose={onClose} onSubmit={submit} closeOnBackdrop={false} size="lg" title="Update prices" description="Type the latest price of each holding. Leave a field empty to skip it."
      footer={<><span className="grow text-3">{tried && !filled.length ? 'Enter at least one price.' : filled.length ? `${filled.length} of ${rows.length} filled in` : ''}</span><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">Save prices</Button></>}
    >
      <DatePicker className="inv-bulk-date" label="Prices as of" value={date} onChange={setDate} max={today} />
      <ul className="inv-bulk list-lined">
        {entries.map(({ p, text, price }) => {
          const h = p.holding
          const days = staleFor(p, today)
          return (
            <li key={h.id}>
              <MerchantAvatar name={nameOf(h)} color={h.color} />
              <span className="grow">
                <span className="strong truncate inv-block">{nameOf(h)}</span>
                <span className="hint">{priceText(p.price)}{p.priceDate ? ` on ${fmtDate(p.priceDate)}` : ', from your last trade'}</span>
              </span>
              {text && price !== null && p.price > 0
                ? <span className={`inv-bulk-change num ${price > p.price ? 'text-positive' : price < p.price ? 'text-negative' : 'text-3'}`}>{price > p.price ? '+' : ''}{pct(price / p.price - 1, 1)}</span>
                : days !== null && !text && <Badge tone="warning">{days === Infinity ? 'No price' : `${days} days old`}</Badge>}
              <PrivateField
                label={`New price for ${nameOf(h)}`} hideLabel value={typed[h.id] ?? ''} onChange={(v) => setTyped((t) => ({ ...t, [h.id]: v }))} prefix={currencySymbol()} placeholder={priceText(p.price).replace(/[^\d.,]/g, '')}
                error={text && price === null ? 'Not a price' : null}
              />
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}
