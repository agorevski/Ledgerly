import {
  cloneElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject, type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Masked } from './masked'

interface Layer {
  el: HTMLElement
  modal: boolean
  anchor?: Element | null
  close: () => void
  /** Where focus goes when this closes. */
  back: HTMLElement[]
}

/** Open overlays, bottom to top. Only the top one reacts to Escape, Tab and outside clicks. */
const layers: Layer[] = []
export const hasOpenLayer = () => layers.length > 0
export const hasOpenModal = () => layers.some((l) => l.modal)

const FOCUSABLE =
  'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])'
export const focusables = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.tabIndex >= 0 && n.getClientRects().length > 0)

const syncInert = () => {
  const top = layers.map((l) => l.modal).lastIndexOf(true)
  document.getElementById('root')?.toggleAttribute('inert', top >= 0)
  layers.forEach((l, i) => l.el.toggleAttribute('inert', i < top))
  const html = document.documentElement
  // Locking the page hides its scrollbar; body padding of the same width stops the layout from jumping.
  if (top >= 0 && !html.classList.contains('modal-open')) html.style.setProperty('--scrollbar', `${window.innerWidth - html.clientWidth}px`)
  html.classList.toggle('modal-open', top >= 0)
}

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    const top = layers[layers.length - 1]
    if (!top || e.defaultPrevented) return
    if (e.key === 'Escape') {
      e.preventDefault()
      top.close()
    } else if (e.key === 'Tab') {
      const list = focusables(top.el)
      const active = document.activeElement
      if (!list.length) return e.preventDefault()
      const outside = !top.el.contains(active) || active === top.el
      if (e.shiftKey ? outside || active === list[0] : outside || active === list[list.length - 1]) {
        e.preventDefault()
        list[e.shiftKey ? list.length - 1 : 0].focus()
      }
    }
  })
  document.addEventListener(
    'pointerdown',
    (e) => {
      const top = layers[layers.length - 1]
      const target = e.target as Element
      if (!top || top.modal || top.el.contains(target) || top.anchor?.contains(target) || target.closest('.toasts')) return
      top.close()
    },
    true,
  )
}

/** Keeps events in a portal from reaching the React parents of the component that opened it. */
const stop = (e: SyntheticEvent) => e.stopPropagation()
const contain = {
  onClick: stop, onDoubleClick: stop, onSubmit: stop, onChange: stop, onPointerDown: stop, onMouseDown: stop,
  onKeyDown: (e: KeyboardEvent) => { if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation() },
}

/** Registers an overlay, moves focus in, and puts focus back where it was on close. */
function useLayer(ref: RefObject<HTMLElement | null>, opts: { modal: boolean; anchor?: Element | null; close: () => void }) {
  // Read during the first render: an autoFocus child takes focus before effects run.
  // A dialog opened from a menu item outlives that item, so what the menu itself would restore is the next choice.
  const [back] = useState(() => [document.activeElement as HTMLElement, ...(layers.at(-1)?.back ?? [])].filter((n) => n && n !== document.body))
  const initial = useRef<HTMLElement>(null)
  const close = useRef(opts.close)
  useEffect(() => { close.current = opts.close })
  const { modal, anchor } = opts
  useLayoutEffect(() => {
    const el = ref.current!
    const layer: Layer = { el, modal, anchor, close: () => close.current(), back: anchor ? [...back, anchor as HTMLElement] : back }
    layers.push(layer)
    syncInert()
    if (el.contains(document.activeElement)) initial.current = document.activeElement as HTMLElement
    else {
      const target = initial.current ?? el.querySelector<HTMLElement>('[data-autofocus]') ?? (modal ? focusables(el).find((n) => !n.hasAttribute('data-close')) : focusables(el)[0]) ?? el
      target.focus({ preventScroll: true })
    }
    return () => {
      const active = document.activeElement
      const hadFocus = !active || active === document.body || el.contains(active)
      layers.splice(layers.indexOf(layer), 1)
      syncInert()
      if (hadFocus) layer.back.find((n) => n.isConnected)?.focus({ preventScroll: true })
    }
  }, [ref, modal, anchor, back])
}

export interface DialogProps {
  open: boolean
  /** Called for Escape, the close button and a click on the backdrop. */
  onClose: () => void
  /** Accessible name, and the visible heading unless `header` is given. */
  title: string
  description?: ReactNode
  /** Replaces the visible heading, e.g. with a Segmented control. */
  header?: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  placement?: 'center' | 'top' | 'left' | 'right'
  /** Makes the panel a form, so Enter and type="submit" buttons work. */
  onSubmit?: () => void
  /** Turn off to stop a stray backdrop click from discarding a form. Escape still closes. */
  closeOnBackdrop?: boolean
  /** No heading, close button or padding; for custom panels. */
  bare?: boolean
  className?: string
  children?: ReactNode
}

