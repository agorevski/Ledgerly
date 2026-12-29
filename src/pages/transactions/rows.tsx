import { ArrowRight, CircleCheck, CircleDashed, LockKeyhole, MessageSquareText, Repeat, Split, Tag } from 'lucide-react'
import { memo } from 'react'
import { fmtDate, fmtDay } from '@/core/dates'
import type { Transaction, TxStatus } from '@/core/types'
import { AccountIcon, CategoryIcon, Checkbox, IconButton, MerchantAvatar, Money, STATUS_LABEL } from '@/ui'
import { shownAmount, type Lookup } from './filters'
import { TRANSFER_ICON } from './shared'

const GLYPH = { pending: CircleDashed, cleared: CircleCheck, reconciled: LockKeyhole }
const NEXT: Record<TxStatus, string> = { pending: 'mark as cleared', cleared: 'mark as pending', reconciled: 'mark as cleared' }

export interface RowProps {
  t: Transaction
  index: number
  lookup: Lookup
  /** Filtered account, which gives transfers a direction. */
  account: string
  selected: boolean
  onOpen: (id: string) => void
  onSelect: (id: string, on: boolean, range: boolean) => void
}

const describeCategory = (t: Transaction, { categories }: Lookup) => {
  if (t.type === 'transfer') return { icon: TRANSFER_ICON, text: 'Transfer', full: 'Transfer', muted: false }
  if (t.splits?.length) {
    const names = t.splits.map((s) => categories.get(s.categoryId)?.name ?? 'Deleted category')
    return { icon: categories.get(t.splits[0].categoryId), text: `${names[0]} +${names.length - 1}`, full: names.join(', '), muted: false }
  }
  const category = categories.get(t.categoryId ?? '')
  return { icon: category, text: category?.name ?? 'Uncategorised', full: category?.name ?? 'Uncategorised', muted: !category }
}

function Marks({ t }: { t: Transaction }) {
  return (
    <>
      {t.recurringId && <span className="tx-mark" title="Repeats"><Repeat size={14} aria-hidden /><span className="sr-only">Repeats</span></span>}
      {!!t.splits?.length && <span className="tx-mark" title="Split"><Split size={14} aria-hidden /><span className="sr-only">Split</span></span>}
      {t.notes && <span className="tx-mark" title={t.notes}><MessageSquareText size={14} aria-hidden /><span className="sr-only">Has a note</span></span>}
    </>
  )
}

const Amount = ({ t, account }: { t: Transaction; account: string }) => {
  const transfer = t.type === 'transfer'
  return <Money value={shownAmount(t, account)} sign={transfer && !account ? 'never' : 'always'} tone={transfer ? undefined : 'income'} className={transfer ? 'text-2' : ''} />
}

export const TableRow = memo(function TableRow({ t, index, lookup, account, selected, onOpen, onSelect, onStatus }: RowProps & { onStatus: (id: string) => void }) {
  const category = describeCategory(t, lookup)
  const from = lookup.accounts.get(t.accountId)
  const to = lookup.accounts.get(t.toAccountId ?? '')
  const Glyph = GLYPH[t.status]
  return (
    <tr
      aria-rowindex={index + 2} aria-selected={selected} className="tx-row"
      onClick={(e) => { if (!(e.target as Element).closest('button, label, .tx-check')) onOpen(t.id) }}
    >
      <td
        className="tx-check"
        onClick={(e) => {
          if (e.target instanceof HTMLInputElement) return onSelect(t.id, e.target.checked, e.shiftKey)
          e.preventDefault()
          onSelect(t.id, !selected, e.shiftKey)
        }}
      >
        <Checkbox checked={selected} onChange={() => undefined} hideLabel label={`Select ${t.payee}, ${fmtDate(t.date)}`} />
      </td>
      <td className="text-2 num">{fmtDate(t.date)}</td>
      <td>
        <span className="tx-cell">
          <MerchantAvatar name={t.payee} />
          <button type="button" className="tx-name truncate" onClick={() => onOpen(t.id)} title={t.payee}>{t.payee}</button>
          <Marks t={t} />
        </span>
      </td>
      <td>
        <span className="tx-cell" title={category.full}>
          <CategoryIcon category={category.icon} size="sm" /><span className={`truncate ${category.muted ? 'text-3' : 'text-2'}`}>{category.text}</span>
        </span>
      </td>
      <td className="tx-col-account">
        <span className="tx-cell text-2" title={to ? `${from?.name} to ${to.name}` : from?.name}>
          <AccountIcon account={from} size="sm" />
          {to
            ? <><span className="sr-only">{from?.name} to</span><ArrowRight size={14} className="text-3" aria-hidden /><AccountIcon account={to} size="sm" /><span className="truncate">{to.name}</span></>
            : <span className="truncate">{from?.name ?? 'Deleted account'}</span>}
        </span>
      </td>
      <td className="tx-col-tags">
        {t.tags.length > 0 && (
          <span className="tx-cell is-tags" title={t.tags.join(', ')}>
            <span className="tx-tag"><Tag size={12} aria-hidden /><span className="truncate">{t.tags[0]}</span></span>
            {t.tags.length > 1 && <span className="text-3 text-sm">+{t.tags.length - 1}</span>}
          </span>
        )}
      </td>
      <td className="t-center">
        <IconButton size="sm" className={`tx-status is-${t.status}`} label={`${STATUS_LABEL[t.status]}, ${NEXT[t.status]}`} icon={<Glyph size={17} strokeWidth={1.75} aria-hidden />} onClick={() => onStatus(t.id)} />
      </td>
      <td className="t-right strong"><Amount t={t} account={account} /></td>
    </tr>
  )
})

/** Two-line row for phones. While selecting, the whole row is the checkbox. */
export const ListRow = memo(function ListRow({ t, index, lookup, account, selected, selecting, total, onOpen, onSelect }: RowProps & { selecting: boolean; total: number }) {
  const category = describeCategory(t, lookup)
  const from = lookup.accounts.get(t.accountId)
  const to = lookup.accounts.get(t.toAccountId ?? '')
  const content = (
    <>
      <MerchantAvatar name={t.payee} />
      <span className="grow">
        <span className="tx-cell"><span className="truncate strong">{t.payee}</span><Marks t={t} /></span>
        <span className="hint truncate">{to ? `${from?.name} to ${to.name}` : `${category.text} · ${from?.name ?? 'Deleted account'}`}</span>
      </span>
      <span className="tx-end">
        <span className="strong"><Amount t={t} account={account} /></span>
        <span className="hint">{t.status === 'pending' && <><CircleDashed size={12} aria-hidden /><span className="sr-only">Pending, </span></>}{fmtDay(t.date)}</span>
      </span>
    </>
  )
  return (
    <li aria-setsize={total} aria-posinset={index + 1} className={selected ? 'is-selected' : ''}>
      {selecting
        ? <label className="tx-item"><span className="checkbox"><input type="checkbox" checked={selected} onChange={(e) => onSelect(t.id, e.target.checked, false)} /></span>{content}</label>
        : <button type="button" className="tx-item" onClick={() => onOpen(t.id)}>{content}</button>}
    </li>
  )
})
