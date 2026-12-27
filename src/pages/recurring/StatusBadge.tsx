import type { TxType } from '@/core/types'
import { Badge, type Tone } from '@/ui'
import type { SeriesStatus, StatusKind } from './logic'

const TONES: Record<StatusKind, Tone> = { paused: 'neutral', ended: 'neutral', overdue: 'negative', today: 'warning', soon: 'info', scheduled: 'positive' }

export function StatusBadge({ status, type }: { status: SeriesStatus; type: TxType }) {
  const text = {
    paused: 'Paused', ended: 'Ended', today: type === 'income' ? 'Expected today' : 'Due today', soon: type === 'income' ? 'Expected soon' : 'Due soon', scheduled: 'Active',
    overdue: status.overdue > 1 ? `${status.overdue} overdue` : 'Overdue',
  }[status.kind]
  return <Badge tone={TONES[status.kind]}>{text}</Badge>
}
