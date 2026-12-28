import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { pct } from '@/core/money'
import { snapshot, useLedger } from '@/core/store'
import type { Account, AccountKind, Cents, LedgerData } from '@/core/types'
import { Money } from '@/ui'
import './shared.css'

/** Every table as one stable object, for memoised engine calls. */
export const useData = (): LedgerData => useLedger(useShallow(snapshot))

export const KIND_LABEL: Record<AccountKind, string> = {
  checking: 'Checking', savings: 'Savings', cash: 'Cash', credit: 'Credit card', investment: 'Investment', loan: 'Loan', asset: 'Property or other asset',
}
export type GroupId = 'cash' | 'credit' | 'investment' | 'loan' | 'asset'
export const GROUPS: { id: GroupId; label: string; kinds: AccountKind[]; color: string }[] = [
  { id: 'cash', label: 'Cash and savings', kinds: ['checking', 'savings', 'cash'], color: 'var(--accent)' },
  { id: 'investment', label: 'Investments', kinds: ['investment'], color: 'var(--info)' },
  { id: 'asset', label: 'Property and other assets', kinds: ['asset'], color: '#8a6fd1' },
  { id: 'credit', label: 'Credit cards', kinds: ['credit'], color: 'var(--expense)' },
  { id: 'loan', label: 'Loans', kinds: ['loan'], color: '#c9568a' },
]
export const inOrder = (accounts: Account[]) => [...accounts].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** Arrow, amount and percentage. For debts, going up is bad. */
export function Change({ value, ratio, goodWhen = 'up', precision = 'whole', children }: {
  value: Cents; ratio?: number | null; goodWhen?: 'up' | 'down'; precision?: 'whole' | 'cents'; children?: ReactNode
}) {
  const good = value === 0 ? '' : (value > 0) === (goodWhen === 'up') ? 'text-positive' : 'text-negative'
  return (
    <span className="wl-change">
      <span className={good}>
        {value !== 0 && (value > 0 ? <ArrowUpRight size={15} aria-hidden /> : <ArrowDownRight size={15} aria-hidden />)}
        <span className="sr-only">{value > 0 ? 'Up ' : value < 0 ? 'Down ' : ''}</span>
        <Money value={value} sign="never" precision={precision} />{ratio != null && Number.isFinite(ratio) && ` (${pct(Math.abs(ratio), 1)})`}
      </span>
      {children && <span className="text-3">{children}</span>}
    </span>
  )
}

/** Belongs under every chart that has estimated values. */
export function EstimateNote({ color = 'var(--accent)', what = 'values' }: { color?: string; what?: string }) {
  return (
    <p className="hint wl-estimate">
      <span className="lc-swatch lc-swatch-dotted" style={{ '--c': color } as CSSProperties} aria-hidden />
      <span>Dotted: earlier prices are not known, so these {what} use the nearest known price. Add or import a price to replace them.</span>
    </p>
  )
}
/** Value that came into view during a period, shown beside the change it is not part of. */
export function TrackedNote({ value, children }: { value: Cents; children?: ReactNode }) {
  if (!value) return null
  return <span className="hint wl-tracked"><Money value={value} sign="always" precision="whole" /> newly tracked{children ?? '. It was there before, so it is not counted as a change.'}</span>
}

export const COLORS: [string, string][] = [
  ['#3b74d8', 'Blue'], ['#2f8fd0', 'Sky'], ['#1b95a8', 'Teal'], ['#109c6c', 'Green'], ['#6b9440', 'Olive'], ['#b98d14', 'Gold'],
  ['#d67b2a', 'Orange'], ['#d9534f', 'Red'], ['#d4557d', 'Pink'], ['#8a5fd3', 'Purple'], ['#6673d6', 'Indigo'], ['#7d8590', 'Gray'],
]
export function ColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const options = COLORS.some(([c]) => c === value) ? COLORS : [[value, 'Current'] as [string, string], ...COLORS]
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const i = (options.findIndex(([c]) => c === value) + step + options.length) % options.length
    onChange(options[i][0])
    e.currentTarget.querySelectorAll('button')[i]?.focus()
  }
  return (
    <div className="field span">
      <span className="field-label">Color</span>
      <div role="radiogroup" aria-label="Color" className="wl-colors" onKeyDown={onKeyDown}>
        {options.map(([c, name]) => (
          <button key={c} type="button" role="radio" aria-checked={c === value} aria-label={name} tabIndex={c === value ? 0 : -1} style={{ '--c': c } as CSSProperties} onClick={() => onChange(c)} />
        ))}
      </div>
    </div>
  )
}
