import { useMemo, type ReactNode } from 'react'
import { href } from '@/app'
import { monthName } from '@/core/text'
import type { BudgetStatus } from '@/engine'
import { Button, Card, CategoryIcon, EmptyState, Icon, Money, ProgressBar } from '@/ui'
import { go, type Props } from './shared'


const budgetNote = (b: BudgetStatus, current: boolean): ReactNode => {
  const amount = <Money value={b.left} sign="never" precision="whole" />
  if (b.state === 'over') return <span className="text-negative">{amount} over</span>
  if (b.budget.period === 'yearly') return <span className="text-3">{amount} left for the year</span>
  return <span className="text-3">{amount} {current ? 'left' : 'under'}</span>
}
const BAR = { over: 'negative', close: 'warning', 'on-track': 'accent' } as const

export function BudgetWidget({ view }: Props) {
  const { today, month, current, overview: { budgets, total }, lookup: { categories } } = view
  const top = useMemo(() => [...budgets].sort((a, b) => Number(b.state === 'over') - Number(a.state === 'over') || b.used - a.used).slice(0, 5), [budgets])
  if (!budgets.length)
    return (
      <Card className="dash-card" title="Budget" href={href('budgets')}>
        <EmptyState compact icon={<Icon name="piggy-bank" size={20} />} title={current ? 'No budget yet' : `No budget in ${monthName(month, today)}`} action={current && <Button size="sm" onClick={go(href('budgets'))}>Create a budget</Button>}>
          {current && 'Set a limit for a category to see how it is going.'}
        </EmptyState>
      </Card>
    )
  const over = total.left < 0
  return (
    <Card
      className="dash-card" title="Budget" href={href('budgets')}
      aside={<span className={over ? 'text-negative' : ''}><b className={over ? '' : 'dash-strong'}><Money value={total.left} sign="never" precision="whole" /></b> {over ? 'over' : current ? 'left' : 'under budget'}</span>}
    >
      <ProgressBar size="lg" label={current ? 'Budget used this month' : `Budget used in ${monthName(month, today)}`} value={total.limit > 0 ? total.used : over ? 1 : 0} tone={over ? 'negative' : 'accent'} pace={current ? total.elapsed : undefined} />
      <div className="between dash-planned"><span><Money value={total.spent} precision="whole" /> spent</span><span><Money value={total.limit} precision="whole" /> planned</span></div>
      <ul className="dash-list">
        {top.map((b) => (
          <li key={b.budget.id} className="dash-budget">
            <CategoryIcon category={categories.get(b.budget.categoryId)} />
            <div className="grow">
              <div className="between"><span className="truncate">{b.categoryName}</span><span className="dash-note">{budgetNote(b, current)}</span></div>
              <ProgressBar size="sm" label={`${b.categoryName} budget used`} value={b.state === 'over' ? 1 : b.used} tone={BAR[b.state]} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}
