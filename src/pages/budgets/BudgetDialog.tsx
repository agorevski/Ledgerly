import { useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { addMonthsToMonth, fmtMonth, monthOf, monthRange, todayISO } from '@/core/dates'
import { del, newId, put, useLedger } from '@/core/store'
import type { Budget, Cents, ISOMonth, LedgerData } from '@/core/types'
import { href } from '@/app'
import { Button, CategoryIcon, Dialog, EmptyState, Masked, MoneyInput, Segmented, Select, Switch, toastUndo, useMoneyText } from '@/ui'
import { monthlyAverages, toPeriod } from './logic'

const UNIT = { weekly: 'week', monthly: 'month', yearly: 'year' }

export function BudgetDialog({ item, categoryId: initial, month, data, onClose }: {
  item?: Budget; categoryId?: string; month: ISOMonth; data: LedgerData; onClose: () => void
}) {
  const today = todayISO()
  const { money0 } = useMoneyText()
  const taken = new Set(data.budgets.filter((b) => b.id !== item?.id).map((b) => b.categoryId))
  const options = data.categories.filter((c) => c.kind === 'expense' && (c.id === item?.categoryId || c.id === initial || (!c.archived && !taken.has(c.id))))
  const averages = useMemo(() => monthlyAverages(data, today), [data, today])
  const [categoryId, setCategory] = useState(item?.categoryId ?? initial)
  const [period, setPeriod] = useState<Budget['period']>(item?.period ?? 'monthly')
  const [amount, setAmount] = useState<Cents | null>(item?.amount ?? null)
  const [rollover, setRollover] = useState(item?.rollover ?? false)
  const [startMonth, setStart] = useState(item?.startMonth ?? month)
  const [tried, setTried] = useState(false)

  const usual = averages.byCategory.get(categoryId ?? '')
  const suggested = usual ? toPeriod(usual, period) : 0
  const category = data.categories.find((c) => c.id === categoryId)
  const now = monthOf(today)
  const first = [addMonthsToMonth(now, -23), startMonth, month].sort()[0]
  const months = monthRange(first, addMonthsToMonth(now, 1)).reverse().map((m) => ({ value: m, label: fmtMonth(m) }))
  const errors = {
    category: categoryId ? (taken.has(categoryId) ? 'This category already has a budget that starts later.' : null) : 'Choose a category.',
    amount: amount === null ? 'Enter an amount.' : amount <= 0 ? 'Enter an amount above zero.' : null,
  }
  const save = () => {
    setTried(true)
    if (errors.category || errors.amount) return
    const row: Budget = { id: item?.id ?? newId(), categoryId: categoryId!, amount: amount!, period, rollover, startMonth }
    void useLedger.getState().commit(item ? 'Edit budget' : 'Add budget', [put('budgets', row)]).catch(() => undefined)
    toastUndo(`${category?.name ?? 'Budget'} budget ${item ? 'saved' : 'added'}`)
    onClose()
  }
  const remove = () => {
    void useLedger.getState().commit('Delete budget', [del('budgets', item!.id)]).catch(() => undefined)
    toastUndo(`${category?.name ?? 'Budget'} budget deleted`)
    onClose()
  }
  if (!item && !options.length)
    return <Dialog open onClose={onClose} title="New budget"><EmptyState compact title="Every category has a budget">Edit an existing one, or add a category in Settings.</EmptyState></Dialog>
  return (
    <Dialog
      open onClose={onClose} title={item ? `Edit ${category?.name ?? ''} budget` : 'New budget'} onSubmit={save} closeOnBackdrop={false}
      footer={<>{item && <Button variant="danger-ghost" icon={<Trash2 size={16} />} onClick={remove}>Delete</Button>}<span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{item ? 'Save changes' : 'Add budget'}</Button></>}
    >
      <div className="stack">
        <Select
          label="Category" value={categoryId} onChange={setCategory} placeholder="Choose a category" error={tried || (categoryId && errors.category) ? errors.category : null}
          options={options.map((c) => ({ value: c.id, label: c.name, icon: <CategoryIcon category={c} size="sm" /> }))}
        />
        <Segmented block label="Period" value={period} onChange={setPeriod} options={[{ value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
        <div className="stack-sm">
          <MoneyInput label={`Amount each ${UNIT[period]}`} value={amount} onChange={setAmount} error={tried ? errors.amount : null} />
          {suggested > 0 && (
            <div className="between text-sm"><span className="text-3"><Masked>You usually spend about {money0(suggested)} a {UNIT[period]}.</Masked></span>{amount !== suggested && <Button size="sm" onClick={() => setAmount(suggested)}>Use this</Button>}</div>
          )}
        </div>
        <Switch
          label="Roll over" checked={rollover} onChange={setRollover}
          description={`Carry what is left, or overspent, into the next ${period === 'yearly' ? 'year' : 'month'}.`}
        />
        <Select
          label="Starts" value={startMonth} onChange={setStart} options={months} searchable={false}
          hint={period === 'yearly' ? 'Each budget year begins in this month.' : item ? 'Changes apply to every month from this one on.' : 'Applies from this month on.'}
        />
        {item && <a className="link text-sm" href={href('transactions', [], { category: item.categoryId })} onClick={onClose}>View {category?.name ?? 'category'} transactions</a>}
      </div>
    </Dialog>
  )
}
