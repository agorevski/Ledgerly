import { ArrowDown, ArrowUp, ReceiptText, SearchX, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  HeaderControls, openImport, openTransaction, RangePicker, resolveRange, setQuery, useMedia, useRange, useRoute, useToday, type RangeChoice,
} from '@/app'
import { emptyData, put, useLedger } from '@/core/store'
import type { Transaction } from '@/core/types'
import { transactionsToCsv } from '@/data/export'
import { summary } from '@/engine'
import { Button, Checkbox, EmptyState, Money } from '@/ui'
import { BulkBar } from './BulkBar'
import { allTags, createMatcher, linkedDates, NO_CATEGORY, parseFilters, sortTransactions, type Lookup, type Sort, type SortKey } from './filters'
import { ListRow, TableRow } from './rows'
import { RulesDialog } from './RulesDialog'
import { confirmReconciled, count, useLookup } from './shared'
import { clearFilters, Toolbar } from './Toolbar'
import './transactions.css'
import { useWindowed } from './useWindowed'

const open = (id: string) => openTransaction({ id })

const toggleStatus = async (id: string) => {
  const t = useLedger.getState().transactions.find((x) => x.id === id)
  if (!t || (t.status === 'reconciled' && !(await confirmReconciled(1, 1, 'change')))) return
  useLedger.getState().commit('Change status', [put('transactions', { ...t, status: t.status === 'cleared' ? 'pending' : 'cleared' })]).catch(() => undefined)
}

