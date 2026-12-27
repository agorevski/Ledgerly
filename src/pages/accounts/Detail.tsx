import { Archive, ArchiveRestore, ArrowLeft, CircleCheck, Ellipsis, GitMerge, Pencil, Plus, Scale, Trash2, TrendingUp } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeaderControls, href, navigate, RangePicker, usePageTitle, useRange, useToday } from '@/app'
import { LineChart } from '@/charts'
import { fmtDate } from '@/core/dates'
import { money, pct } from '@/core/money'
import type { Account, LedgerData } from '@/core/types'
import { accountSeries, balanceAt, changeRatio, isDebt, isRetirement, portfolio, worthChange } from '@/engine'
import { AccountIcon, Badge, Button, Card, IconButton, Menu, Money, ProgressBar, usePrivacy } from '@/ui'
import { AccountDialog } from './AccountDialog'
import { archiveAccount, DeleteAccountDialog, restoreAccount } from './actions'
import { baseDate, stepFor } from './logic'
import { MergeDialog } from './Merge'
import { Register } from './Register'
import { RetirementSection, StatedBalances } from './Retirement'
import { Change, EstimateNote, KIND_LABEL, TrackedNote } from './shared'
import { Sources } from './Sources'
import { SourceBadge } from '../integrations/SourceBadge'
import { accountOrigins } from '../integrations/sources'
import { AdjustDialog, ValuationDialog } from './ValueDialogs'

type Open = 'edit' | 'delete' | 'merge' | 'adjust' | 'value' | { date: string; value: number } | null

export const utilization = (a: Account, balance: number) => (a.creditLimit ? Math.max(0, -balance) / a.creditLimit : null)
export const usedTone = (used: number) => (used > 0.7 ? 'negative' : used > 0.3 ? 'warning' : 'positive')

