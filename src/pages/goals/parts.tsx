import { Check, Ellipsis } from 'lucide-react'
import { ProgressRing } from '@/charts'
import type { GoalStatus } from '@/engine'
import { Menu } from '@/ui'
import { goalMenu, type OpenDialog } from './actions'
import { useLedgerData } from './use-ledger-data'

export function GoalMenu({ status: { goal }, open }: { status: GoalStatus; open: OpenDialog }) {
  const { goals } = useLedgerData()
  return (
    <Menu
      label={`Actions for ${goal.name}`} items={goalMenu(goal, goals, open)}
      trigger={<button type="button" className="gl-more" aria-label={`Actions for ${goal.name}`}><Ellipsis size={18} aria-hidden /></button>}
    />
  )
}

export function GoalRing({ status, size }: { status: GoalStatus; size: number }) {
  return (
    <ProgressRing value={status.progress} label={`${status.goal.name} progress`} size={size} color="var(--gl-ring)" trackColor="var(--gl-track)" className="gl-ring">
      {status.state === 'done' ? <Check size={size * 0.42} strokeWidth={2.5} aria-hidden /> : undefined}
    </ProgressRing>
  )
}
