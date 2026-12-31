import { RotateCcw } from 'lucide-react'
import { saveSettings } from '@/app'
import { defaultSettings } from '@/core/store'
import type { WidgetId } from '@/core/types'
import { Button, Dialog, ReorderList, Switch, toast } from '@/ui'
import type { WidgetPrefs } from './layout'

const WIDGET_INFO: Record<WidgetId, { name: string; text: string }> = {
  'net-worth': { name: 'Net worth', text: 'Everything you own minus what you owe' },
  'month-summary': { name: 'Month summary', text: 'Income, expenses and savings rate' },
  spending: { name: 'Spending', text: 'Where the money went' },
  budget: { name: 'Budget', text: 'Limits closest to running out' },
  'upcoming-bills': { name: 'Upcoming bills', text: 'What is due, with mark as paid' },
  'recent-transactions': { name: 'Recent transactions', text: 'The latest activity' },
  insights: { name: 'Insights', text: 'Things worth a look' },
  goals: { name: 'Savings goals', text: 'Progress towards each goal' },
  accounts: { name: 'Accounts', text: 'Balance of each account' },
  'cash-flow': { name: 'Cash flow', text: 'Cash over the next three months' },
  investments: { name: 'Investments', text: 'Portfolio value and top holdings' },
}

export function Customize({ widgets, onClose }: { widgets: WidgetPrefs; onClose: () => void }) {
  const save = (next: WidgetPrefs) => saveSettings({ widgets: next })
  const defaults = defaultSettings().widgets
  const isDefault = widgets.every((w, i) => w.id === defaults[i].id && w.visible === defaults[i].visible)
  const reset = () => {
    save(defaults)
    toast({ id: 'dashboard-reset', message: 'Dashboard reset to default', action: { label: 'Undo', onClick: () => save(widgets) } })
  }

  return (
    <Dialog
      open onClose={onClose} title="Customize dashboard" placement="right" size="sm"
      description="Choose what to show. Drag to reorder, or focus a handle and use the arrow keys."
      footer={<><Button variant="ghost" icon={<RotateCcw size={16} aria-hidden />} disabled={isDefault} onClick={reset}>Reset to default</Button><span className="grow" /><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      <ReorderList items={widgets} onChange={save} nameOf={(w) => WIDGET_INFO[w.id].name} textOf={(w) => WIDGET_INFO[w.id].text}>
        {(w) => <Switch hideLabel label={`Show ${WIDGET_INFO[w.id].name}`} checked={w.visible} onChange={(visible) => save(widgets.map((x) => (x.id === w.id ? { ...x, visible } : x)))} />}
      </ReorderList>
    </Dialog>
  )
}