export function AccountDetail({ account, data }: { account: Account; data: LedgerData }) {
  const today = useToday()
  const privacy = usePrivacy()
  const [range, setRange] = useRange('account', 'last-6-months')
  const [open, setOpen] = useState<Open>(null)
  usePageTitle(account.name)
  const debt = isDebt(account.kind)
  const asset = account.kind === 'asset'
  const end = range.end > today ? today : range.end

  const balance = useMemo(() => balanceAt(data, account.id, today), [data, account.id, today])
  const series = useMemo(() => {
    const from = baseDate(data, range.start, end, (a) => a.id === account.id)
    return accountSeries(data, account.id, from, end, stepFor(from, end)).map((p) => ({ ...p, value: debt && p.value ? -p.value : p.value }))
  }, [data, account.id, range.start, end, debt])
  const { change, tracked, estimated } = useMemo(() => {
    const own = { ...data, accounts: [account] }
    return series.length ? worthChange(own, series[0].date, series.at(-1)!.date) : { change: 0, tracked: 0, estimated: false }
  }, [data, account, series])
  const holdings = useMemo(() => (account.kind === 'investment' ? portfolio(data, today, account.id) : null), [data, account, today])
  const origin = useMemo(() => accountOrigins(data).get(account.id), [data, account.id])
  const first = series[0]?.value ?? 0
  const latest = series.at(-1)?.value ?? 0
  const used = utilization(account, balance)
  const lineColor = debt ? 'var(--expense)' : 'var(--accent)'
  const valuations = [...(account.valuations ?? [])].sort((a, b) => (a.date < b.date ? 1 : -1))

  return (
    <div className="page wl-page">
      <HeaderControls><RangePicker value={range} onChange={setRange} /></HeaderControls>
      <a href={href('accounts')} className="wl-back"><ArrowLeft size={16} aria-hidden />Accounts</a>
      <div className="acc-head">
        <AccountIcon account={account} size="lg" />
        <div className="grow">
          <h2 className="page-title truncate">{account.name}</h2>
          <p className="text-3 truncate">{[KIND_LABEL[account.kind], account.institution].filter(Boolean).join(' · ')}</p>
          <div className="acc-badges"><SourceBadge value={origin} />{account.archived && <Badge>Archived</Badge>}</div>
        </div>
        <div className="acc-head-actions">
          {asset
            ? <Button icon={<Plus size={17} />} onClick={() => setOpen('value')}>Update value</Button>
            : <Button icon={<CircleCheck size={17} />} onClick={() => navigate(href('accounts', [account.id, 'reconcile']))}>Reconcile</Button>}
          {account.kind === 'investment' && <Button icon={<TrendingUp size={17} />} className="acc-wide" onClick={() => navigate(href('investments'))}>Investments</Button>}
          <Menu
            label="Account actions" trigger={<IconButton variant="outline" label="More actions" icon={<Ellipsis size={18} />} />}
            items={[
              { label: 'Edit account', icon: <Pencil size={16} />, onSelect: () => setOpen('edit') },
              !asset && { label: 'Adjust balance', icon: <Scale size={16} />, onSelect: () => setOpen('adjust') },
              !asset && { label: 'Merge with another account…', icon: <GitMerge size={16} />, onSelect: () => setOpen('merge') },
              account.archived
                ? { label: 'Restore account', icon: <ArchiveRestore size={16} />, onSelect: () => restoreAccount(account) }
                : { label: 'Archive account', icon: <Archive size={16} />, onSelect: () => void archiveAccount(account, today) },
              'separator',
              { label: 'Delete account', icon: <Trash2 size={16} />, tone: 'danger', onSelect: () => setOpen('delete') },
            ]}
          />
        </div>
      </div>

      <div className="stack">
        <div className="grid grid-main">
          <Card>
            <div className="wl-hero">
              <div>
                <div className="stat-label">{debt ? (balance > 0 ? 'In credit' : 'You owe') : asset ? 'Current value' : account.kind === 'investment' ? 'Account value' : 'Balance'}</div>
                <div className="figure figure-xl"><Money value={debt ? Math.abs(balance) : balance} /></div>
                <Change value={debt ? -change : change} ratio={tracked ? null : changeRatio(latest, first)} goodWhen={debt ? 'down' : 'up'}>{estimated && 'estimated, '}{range.label.toLowerCase()}</Change>
                <TrackedNote value={tracked} />
              </div>
            </div>
            <LineChart
              label={`${account.name} ${debt ? 'amount owed' : 'balance'}`} height={230} hideValues={privacy} formatValue={money}
              series={[{ key: 'value', name: debt ? 'Owed' : asset ? 'Value' : 'Balance', points: series, color: lineColor, area: true, endDot: true }]} smooth={!asset}
            />
            {series.some((p) => p.estimated) && <EstimateNote color={lineColor} />}
          </Card>
          <div className="stack">
            <Card title="Details" aside={<Button size="sm" variant="ghost" onClick={() => setOpen('edit')}>Edit</Button>}>
              {used !== null && (
                <div className="acc-limit">
                  <div className="between"><span>{pct(used)} of limit used</span><span className="text-3"><Money value={Math.max(0, account.creditLimit! + balance)} precision="whole" /> available</span></div>
                  <ProgressBar value={used} label="Credit used" tone={usedTone(used)} />
                </div>
              )}
              <dl className="wl-dl">
                {account.creditLimit !== undefined && <div><dt>Credit limit</dt><dd><Money value={account.creditLimit} precision="whole" /></dd></div>}
                {(debt || account.kind === 'savings') && <div><dt>Interest rate</dt><dd>{account.apr === undefined ? <button type="button" className="link" onClick={() => setOpen('edit')}>Add</button> : `${account.apr}%`}</dd></div>}
                {debt && <div><dt>{account.kind === 'loan' ? 'Monthly payment' : 'Minimum payment'}</dt><dd>{account.minPayment ? <Money value={account.minPayment} /> : <button type="button" className="link" onClick={() => setOpen('edit')}>Add</button>}</dd></div>}
                {account.dueDay !== undefined && <div><dt>Payment due</dt><dd>Day {account.dueDay} of the month</dd></div>}
                {holdings && <><div><dt>Holdings</dt><dd><Money value={holdings.holdingsValue} /></dd></div><div><dt>Cash</dt><dd><Money value={holdings.cash} /></dd></div></>}
                <div><dt>{asset ? 'Starting value' : 'Opening balance'}</dt><dd><Money value={debt ? -account.openingBalance || 0 : account.openingBalance} /></dd></div>
                <div><dt>Tracked since</dt><dd>{fmtDate(account.openingDate)}</dd></div>
                {!asset && <div><dt>Reconciled through</dt><dd>{account.reconciledThrough ? fmtDate(account.reconciledThrough) : 'Never'}</dd></div>}
              </dl>
              {account.notes && <p className="acc-notes text-2">{account.notes}</p>}
            </Card>
            {holdings && holdings.positions.some((p) => p.shares) && (
              <Card title="Holdings" href={href('investments')}>
                <ul className="list-lined">
                  {holdings.positions.filter((p) => p.shares).sort((a, b) => b.value - a.value).map((p) => (
                    <li key={p.holding.id}><a className="list-row" href={href('investments', p.holding.id)}><span className="grow"><span className="strong">{p.holding.symbol || p.holding.name}</span><span className="hint truncate">{p.holding.name}</span></span><Money value={p.value} /></a></li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
        {isRetirement(data, account) ? <RetirementSection account={account} data={data} /> : <StatedBalances account={account} data={data} />}
        {!asset && <Sources account={account} data={data} onMerge={() => setOpen('merge')} />}
        {asset && (
          <Card padded={false} title="Value history" aside={<Button size="sm" icon={<Plus size={16} />} onClick={() => setOpen('value')}>Update value</Button>}>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th className="t-right">Value</th><th className="t-right">Change</th><th aria-label="Edit" /></tr></thead>
                <tbody>
                  {valuations.map((v, i) => {
                    const before = valuations[i + 1]?.value ?? (account.openingDate < v.date ? account.openingBalance : null)
                    return (
                      <tr key={v.date}>
                        <td className="acc-nowrap">{fmtDate(v.date)}</td><td className="t-right strong"><Money value={v.value} /></td>
                        <td className="t-right">{before === null ? '' : <Money value={v.value - before} tone="auto" sign="always" />}</td>
                        <td className="t-right acc-cell-action"><IconButton size="sm" label={`Edit value on ${fmtDate(v.date)}`} icon={<Pencil size={15} />} onClick={() => setOpen(v)} /></td>
                      </tr>
                    )
                  })}
                  {!valuations.some((v) => v.date <= account.openingDate) && (
                    <tr>
                      <td className="acc-nowrap">{fmtDate(account.openingDate)}<span className="hint">Starting value</span></td><td className="t-right strong"><Money value={account.openingBalance} /></td><td />
                      <td className="t-right acc-cell-action"><IconButton size="sm" label="Edit starting value" icon={<Pencil size={15} />} onClick={() => setOpen('edit')} /></td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        )}
        {(!asset || data.transactions.some((t) => t.accountId === account.id || t.toAccountId === account.id)) && <Register account={account} data={data} range={range} />}
      </div>

      {open === 'edit' && <AccountDialog account={account} onClose={() => setOpen(null)} />}
      {open === 'adjust' && <AdjustDialog account={account} onClose={() => setOpen(null)} />}
      {open === 'merge' && <MergeDialog account={account} onClose={() => setOpen(null)} />}
      {open === 'delete' && <DeleteAccountDialog account={account} onClose={() => setOpen(null)} onDeleted={() => navigate(href('accounts'), { replace: true })} />}
      {(open === 'value' || (open && typeof open === 'object')) && <ValuationDialog account={account} original={typeof open === 'object' ? open : undefined} onClose={() => setOpen(null)} />}
    </div>
  )
}
