import { X } from 'lucide-react'
import { useMemo } from 'react'
import { href, saveSettings } from '@/app'
import { useLedger } from '@/core/store'
import { monthName } from '@/core/text'
import { insights, monthReview, type Insight } from '@/engine'
import { Card, EmptyState, Icon, IconButton, Masked, toast } from '@/ui'
import { useRowFocus, type Props } from './shared'


const TONE = { critical: 'negative', warning: 'warning', positive: 'positive', neutral: 'info' } as const
const INSIGHT_ICON: [string, string][] = [
  ['budget', 'piggy-bank'], ['spike', 'trending-up'], ['review-rise', 'trending-up'], ['spending-down', 'trending-down'], ['savings-rate', 'percent'],
  ['review-saved', 'percent'], ['review-budget', 'piggy-bank'], ['price-rise', 'receipt'], ['large', 'shopping-bag'], ['review-largest', 'shopping-bag'],
  ['low', 'wallet'], ['idle', 'coins'], ['goal', 'target'],
]
const insightIcon = (id: string) => INSIGHT_ICON.find(([k]) => id.startsWith(k))?.[1] ?? 'lightbulb'

export function InsightsWidget({ view }: Props) {
  const { data, today, month, current, overview, outlook } = view
  const [list, keepFocus] = useRowFocus()
  const found = useMemo(
    () => (current ? insights(data, today, { forecast: outlook ?? undefined }) : monthReview(data, month, today, overview.budgets)),
    [data, today, month, current, overview, outlook],
  )
  const dismiss = (n: Insight, index: number) => {
    const dismissed = () => useLedger.getState().settings.dismissed
    saveSettings({ dismissed: [...dismissed(), n.id].slice(-500) })
    toast({ id: 'insight', message: 'Insight dismissed', action: { label: 'Undo', onClick: () => saveSettings({ dismissed: dismissed().filter((id) => id !== n.id) }) } })
    keepFocus(index)
  }
  return (
    <Card className="dash-card" title={current ? 'Insights' : `${monthName(month, today)} in review`} href={href('reports')}>
      {found.length ? (
        <ul className="dash-list dash-insights" ref={list}>
          {found.slice(0, 4).map((n, i) => (
            <li key={n.id}>
              <span className={`tile tile-md tone-${TONE[n.tone]}`} aria-hidden><Icon name={insightIcon(n.id)} size={17} /></span>
              <div className="grow"><a href={n.route}><Masked>{n.title}</Masked></a><p><Masked>{n.body}</Masked></p></div>
              <IconButton size="sm" data-row-action label={`Dismiss: ${n.title}`} icon={<X size={15} />} onClick={() => dismiss(n, i)} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact icon={<Icon name="lightbulb" size={20} />} title={current ? 'Nothing needs your attention' : 'Nothing to review'}>
          {current ? 'Trends, price rises and budget warnings show up here.' : `There are no findings for ${monthName(month, today)}.`}
        </EmptyState>
      )}
    </Card>
  )
}