export function Dialog(props: DialogProps) {
  return props.open ? <DialogPanel {...props} /> : null
}

function DialogPanel({
  onClose, title, description, header, footer, size = 'md', placement = 'center', onSubmit,
  closeOnBackdrop = true, bare, className = '', children,
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const id = useId()
  useLayer(ref, { modal: true, close: onClose })
  const inner = bare ? children : (
    <>
      <header className="dialog-head">
        <div className="grow">
          {header ?? <h2 className="dialog-title">{title}</h2>}
          {description && <p id={`${id}d`} className="dialog-desc"><Masked>{description}</Masked></p>}
        </div>
        <button type="button" className="icon-btn" aria-label="Close" data-close onClick={onClose}><CloseGlyph /></button>
      </header>
      <div className="dialog-body">{children}</div>
      {footer && <footer className="dialog-foot">{footer}</footer>}
    </>
  )
  return createPortal(
    <div
      ref={ref} tabIndex={-1} className={`scrim scrim-${placement}`} {...contain}
      onPointerDown={(e) => { e.stopPropagation(); pressed.current = e.target === e.currentTarget }}
      onClick={(e) => {
        e.stopPropagation()
        if (closeOnBackdrop && pressed.current && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog" aria-modal="true" aria-label={title} aria-describedby={description && !bare ? `${id}d` : undefined}
        className={`dialog dialog-${size} ${className}`}
      >
        {onSubmit
          ? <form className="dialog-form" noValidate onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); onSubmit() }}>{inner}</form>
          : inner}
      </div>
    </div>,
    document.body,
  )
}

const CloseGlyph = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
)

export interface PopoverProps {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  /** Accessible name. */
  label: string
  role?: 'dialog' | 'menu' | 'listbox' | 'presentation'
  align?: 'start' | 'end'
  /** Pixels, or 'anchor' to be at least as wide as the anchor. */
  width?: number | 'anchor'
  className?: string
  children: ReactNode
}

/** Floating panel next to an anchor. Flips and clamps to stay on screen. */
export function Popover(props: PopoverProps) {
  return props.open ? <PopoverPanel {...props} /> : null
}

function PopoverPanel({ onClose, anchor, label, role = 'dialog', align = 'start', width, className = '', children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ top: 0, left: 0, opacity: 0 })
  useLayer(ref, { modal: false, anchor: anchor.current, close: onClose })
  useLayoutEffect(() => {
    const el = ref.current!
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      if (!a) return
      const vw = document.documentElement.clientWidth
      const vh = window.innerHeight
      const m = 8
      const minWidth = width === 'anchor' ? a.width : undefined
      const w = Math.min(typeof width === 'number' ? width : Math.max(el.offsetWidth, minWidth ?? 0), vw - m * 2)
      const below = vh - a.bottom - m * 2
      const above = a.top - m * 2
      const up = el.scrollHeight > below && above > below
      const left = Math.max(m, Math.min(align === 'end' ? a.right - w : a.left, vw - w - m))
      setStyle({
        left, minWidth, width: typeof width === 'number' ? w : undefined, maxWidth: vw - m * 2, maxHeight: Math.max(160, up ? above : below),
        ...(up ? { bottom: vh - a.top + 6 } : { top: a.bottom + 6 }),
      })
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor, align, width])
  return createPortal(
    <div
      ref={ref} tabIndex={-1} role={role} aria-label={role === 'presentation' ? undefined : label}
      className={`popover ${className}`} style={style} {...contain}
    >
      {children}
    </div>,
    document.body,
  )
}

type TriggerProps = {
  ref?: RefObject<HTMLElement | null>
  onClick?: () => void
  'aria-haspopup'?: 'dialog' | 'menu' | 'listbox'
  'aria-expanded'?: boolean
}

