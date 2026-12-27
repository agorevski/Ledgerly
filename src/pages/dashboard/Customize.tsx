import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react'
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { saveSettings } from '@/app'
import { defaultSettings } from '@/core/store'
import type { WidgetId } from '@/core/types'
import { Button, Dialog, IconButton, Switch, toast } from '@/ui'
import { moveItem, type WidgetPrefs } from './layout'

export const WIDGET_INFO: Record<WidgetId, { name: string; text: string }> = {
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

interface Drag { from: number; to: number; dy: number; height: number }

export function Customize({ widgets, onClose }: { widgets: WidgetPrefs; onClose: () => void }) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [said, setSaid] = useState('')
  const list = useRef<HTMLUListElement>(null)
  const origin = useRef({ y: 0, scroll: 0 })
  const scroller = () => list.current?.closest<HTMLElement>('.dialog-body') ?? null
  const save = (next: WidgetPrefs) => saveSettings({ widgets: next })

  const move = (from: number, to: number) => {
    if (to < 0 || to >= widgets.length || to === from) return
    save(moveItem(widgets, from, to))
    setSaid(`${WIDGET_INFO[widgets[from].id].name} moved to position ${to + 1} of ${widgets.length}`)
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    if (drag) {
      if (e.key === 'Escape') { e.preventDefault(); setDrag(null) }
      return
    }
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: widgets.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    move(i, to)
  }
  const start = (e: PointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) return
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    origin.current = { y: e.clientY, scroll: scroller()?.scrollTop ?? 0 }
    setDrag({ from: i, to: i, dy: 0, height: e.currentTarget.closest('li')!.offsetHeight })
  }
  const track = (e: PointerEvent) => {
    if (!drag) return
    const box = scroller()
    if (box) {
      const r = box.getBoundingClientRect()
      if (e.clientY < r.top + 36) box.scrollTop -= 10
      else if (e.clientY > r.bottom - 36) box.scrollTop += 10
    }
    const raw = e.clientY - origin.current.y + (box?.scrollTop ?? 0) - origin.current.scroll
    const dy = Math.max(-drag.from * drag.height, Math.min((widgets.length - 1 - drag.from) * drag.height, raw))
    setDrag({ ...drag, dy, to: drag.from + Math.round(dy / drag.height) })
  }
  const drop = () => {
    if (!drag) return
    setDrag(null)
    move(drag.from, drag.to)
  }
  const offset = (i: number) => {
    if (!drag) return undefined
    if (i === drag.from) return `translateY(${drag.dy}px)`
    if (i > drag.from && i <= drag.to) return `translateY(${-drag.height}px)`
    if (i < drag.from && i >= drag.to) return `translateY(${drag.height}px)`
    return undefined
  }

  const defaults = defaultSettings().widgets
  const isDefault = widgets.every((w, i) => w.id === defaults[i].id && w.visible === defaults[i].visible)
  const reset = () => {
    save(defaults)
    setSaid('Dashboard reset to default')
    toast({ id: 'dashboard-reset', message: 'Dashboard reset to default', action: { label: 'Undo', onClick: () => save(widgets) } })
  }

  return (
    <Dialog
      open onClose={onClose} title="Customize dashboard" placement="right" size="sm"
      description="Choose what to show. Drag to reorder, or focus a handle and use the arrow keys."
      footer={<><Button variant="ghost" icon={<RotateCcw size={16} aria-hidden />} disabled={isDefault} onClick={reset}>Reset to default</Button><span className="grow" /><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      <ul ref={list} className={`dash-custom ${drag ? 'is-dragging' : ''}`}>
        {widgets.map((w, i) => {
          const { name, text } = WIDGET_INFO[w.id]
          return (
            <li key={w.id} className={drag?.from === i ? 'is-held' : ''} style={{ transform: offset(i) }}>
              <button
                type="button" className="dash-handle" aria-label={`Reorder ${name}, position ${i + 1} of ${widgets.length}`} aria-keyshortcuts="ArrowUp ArrowDown"
                onKeyDown={(e) => onKey(e, i)} onPointerDown={(e) => start(e, i)} onPointerMove={track} onPointerUp={drop} onPointerCancel={() => setDrag(null)}
              ><GripVertical size={17} aria-hidden /></button>
              <span className="grow"><span className="strong">{name}</span><span className="hint truncate">{text}</span></span>
              <span className="dash-arrows">
                <IconButton size="sm" label={`Move ${name} up`} icon={<ArrowUp size={15} />} disabled={i === 0} onClick={() => move(i, i - 1)} />
                <IconButton size="sm" label={`Move ${name} down`} icon={<ArrowDown size={15} />} disabled={i === widgets.length - 1} onClick={() => move(i, i + 1)} />
              </span>
              <Switch hideLabel label={`Show ${name}`} checked={w.visible} onChange={(visible) => save(widgets.map((x) => (x.id === w.id ? { ...x, visible } : x)))} />
            </li>
          )
        })}
      </ul>
      <div className="sr-only" role="status">{said}</div>
    </Dialog>
  )
}
