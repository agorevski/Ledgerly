import { Archive, ArchiveRestore, ChevronDown, CircleCheck, Ellipsis, Landmark, Pencil, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { href, navigate, setQuery, useLedgerData, useRoute, useToday } from '@/app'
import { Sparkline } from '@/charts'
import { addDays } from '@/core/dates'
import { money, pct } from '@/core/money'
import type { Account, AccountKind, Cents } from '@/core/types'
import { plural } from '@/core/text'
import { isDebt, netWorth, sampleDates, worthAt, worthChange } from '@/engine'
import { AccountIcon, Button, Card, EmptyState, IconButton, Menu, Money, ProgressBar, Stat, usePrivacy } from '@/ui'
import { AccountDialog } from './AccountDialog'
import { archiveAccount, DeleteAccountDialog, restoreAccount } from './actions'
import { AccountDetail, usedTone, utilization } from './Detail'
import { ReconcilePage } from './Reconcile'
import { SourceBadge } from '../integrations/SourceBadge'
import { accountOrigins, type AccountOrigin } from '../integrations/sources'
import { Change, TrackedNote, GROUPS, inOrder, KIND_LABEL } from './shared'
import './accounts.css'

export default function AccountsPage() {
  const { path } = useRoute()
  const data = useLedgerData()
  if (!path[0]) return <AccountList />
  const account = data.accounts.find((a) => a.id === path[0])
  if (!account) return (
    <div className="page wl-page"><EmptyState icon={<Landmark size={20} />} title="This account does not exist" action={<Button onClick={() => navigate(href('accounts'))}>See all accounts</Button>}>It may have been deleted.</EmptyState></div>
  )
  return path[1] === 'reconcile' && account.kind !== 'asset'
    ? <ReconcilePage key={account.id} account={account} data={data} />
    : <AccountDetail key={account.id} account={account} data={data} />
}

interface Item { account: Account; balance: Cents; change: Cents; tracked: Cents; history: Cents[]; estimated: boolean[] }

function AccountList() {
  const data = useLedgerData()
  const today = useToday()
  const { query } = useRoute()
  const [editing, setEditing] = useState<Account | null>(null)
  const [deleting, setDeleting] = useState<Account | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const adding = query.get('add')
  const add = (kind: AccountKind = 'checking') => setQuery({ add: kind })

  const items = useMemo(() => {
    const dates = sampleDates(addDays(today, -90), today, 'week')
    const worth = worthAt(data, dates)
    const month = worthChange(data, addDays(today, -30), today).accounts
    const at = new Map(data.accounts.map((a, i) => [a.id, i]))
    return inOrder(data.accounts).map((account): Item => {
      const i = at.get(account.id)!
      const history = worth.map((w) => w.values[i])
      return { account, history: isDebt(account.kind) ? history.map((v) => -v) : history, estimated: worth.map((w) => w.estimated[i]), balance: history.at(-1)!, change: month[i].change, tracked: month[i].tracked }
    })
  }, [data, today])
  const total = useMemo(() => netWorth(data, today), [data, today])
  const origins = useMemo(() => accountOrigins(data), [data])
  const active = items.filter((i) => !i.account.archived)
  const archived = items.filter((i) => i.account.archived)
  const cash = active.filter((i) => GROUPS[0].kinds.includes(i.account.kind)).reduce((s, i) => s + i.balance, 0)
  const row = (i: Item) => <Row key={i.account.id} item={i} origin={origins.get(i.account.id)} today={today} onEdit={() => setEditing(i.account)} onDelete={() => setDeleting(i.account)} />

  return (
    <div className="page wl-page">
      {data.accounts.length === 0 ? (
        <EmptyState icon={<Landmark size={20} />} title="Add your first account" action={<Button variant="primary" icon={<Plus size={17} />} onClick={() => add()}>Add account</Button>}>
          Start with the account you use most. You can add cards, loans, investments and property too.
        </EmptyState>
      ) : (
        <div className="stack">
          <Card className="acc-top">
            <div className="acc-stats">
              <Stat label="Net worth" size="lg" value={<Money value={total.net} precision="whole" />} />
              <Stat label="Cash and savings" size="lg" value={<Money value={cash} precision="whole" />} />
              <Stat label="All you own" size="lg" value={<Money value={total.assets} precision="whole" />} />
              <Stat label="All you owe" size="lg" value={<Money value={total.liabilities} precision="whole" />} />
            </div>
            <Button icon={<Plus size={17} />} onClick={() => add()}>Add account</Button>
          </Card>
          {GROUPS.map((g) => {
            const list = active.filter((i) => g.kinds.includes(i.account.kind))
            if (!list.length) return null
            return <Card key={g.id} padded={false} title={g.label} aside={<Money value={list.reduce((s, i) => s + i.balance, 0)} className="acc-group-total" />}><ul className="acc-rows">{list.map(row)}</ul></Card>
          })}
          {!active.length && <EmptyState compact title="Every account is archived">Restore one below, or add a new account.</EmptyState>}
          {archived.length > 0 && (
            <section className="card">
              <button type="button" className="acc-archived" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
                <Archive size={17} aria-hidden /><span className="grow">{plural(archived.length, 'archived account')}</span><Money value={archived.reduce((s, i) => s + i.balance, 0)} /><ChevronDown size={17} aria-hidden />
              </button>
              {showArchived && <ul className="acc-rows">{archived.map(row)}</ul>}
            </section>
          )}
        </div>
      )}
      {adding && <AccountDialog kind={adding in KIND_LABEL ? (adding as AccountKind) : 'checking'} onClose={() => setQuery({ add: null })} />}
      {editing && <AccountDialog account={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteAccountDialog account={deleting} onClose={() => setDeleting(null)} />}
    </div>
  )
}

function Row({ item: { account: a, balance, change, tracked, history, estimated }, origin, today, onEdit, onDelete }: { item: Item; origin?: AccountOrigin; today: string; onEdit: () => void; onDelete: () => void }) {
  const privacy = usePrivacy()
  const used = utilization(a, balance)
  const debt = isDebt(a.kind)
  return (
    <li>
      <a className="acc-row" href={href('accounts', a.id)}>
        <AccountIcon account={a} />
        <span className="acc-row-name">
          <span className="acc-row-title"><span className="truncate strong">{a.name}</span><SourceBadge value={origin} /></span>
          <span className="hint truncate">{[KIND_LABEL[a.kind], a.institution].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="acc-row-mid">
          {used !== null ? (
            <span className="acc-used"><ProgressBar value={used} label={`${a.name} credit used`} tone={usedTone(used)} size="sm" /><span className="hint">{pct(used)} of <Money value={a.creditLimit!} precision="whole" /> used</span></span>
          ) : a.apr !== undefined && <span className="hint">{a.apr}% {debt ? 'APR' : 'APY'}</span>}
        </span>
        <span className="acc-row-spark"><Sparkline values={history} estimated={estimated} label={`${a.name}, last 90 days`} height={34} color={debt ? 'var(--expense)' : 'var(--accent)'} endDot={false} formatValue={money} hideValues={privacy} /></span>
        <span className="acc-row-end"><Money value={balance} className="strong" /><Change value={debt ? -change : change} goodWhen={debt ? 'down' : 'up'}>30 days</Change><TrackedNote value={tracked}>{''}</TrackedNote></span>
      </a>
      <Menu
        label={`${a.name} actions`} trigger={<IconButton size="sm" label={`Actions for ${a.name}`} icon={<Ellipsis size={17} />} />}
        items={[
          { label: 'Edit', icon: <Pencil size={16} />, onSelect: onEdit },
          a.kind !== 'asset' && { label: 'Reconcile', icon: <CircleCheck size={16} />, onSelect: () => navigate(href('accounts', [a.id, 'reconcile'])) },
          a.archived ? { label: 'Restore', icon: <ArchiveRestore size={16} />, onSelect: () => restoreAccount(a) } : { label: 'Archive', icon: <Archive size={16} />, onSelect: () => void archiveAccount(a, today) },
          'separator',
          { label: 'Delete', icon: <Trash2 size={16} />, tone: 'danger', onSelect: onDelete },
        ]}
      />
    </li>
  )
}
