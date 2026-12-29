import type { CSSProperties, ComponentPropsWithRef, ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { HIDDEN_AMOUNT, money, money0, moneyK, moneySigned } from '@/core/money'
import { useLedger } from '@/core/store'
import type { Account, AccountKind, Category, Cents } from '@/core/types'
import { Icon } from './icons'
import { BlurredAmount, Masked } from './masked'

export interface CardProps extends Omit<ComponentPropsWithRef<'section'>, 'title'> {
  title?: ReactNode
  /** Turns the title into a link with a chevron, e.g. "#/budgets". */
  href?: string
  /** Right side of the header: a figure, control or badge. */
  aside?: ReactNode
  /** false removes the inner padding, for tables and lists. The header keeps its own. */
  padded?: boolean
}
export function Card({ title, href, aside, padded = true, className = '', children, ...rest }: CardProps) {
  return (
    <section className={`card ${padded ? 'card-pad' : ''} ${className}`} {...rest}>
      {(title || aside) && (
        <header className="card-head">
          {title && <h2 className="card-title">{href ? <a href={href}><Masked>{title}</Masked><ChevronRight size={16} aria-hidden /></a> : <Masked>{title}</Masked>}</h2>}
          {aside && <div className="card-aside"><Masked>{aside}</Masked></div>}
        </header>
      )}
      {children}
    </section>
  )
}

/** Small label over a figure, with an optional line below. */
export function Stat({ label, value, sub, size = 'md', align = 'start' }: {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  align?: 'start' | 'end'
}) {
  return (
    <div className={`stat stat-${align}`}>
      <div className="stat-label">{label}</div>
      <div className={`figure figure-${size}`}><Masked>{value}</Masked></div>
      {sub && <div className="stat-sub"><Masked>{sub}</Masked></div>}
    </div>
  )
}

export type Tone = 'neutral' | 'positive' | 'negative' | 'warning' | 'info' | 'accent'

export function Badge({ tone = 'neutral', icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return <span className={`badge tone-${tone}`}>{icon}<Masked>{children}</Masked></span>
}

export function ProgressBar({ value, label, color, tone, pace, size = 'md', valueText }: {
  /** 0 to 1; anything above fills the bar. */
  value: number
  /** Accessible name. */
  label: string
  color?: string
  tone?: 'positive' | 'negative' | 'warning' | 'accent'
  /** 0 to 1: tick showing how much of the period has passed. */
  pace?: number
  size?: 'sm' | 'md' | 'lg'
  valueText?: string
}) {
  const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0) * 100
  const c = color ?? (tone === 'warning' ? 'var(--expense)' : tone ? `var(--${tone})` : 'var(--accent)')
  return (
    <div
      className={`progress progress-${size}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(clamp(value))} aria-valuetext={valueText} style={{ '--c': c } as CSSProperties}
    >
      <div style={{ width: `${clamp(value)}%` }} />
      {pace !== undefined && <span style={{ left: `${clamp(pace)}%` }} />}
    </div>
  )
}

export function EmptyState({ icon, title, children, action, compact }: {
  icon?: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={`empty ${compact ? 'is-compact' : ''}`}>
      {icon && <div className="empty-icon">{icon}</div>}
      <h3><Masked>{title}</Masked></h3>
      {children && <p><Masked>{children}</Masked></p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  )
}

export const usePrivacy = () => useLedger((s) => s.settings.privacy)

/**
 * The money formatters in core/money read a currency and locale that the store sets globally (configureMoney), so nothing
 * re-renders by itself when they change. Components that format money call this to re-render then.
 */
export const useMoneyConfig = () => useLedger((s) => s.settings.currency + s.settings.locale)

/** Money formatters for sentences, chart axes and aria text. In privacy mode they return a marker that Masked blurs. */
export function useMoneyText() {
  const hidden = usePrivacy()
  useMoneyConfig()
  const wrap = (f: (c: Cents) => string) => (c: Cents) => (hidden ? HIDDEN_AMOUNT : f(c))
  return { money: wrap(money), money0: wrap(money0), moneyK: wrap(moneyK), moneySigned: wrap(moneySigned) }
}

export function Money({ value, tone, sign = 'auto', precision = 'cents', className = '' }: {
  value: Cents
  /** 'auto' colours by sign; 'income' colours only positive amounts, as in the register. */
  tone?: 'auto' | 'income' | 'positive' | 'negative' | 'warning' | 'muted'
  /** 'always' adds +; 'never' drops the minus. */
  sign?: 'auto' | 'always' | 'never'
  precision?: 'cents' | 'whole' | 'compact'
  className?: string
}) {
  const hidden = usePrivacy()
  useMoneyConfig()
  const v = sign === 'never' ? Math.abs(value) : value
  const color =
    tone === 'auto' ? (value > 0 ? 'positive' : value < 0 ? 'negative' : '')
    : tone === 'income' ? (value > 0 ? 'positive' : '')
    : tone ?? ''
  if (hidden) return <BlurredAmount size={precision} className={className} />
  const text = (precision === 'whole' ? money0 : precision === 'compact' ? moneyK : money)(v)
  return <span className={`money ${color ? `text-${color}` : ''} ${className}`}>{sign === 'always' && v > 0 ? '+' : ''}{text}</span>
}

const TILES = [
  '#4b5aa3', '#4a6b94', '#3d7a68', '#6f4e37', '#2f8fc4', '#3b69ae', '#0f7a55', '#8a4b7d',
  '#b5563c', '#3f5468', '#7a5bb0', '#a3672a', '#54733a', '#9b3f55', '#2b7a86', '#5c5f6e',
]
const hash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h ^ (h >>> 15)) >>> 0
}
const merchantColor = (name: string) => TILES[hash(name.trim().toLowerCase()) % TILES.length]
/** "Corner Coffee Cart" gives "Cc", "Amazon" gives "A". */
const monogram = (name: string) => {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const first = (w = '') => [...w][0] ?? ''
  return first(words[0]).toUpperCase() + first(words[1]).toLowerCase() || '?'
}

type TileSize = 'sm' | 'md' | 'lg'

/** Decorative: always show the name next to it. */
export function MerchantAvatar({ name, size = 'md', color }: { name: string; size?: TileSize; color?: string }) {
  return <span aria-hidden className={`tile tile-${size} is-solid`} style={{ '--c': color ?? merchantColor(name) } as CSSProperties}>{monogram(name)}</span>
}

const PX = { sm: 15, md: 17, lg: 20 }

export function CategoryIcon({ category, size = 'md' }: { category?: Pick<Category, 'icon' | 'color'> | null; size?: TileSize }) {
  return (
    <span aria-hidden className={`tile tile-${size} is-tint`} style={{ '--c': category?.color ?? '#7d858c' } as CSSProperties}>
      <Icon name={category?.icon ?? 'circle-help'} size={PX[size]} />
    </span>
  )
}

export const ACCOUNT_KIND_ICON: Record<AccountKind, string> = {
  checking: 'landmark', savings: 'piggy-bank', cash: 'wallet', credit: 'credit-card',
  investment: 'trending-up', loan: 'hand-coins', asset: 'home',
}
export function AccountIcon({ account, size = 'md' }: { account?: Pick<Account, 'institution' | 'color' | 'kind'> | null; size?: TileSize }) {
  const letter = [...(account?.institution.trim() ?? '')][0]
  return (
    <span aria-hidden className={`tile tile-${size} is-solid`} style={{ '--c': account?.color ?? '#7d858c' } as CSSProperties}>
      {letter ? letter.toUpperCase() : <Icon name={account ? ACCOUNT_KIND_ICON[account.kind] : 'circle-help'} size={PX[size]} />}
    </span>
  )
}
