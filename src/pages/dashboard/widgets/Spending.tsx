import { useMemo, useState } from 'react'
import { href, openTransaction } from '@/app'
import { Donut, Legend } from '@/charts'
import { monthStart } from '@/core/dates'
import { money0 as whole } from '@/core/money'
import { monthName } from '@/core/text'
import { byCategory } from '@/engine'
import { Button, Card, EmptyState, Icon } from '@/ui'
import type { Props } from './shared'


export function SpendingWidget({ view }: Props) {
  const { data, today, month, asOf, current, totals } = view
  const [active, setActive] = useState<string | null>(null)
  const items = useMemo(() => {
    const groups = byCategory(data, { from: monthStart(month), to: asOf }).filter((g) => g.amount)
    const colors = new Map(data.categories.map((c) => [c.id, c.color]))
    const top = groups.filter((g) => g.amount > 0).slice(0, groups.length > 6 ? 5 : 6)
    const rest = totals.expenses - top.reduce((s, g) => s + g.amount, 0)
    return [
      ...top.map((g) => ({ key: g.categoryId ?? 'none', label: g.name, value: g.amount, color: (g.categoryId && colors.get(g.categoryId)) || 'var(--text-3)' })),
      ...(rest ? [{ key: 'other', label: rest < 0 ? 'Refunds' : 'Other', value: rest, color: '#7d858c' }] : []),
    ]
  }, [data, month, asOf, totals.expenses])
  return (
    <Card className="dash-card" title="Spending" href={href('reports')}>
      {items.length ? (
        <div className="dash-spending">
          <Donut items={items} label={`Spending in ${monthName(month, today)}`} centerLabel="Total spent" total={totals.expenses} size={200} formatValue={whole} activeKey={active} onActiveChange={setActive} />
          <Legend layout="list" items={items} formatValue={whole} activeKey={active} onActiveChange={setActive} />
        </div>
      ) : (
        <EmptyState compact icon={<Icon name="chart-pie" size={20} />} title={current ? 'No spending yet this month' : `No spending in ${monthName(month, today)}`}
          action={current && data.accounts.length > 0 && <Button size="sm" onClick={() => openTransaction()}>Add transaction</Button>} />
      )}
    </Card>
  )
}