export default function TransactionsPage() {
  const { query } = useRoute()
  const today = useToday()
  // Wider than a phone, because the sidebar also takes room. Matches the breakpoint in CSS.
  const mobile = useMedia('(max-width: 1060px)')
  const transactions = useLedger((s) => s.transactions)
  const lookup = useLookup()
  const [picked, setPicked] = useRange('transactions')
  const [sort, setSort] = useState<Sort>({ key: 'date', desc: true })
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set())
  const [selecting, setSelecting] = useState(false)
  const [rules, setRules] = useState(false)

  const filters = useMemo(() => parseFilters(query, [...lookup.accounts.values()], [...lookup.categories.values()]), [query, lookup])
  const { from, to } = linkedDates(query)
  const range = from || to ? resolveRange({ preset: 'custom', start: from ?? '1900-01-01', end: to ?? '2200-12-31' }, today) : picked
  const setRange = (choice: RangeChoice) => { setPicked(choice); setQuery({ from: null, to: null }) }

  const matching = useMemo(() => transactions.filter(createMatcher(filters, lookup)), [transactions, filters, lookup])
  const shown = useMemo(
    () => sortTransactions(matching.filter((t) => t.date >= range.start && t.date <= range.end), sort, lookup, filters.account),
    [matching, range.start, range.end, sort, lookup, filters.account],
  )
  // Counts only the split lines in the chosen category, as budgets and reports do.
  const totals = useMemo(
    () => summary({ ...emptyData(), transactions: shown }, filters.category ? { categoryIds: [filters.category === NO_CATEGORY ? null : filters.category] } : {}),
    [shown, filters.category],
  )
  const tags = useMemo(() => allTags(transactions), [transactions])
  const selected = useMemo(() => (marked.size ? shown.filter((t) => marked.has(t.id)) : []), [shown, marked])

  const list = useRef(shown)
  useEffect(() => { list.current = shown }, [shown])
  const anchor = useRef<string | null>(null)
  const select = useCallback((id: string, on: boolean, extend: boolean) => {
    const rows = list.current
    const a = extend && anchor.current ? rows.findIndex((t) => t.id === anchor.current) : -1
    const b = rows.findIndex((t) => t.id === id)
    const ids = a >= 0 ? rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((t) => t.id) : [id]
    anchor.current = id
    setMarked((m) => {
      const next = new Set(m)
      for (const x of ids) if (on) next.add(x)
      else next.delete(x)
      return next
    })
  }, [])
  const clear = () => { setMarked(new Set()); setSelecting(false); anchor.current = null }
  const selectAll = (on: boolean) => setMarked(on ? new Set(shown.map((t) => t.id)) : new Set())

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([transactionsToCsv(useLedger.getState(), shown)], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `ledgerly-transactions-${today}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const header = <HeaderControls><RangePicker key={`${range.start}${range.end}`} value={range} onChange={setRange} /></HeaderControls>
  if (!transactions.length) {
    return (
      <div className="page">
        {header}
        <EmptyState
          icon={<ReceiptText size={22} />} title="No transactions yet"
          action={<><Button variant="primary" onClick={() => openTransaction()}>Add transaction</Button><Button onClick={openImport}>Import a bank file</Button></>}
        >
          Add what you spend and earn by hand, or bring in a CSV, OFX, QFX or QIF file from your bank.
        </EmptyState>
        {rules && <RulesDialog onClose={() => setRules(false)} />}
      </div>
    )
  }
  const outside = matching.length - shown.length
  const filtered = [...query.keys()].some((k) => ['q', 'category', 'account', 'type', 'status', 'tags', 'min', 'max', 'payee', 'from', 'to'].includes(k))
  const showAll = () => setRange({ preset: 'all' })
  return (
    <div className="page tx-page">
      {header}
      <Toolbar
        filters={filters} tags={tags} mobile={mobile} sort={sort} onSort={setSort} shown={shown.length} selecting={selecting}
        onSelecting={(on) => (on ? setSelecting(true) : clear())} onExport={exportCsv} onRules={() => setRules(true)}
      />
      <section className="card tx-card" aria-label="Transactions">
        <div className="tx-strip">
          {selected.length > 0 ? <BulkBar selected={selected} tags={tags} onClear={clear} /> : (
            <>
              {selecting && <Checkbox checked={false} onChange={() => selectAll(true)} label="Select all" />}
              <span className="strong" aria-live="polite">{count(shown.length)}</span>
              <span><span className="text-3">Income</span> <Money value={totals.income} tone="income" className="strong" /></span>
              <span><span className="text-3">Expenses</span> <Money value={totals.expenses} className="strong" /></span>
              <span><span className="text-3">Net</span> <Money value={totals.net} className="strong" /></span>
              {filters.payee && <button type="button" className="tx-tag is-idea" aria-label={`Remove merchant filter ${filters.payee}`} onClick={() => setQuery({ payee: null })}><span className="truncate">{filters.payee}</span><X size={13} aria-hidden /></button>}
              {selecting && <button type="button" className="link" onClick={clear}>Cancel</button>}
            </>
          )}
        </div>
        {!shown.length ? (
          <EmptyState
            icon={<SearchX size={22} />} title={outside ? 'Nothing in this date range' : filtered ? 'No matching transactions' : 'Nothing here yet'}
            action={<>{outside > 0 && <Button variant="primary" onClick={showAll}>Show all time</Button>}{filtered && <Button onClick={clearFilters}>Clear filters</Button>}</>}
          >
            {outside ? `${count(outside)} outside this range ${outside === 1 ? 'matches' : 'match'}.` : 'Try a different search or fewer filters.'}
          </EmptyState>
        ) : mobile
          ? <PhoneList rows={shown} lookup={lookup} account={filters.account} marked={marked} selecting={selecting || selected.length > 0} onSelect={select} />
          : <Table rows={shown} lookup={lookup} account={filters.account} marked={marked} selected={selected.length} sort={sort} onSort={setSort} onSelect={select} onSelectAll={selectAll} />}
      </section>
      {shown.length > 0 && outside > 0 && filtered && (
        <p className="tx-outside">{outside.toLocaleString('en-US')} more {outside === 1 ? 'match' : 'matches'} outside this date range. <button type="button" className="link" onClick={showAll}>Show all time</button></p>
      )}
      {rules && <RulesDialog onClose={() => setRules(false)} />}
    </div>
  )
}

interface ListProps {
  rows: Transaction[]
  lookup: Lookup
  account: string
  marked: ReadonlySet<string>
  onSelect: (id: string, on: boolean, range: boolean) => void
}

const COLUMNS: { key: SortKey | 'tags'; label: string; className?: string }[] = [
  { key: 'date', label: 'Date' }, { key: 'payee', label: 'Merchant' }, { key: 'category', label: 'Category' }, { key: 'account', label: 'Account', className: 'tx-col-account' },
  { key: 'tags', label: 'Tags', className: 'tx-col-tags' }, { key: 'status', label: 'Status', className: 't-center' }, { key: 'amount', label: 'Amount', className: 't-right' },
]

function Table({ rows, lookup, account, marked, selected, sort, onSort, onSelect, onSelectAll }: ListProps & {
  selected: number; sort: Sort; onSort: (sort: Sort) => void; onSelectAll: (on: boolean) => void
}) {
  const rowHeight = useLedger((s) => (s.settings.density === 'compact' ? 42 : 54))
  const { ref, start, end, before, after } = useWindowed<HTMLTableSectionElement>(rows.length, rowHeight)
  return (
    <table className="table tx-table" aria-label="Transactions" aria-rowcount={rows.length + 1} style={{ '--tx-row': `${rowHeight}px` } as CSSProperties}>
      <thead>
        <tr aria-rowindex={1}>
          <th className="tx-check"><Checkbox checked={selected === rows.length} indeterminate={selected > 0} onChange={onSelectAll} hideLabel label="Select all transactions" /></th>
          {COLUMNS.map(({ key, label, className }) => {
            if (key === 'tags') return <th key={key} className={className}>{label}</th>
            const on = sort.key === key
            const Arrow = sort.desc ? ArrowDown : ArrowUp
            return (
              <th key={key} className={`tx-col-${key} ${className ?? ''}`} aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                <button type="button" className="th-sort" onClick={() => onSort({ key, desc: on ? !sort.desc : key === 'date' || key === 'amount' })}>{label}{on && <Arrow size={14} aria-hidden />}</button>
              </th>
            )
          })}
        </tr>
      </thead>
      <tbody ref={ref}>
        {before > 0 && <tr aria-hidden className="tx-space"><td style={{ height: before }} /></tr>}
        {rows.slice(start, end).map((t, i) => (
          <TableRow key={t.id} t={t} index={start + i} lookup={lookup} account={account} selected={marked.has(t.id)} onOpen={open} onSelect={onSelect} onStatus={toggleStatus} />
        ))}
        {after > 0 && <tr aria-hidden className="tx-space"><td style={{ height: after }} /></tr>}
      </tbody>
    </table>
  )
}

const PHONE_ROW = 64

function PhoneList({ rows, lookup, account, marked, selecting, onSelect }: ListProps & { selecting: boolean }) {
  const { ref, start, end, before, after } = useWindowed<HTMLUListElement>(rows.length, PHONE_ROW)
  return (
    <ul ref={ref} className="tx-list" style={{ paddingTop: before, paddingBottom: after }}>
      {rows.slice(start, end).map((t, i) => (
        <ListRow key={t.id} t={t} index={start + i} total={rows.length} lookup={lookup} account={account} selected={marked.has(t.id)} selecting={selecting} onOpen={open} onSelect={onSelect} />
      ))}
    </ul>
  )
}
