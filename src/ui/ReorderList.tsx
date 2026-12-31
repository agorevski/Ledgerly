import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { IconButton } from './controls'
import { moveItem } from './reorder'

interface Drag { from: number; to: number; dy: number; height: number }

/** A list to put in order by dragging, with the arrow keys on a handle, or with buttons. Rows have one fixed height. */
export function ReorderList<T extends { id: string }>({ items, onChange, nameOf, textOf, children }: {
  items: readonly T[]
  onChange: (items: T[]) => void
  nameOf: (item: T) => string
  textOf?: (item: T) => string
  /** Controls at the end of each row. */
  children?: (item: T) => ReactNode
}) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [said, setSaid] = useState('')
  const list = useRef<HTMLUListElement>(null)
  const origin = useRef({ y: 0, scroll: 0 })
  const scroller = () => list.current?.closest<HTMLElement>('.dialog-body') ?? null

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || to === from) return
    onChange(moveItem(items, from, to))
    setSaid(`${nameOf(items[from])} moved to position ${to + 1} of ${items.length}`)
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    if (drag) {
      if (e.key === 'Escape') { e.preventDefault(); setDrag(null) }
      return
    }
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: items.length - 1 }[e.key]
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
    const dy = Math.max(-drag.from * drag.height, Math.min((items.length - 1 - drag.from) * drag.height, raw))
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

  return (
    <>
      <ul ref={list} className={`reorder ${textOf ? '' : 'is-compact'} ${drag ? 'is-dragging' : ''}`}>
        {items.map((item, i) => {
          const name = nameOf(item)
          return (
            <li key={item.id} className={drag?.from === i ? 'is-held' : ''} style={{ transform: offset(i) }}>
              <button
                type="button" className="reorder-handle" aria-label={`Reorder ${name}, position ${i + 1} of ${items.length}`} aria-keyshortcuts="ArrowUp ArrowDown"
                onKeyDown={(e) => onKey(e, i)} onPointerDown={(e) => start(e, i)} onPointerMove={track} onPointerUp={drop} onPointerCancel={() => setDrag(null)}
              ><GripVertical size={17} aria-hidden /></button>
              <span className="grow"><span className="strong">{name}</span>{textOf && <span className="hint truncate">{textOf(item)}</span>}</span>
              <span className="reorder-arrows">
                <IconButton size="sm" label={`Move ${name} up`} icon={<ArrowUp size={15} />} disabled={i === 0} onClick={() => move(i, i - 1)} />
                <IconButton size="sm" label={`Move ${name} down`} icon={<ArrowDown size={15} />} disabled={i === items.length - 1} onClick={() => move(i, i + 1)} />
              </span>
              {children?.(item)}
            </li>
          )
        })}
      </ul>
      <div className="sr-only" role="status">{said}</div>
    </>
  )
}
