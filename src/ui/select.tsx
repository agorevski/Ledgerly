import { Check, ChevronDown, Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Field, type FieldProps } from './controls'
import { Popover } from './layers'
import { Masked } from './masked'

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  icon?: ReactNode
  /** Second line in the list. */
  description?: ReactNode
  /** Consecutive options with the same group share a heading. */
  group?: string
  /** Extra text matched by search. */
  keywords?: string
  disabled?: boolean
}

export interface SelectProps<T extends string> extends FieldProps {
  value: T | null | undefined
  onChange: (value: T) => void
  options: SelectOption<T>[]
  placeholder?: string
  /** Defaults to on for more than 10 options. */
  searchable?: boolean
  disabled?: boolean
}

export function Select<T extends string>({
  label, hideLabel, hint, error, className, value, onChange, options, placeholder = 'Choose…', searchable = options.length > 10, disabled,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const selected = options.find((o) => o.value === value)
  const name = typeof label === 'string' ? label : 'Options'
  return (
    <Field {...{ label, hideLabel, hint, error, className }}>
      {(a) => (
        <>
          <button
            {...a} ref={anchor} type="button" className="input select" disabled={disabled}
            aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
            aria-label={`${name}: ${selected?.label ?? placeholder}`}
            onClick={() => setOpen((o) => !o)}
            onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}
          >
            {selected?.icon && <span className="input-affix">{selected.icon}</span>}
            <span className={`grow truncate ${selected ? '' : 'text-muted'}`}><Masked>{selected?.label ?? placeholder}</Masked></span>
            <ChevronDown size={16} className="select-chevron" aria-hidden />
          </button>
          <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label={name} role="presentation" width="anchor" className="select-pop">
            <Options id={listId} name={name} options={options} value={value} searchable={searchable} onPick={(v) => { setOpen(false); onChange(v) }} onTab={() => setOpen(false)} />
          </Popover>
        </>
      )}
    </Field>
  )
}

function Options<T extends string>({ id, name, options, value, searchable, onPick, onTab }: {
  id: string; name: string; options: SelectOption<T>[]; value: T | null | undefined; searchable: boolean
  onPick: (v: T) => void; onTab: () => void
}) {
  const [query, setQuery] = useState('')
  const typed = useRef({ text: '', at: 0 })
  const list = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? options.filter((o) => `${o.label} ${o.group ?? ''} ${o.keywords ?? ''}`.toLowerCase().includes(q)) : options
  }, [options, query])
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)))
  const at = Math.min(active, shown.length - 1)
  useEffect(() => {
    list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [at, shown])

  const move = (from: number, dir: 1 | -1) => {
    for (let n = 0, i = from; n < shown.length; n++, i += dir) {
      const j = (i + shown.length) % shown.length
      if (!shown[j].disabled) return setActive(j)
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); move(at + 1, 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(at - 1, -1) }
    else if (e.key === 'Home' && !searchable) { e.preventDefault(); move(0, 1) }
    else if (e.key === 'End' && !searchable) { e.preventDefault(); move(shown.length - 1, -1) }
    else if (e.key === 'Enter' || (e.key === ' ' && !searchable)) {
      e.preventDefault()
      const o = shown[at]
      if (o && !o.disabled) onPick(o.value)
    }
    else if (e.key === 'Tab') { e.preventDefault(); onTab() }
    else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      typed.current = { text: (e.timeStamp - typed.current.at < 600 ? typed.current.text : '') + e.key.toLowerCase(), at: e.timeStamp }
      const i = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text))
      if (i >= 0) setActive(i)
    }
  }
  const activeId = shown[at] ? `${id}-${at}` : undefined
  return (
    <>
      {searchable && (
        <div className="select-search">
          <Search size={16} aria-hidden />
          <input
            data-autofocus role="combobox" aria-label={`Search ${name.toLowerCase()}`} aria-expanded aria-controls={id} aria-activedescendant={activeId}
            autoComplete="off" placeholder="Search" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={onKeyDown}
          />
        </div>
      )}
      <div
        ref={list} id={id} role="listbox" aria-label={name} className="options" tabIndex={searchable ? -1 : 0} data-autofocus={searchable ? undefined : ''}
        aria-activedescendant={searchable ? undefined : activeId} onKeyDown={searchable ? undefined : onKeyDown}
      >
        {shown.map((o, i) => (
          <div key={o.value} role="presentation">
            {o.group && o.group !== shown[i - 1]?.group && <div className="options-group" role="presentation">{o.group}</div>}
            <div
              id={`${id}-${i}`} data-i={i} role="option" aria-selected={o.value === value} aria-disabled={o.disabled}
              className={`option ${i === at ? 'is-active' : ''}`} onPointerMove={() => { if (i !== at && !o.disabled) setActive(i) }}
              onClick={() => { if (!o.disabled) onPick(o.value) }}
            >
              {o.icon}
              <span className="grow truncate"><Masked>{o.label}</Masked>{o.description && <span className="option-desc"><Masked>{o.description}</Masked></span>}</span>
              {o.value === value && <Check size={16} aria-hidden />}
            </div>
          </div>
        ))}
        {!shown.length && <div className="options-none">No matches</div>}
      </div>
    </>
  )
}
