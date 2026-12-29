import { useMemo } from 'react'
import { href } from '@/app'
import { GoalScene, ProgressRing } from '@/charts'
import { fmtDate } from '@/core/dates'
import { goalStatus } from '@/engine'
import { Button, Card, EmptyState, Icon, Money } from '@/ui'
import { asOfNote, go, type Props } from './shared'


export function GoalsWidget({ view }: Props) {
  const { data, asOf, current } = view
  const goals = useMemo(
    () => data.goals.filter((g) => !g.archived && (current || g.startDate <= asOf)).sort((a, b) => a.order - b.order).map((g) => goalStatus(g, asOf)),
    [data, asOf, current],
  )
  return (
    <Card className="dash-card" title="Savings goals" href={href('goals')} aside={goals.length > 0 && asOfNote(view)}>
      {goals.length ? (
        <>
          <ul className="dash-list dash-goals">
            {goals.slice(0, 5).map(({ goal: g, saved, progress }) => (
              <li key={g.id}>
                <a className="dash-row" href={href('goals')}>
                  <span className="dash-thumb"><GoalScene scene={g.scene} /></span>
                  <span className="grow"><span className="dash-name">{g.name}</span><span className="hint"><Money value={saved} precision="compact" /> of <Money value={g.target} precision="compact" /></span></span>
                  <ProgressRing value={progress} label={`${g.name} progress`} size={38} />
                </a>
              </li>
            ))}
          </ul>
          {goals.length > 5 && <a className="dash-more" href={href('goals')}>{goals.length - 5} more</a>}
        </>
      ) : (
        <EmptyState compact icon={<Icon name="target" size={20} />} title={current ? 'No goals yet' : `No goals by ${fmtDate(asOf)}`} action={current && <Button size="sm" onClick={go(href('goals'))}>Create a goal</Button>}>
          {current && 'Save towards a trip, a car or a cushion.'}
        </EmptyState>
      )}
    </Card>
  )
}
