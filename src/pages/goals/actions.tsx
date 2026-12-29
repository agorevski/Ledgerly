import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, Minus, Pencil, Plus, Trash2 } from 'lucide-react'
import { href, navigate, save } from '@/app'
import { put, useLedger } from '@/core/store'
import type { Goal } from '@/core/types'
import { confirm, type MenuItem } from '@/ui'
import type { Mode } from './ContributionDialog'
import { byOrder, deleteGoalChanges, moveGoal, type Contribution } from './logic'

export type GoalDialog = { kind: 'form'; goal?: Goal } | { kind: 'money'; goalId: string; mode: Mode; entry?: Contribution }
export type OpenDialog = (d: GoalDialog) => void

const glyph = { size: 16, strokeWidth: 1.75 }

export const removeGoal = async (goal: Goal) => {
  const ok = await confirm({
    title: `Delete ${goal.name}?`, tone: 'danger', confirmLabel: 'Delete',
    message: 'Its contribution history goes too. Your account balances do not change. To keep the history, archive it instead.',
  })
  if (!ok) return
  if (location.hash.startsWith(href('goals', [goal.id]))) navigate(href('goals'), { replace: true })
  save('Delete goal', deleteGoalChanges(goal.id, useLedger.getState().scenarios), { undo: `${goal.name} deleted` })
}

export const setArchived = (goal: Goal, archived: boolean) => {
  const order = archived ? goal.order : Math.max(-1, ...useLedger.getState().goals.filter((g) => !g.archived).map((g) => g.order)) + 1
  save(archived ? 'Archive goal' : 'Restore goal', [put('goals', { ...goal, archived, order })], { undo: `${goal.name} ${archived ? 'archived' : 'restored'}` })
}

export const goalMenu = (goal: Goal, goals: Goal[], open: OpenDialog): (MenuItem | false)[] => {
  const active = goals.filter((g) => !g.archived).sort(byOrder)
  const at = active.findIndex((g) => g.id === goal.id)
  const move = (step: -1 | 1) => save('Reorder goals', moveGoal(goals, goal.id, step).map((g) => put('goals', g)), { undo: `${goal.name} moved` })
  return [
    !goal.archived && { label: 'Add money', icon: <Plus {...glyph} />, onSelect: () => open({ kind: 'money', goalId: goal.id, mode: 'add' }) },
    !goal.archived && { label: 'Take money out', icon: <Minus {...glyph} />, onSelect: () => open({ kind: 'money', goalId: goal.id, mode: 'withdraw' }) },
    { label: 'Edit', icon: <Pencil {...glyph} />, onSelect: () => open({ kind: 'form', goal }) },
    !goal.archived && active.length > 1 && 'separator',
    !goal.archived && active.length > 1 && { label: 'Move earlier', icon: <ArrowLeft {...glyph} />, disabled: at === 0, onSelect: () => move(-1) },
    !goal.archived && active.length > 1 && { label: 'Move later', icon: <ArrowRight {...glyph} />, disabled: at === active.length - 1, onSelect: () => move(1) },
    'separator',
    goal.archived
      ? { label: 'Restore', icon: <ArchiveRestore {...glyph} />, onSelect: () => setArchived(goal, false) }
      : { label: 'Archive', icon: <Archive {...glyph} />, onSelect: () => setArchived(goal, true) },
    { label: 'Delete', icon: <Trash2 {...glyph} />, tone: 'danger', onSelect: () => void removeGoal(goal) },
  ]
}
