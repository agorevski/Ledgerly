import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

const STEPS: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * A radio group of buttons with one tab stop: the arrow keys move to the next usable option and choose it.
 * Spread `group` on the container and `radio(option, index)` on each button.
 */
export function useRovingRadio<T>(value: T, onChange: (value: T) => void, options: readonly { value: T; disabled?: boolean }[]) {
  const current = options.some((o) => o.value === value)
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = STEPS[e.key]
    if (!step) return
    e.preventDefault()
    const usable = options.filter((o) => !o.disabled)
    const next = usable[(usable.findIndex((o) => o.value === value) + step + usable.length) % usable.length]
    if (!next) return
    onChange(next.value)
    e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')[options.indexOf(next)]?.focus()
  }
  return {
    group: { role: 'radiogroup' as const, onKeyDown },
    radio: (o: { value: T; disabled?: boolean }, i: number) => ({
      type: 'button' as const, role: 'radio' as const, 'aria-checked': o.value === value, disabled: o.disabled,
      tabIndex: o.value === value || (!current && i === 0) ? 0 : -1, onClick: () => onChange(o.value),
    }),
  }
}

/**
 * The active row of a list that keeps focus elsewhere (aria-activedescendant). Rows carry `data-i={index}` inside `list`,
 * so that the active one scrolls into view. The arrow keys wrap and skip disabled rows.
 */
export function useListNav(items: readonly object[], initial: number | (() => number) = 0) {
  const list = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(initial)
  const at = Math.min(active, items.length - 1)
  useEffect(() => {
    list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [at, items])

  const move = (from: number, dir: 1 | -1) => {
    for (let n = 0, i = from; n < items.length; n++, i += dir) {
      const j = (i + items.length) % items.length
      if (!(items[j] as { disabled?: boolean }).disabled) return setActive(j)
    }
  }
  /** Handles the arrow keys, and Home and End with `ends`. Returns whether it did. */
  const onKeyDown = (e: KeyboardEvent, ends = false) => {
    const to: [number, 1 | -1] | undefined = e.key === 'ArrowDown' ? [at + 1, 1] : e.key === 'ArrowUp' ? [at - 1, -1]
      : ends && e.key === 'Home' ? [0, 1] : ends && e.key === 'End' ? [items.length - 1, -1] : undefined
    if (!to) return false
    e.preventDefault()
    move(to[0], to[1])
    return true
  }
  return { list, at, setActive, onKeyDown }
}

/** Type-to-find: returns the letters typed in quick succession, lower case, or null for a key that is not a letter. */
export function useTypeahead() {
  const typed = useRef({ text: '', at: 0 })
  return (e: KeyboardEvent): string | null => {
    if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey) return null
    typed.current = { text: (e.timeStamp - typed.current.at < 600 ? typed.current.text : '') + e.key.toLowerCase(), at: e.timeStamp }
    return typed.current.text
  }
}