/** Uncontrolled popover: clones `trigger` (a Button or IconButton) with the needed props. */
export function PopoverTrigger({ trigger, children, ...rest }: Omit<PopoverProps, 'open' | 'onClose' | 'anchor' | 'children' | 'role'> & {
  trigger: ReactElement
  children: ReactNode | ((close: () => void) => ReactNode)
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLElement>(null)
  const close = () => setOpen(false)
  return (
    <>
      {cloneElement(trigger as ReactElement<TriggerProps>, { ref, onClick: () => setOpen((o) => !o), 'aria-haspopup': 'dialog', 'aria-expanded': open })}
      <Popover {...rest} open={open} onClose={close} anchor={ref}>{typeof children === 'function' ? children(close) : children}</Popover>
    </>
  )
}

export type MenuItem =
  | 'separator'
  | {
      label: string
      icon?: ReactNode
      onSelect: () => void
      hint?: string
      tone?: 'danger'
      disabled?: boolean
      /** Defined = a checkable item. */
      checked?: boolean
    }

export function Menu({ trigger, items, label, align = 'end' }: {
  trigger: ReactElement
  items: (MenuItem | false | null | undefined)[]
  label: string
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    const i = nodes.indexOf(document.activeElement as HTMLElement)
    const go = (n: number) => { e.preventDefault(); nodes[(n + nodes.length) % nodes.length]?.focus() }
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') { e.preventDefault(); setOpen(false) }
    else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey) {
      typed.current = { text: (e.timeStamp - typed.current.at < 600 ? typed.current.text : '') + e.key.toLowerCase(), at: e.timeStamp }
      nodes.find((n) => n.textContent?.trim().toLowerCase().startsWith(typed.current.text))?.focus()
    }
  }
  return (
    <>
      {cloneElement(trigger as ReactElement<TriggerProps>, { ref, onClick: () => setOpen((o) => !o), 'aria-haspopup': 'menu', 'aria-expanded': open })}
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} label={label} role="menu" align={align} className="menu">
        <div role="none" onKeyDown={onKeyDown}>
          {items.map((it, i) => {
            if (!it) return null
            if (it === 'separator') return <div key={i} role="separator" className="menu-sep" />
            return (
              <button
                key={i} type="button" className={`menu-item ${it.tone === 'danger' ? 'is-danger' : ''}`} disabled={it.disabled}
                role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked}
                onClick={() => { setOpen(false); it.onSelect() }}
              >
                {it.icon && <span className="menu-icon">{it.icon}</span>}
                <span className="grow"><Masked>{it.label}</Masked></span>
                {it.hint && <kbd>{it.hint}</kbd>}
                {it.checked !== undefined && <span className="menu-check" aria-hidden>{it.checked ? '✓' : ''}</span>}
              </button>
            )
          })}
        </div>
      </Popover>
    </>
  )
}

type HoverProps = {
  onPointerEnter?: (e: React.PointerEvent) => void
  onPointerLeave?: (e: React.PointerEvent) => void
  onPointerDown?: (e: React.PointerEvent) => void
  onFocus?: (e: React.FocusEvent) => void
  onBlur?: (e: React.FocusEvent) => void
  'aria-describedby'?: string
}

/** Hint on hover and keyboard focus. The child must be one element that accepts DOM props. */
export function Tooltip({ label, side = 'bottom', describe = true, disabled, children }: {
  label: ReactNode
  side?: 'bottom' | 'right'
  /** Off when the tooltip only repeats the accessible name. */
  describe?: boolean
  disabled?: boolean
  children: ReactElement
}) {
  const id = useId()
  const [at, setAt] = useState<DOMRect | null>(null)
  const timer = useRef<number>(undefined)
  const child = children as ReactElement<HoverProps>
  const show = (el: Element, wait: number) => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(el.getBoundingClientRect()), wait)
  }
  const hide = () => { clearTimeout(timer.current); setAt(null) }
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!at) return
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setAt(null) }
    const off = () => setAt(null)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', off, true)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('scroll', off, true) }
  }, [at])
  const p = child.props
  return (
    <>
      {cloneElement(child, {
        onPointerEnter: (e) => { p.onPointerEnter?.(e); if (e.pointerType === 'mouse') show(e.currentTarget, 450) },
        onPointerLeave: (e) => { p.onPointerLeave?.(e); hide() },
        onPointerDown: (e) => { p.onPointerDown?.(e); hide() },
        onFocus: (e) => { p.onFocus?.(e); if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 150) },
        onBlur: (e) => { p.onBlur?.(e); hide() },
        ...(describe && at ? { 'aria-describedby': id } : {}),
      })}
      {at && !disabled && createPortal(<Tip id={id} at={at} side={side}><Masked>{label}</Masked></Tip>, document.body)}
    </>
  )
}

function Tip({ id, at, side, children }: { id: string; at: DOMRect; side: 'bottom' | 'right'; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const { offsetWidth: w, offsetHeight: h } = el
    const vw = document.documentElement.clientWidth
    const x = side === 'right' ? at.right + 8 : at.left + at.width / 2 - w / 2
    const y = side === 'right' ? at.top + at.height / 2 - h / 2 : at.bottom + 8 + h > window.innerHeight ? at.top - h - 8 : at.bottom + 8
    el.style.transform = `translate(${Math.round(Math.max(8, Math.min(x, vw - w - 8)))}px, ${Math.round(y)}px)`
  }, [at, side, children])
  return <div ref={ref} id={id} role="tooltip" className="tooltip">{children}</div>
}
