import { useLayoutEffect, useRef, useState } from 'react'

const STEP = 8

/**
 * Which fixed-height rows to render. Follows the page scroll, or the nearest [data-scroll] ancestor.
 * Put `ref` on the element that holds the rows, and fill `before` and `after` with empty space.
 */
export function useWindowed<T extends HTMLElement>(count: number, rowHeight: number, overscan = 10) {
  const ref = useRef<T>(null)
  const [range, setRange] = useState({ start: 0, end: 40 })
  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current
      if (!el) return
      const box = el.closest('[data-scroll]')?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
      const top = el.getBoundingClientRect().top
      const start = Math.max(0, Math.floor(((box.top - top) / rowHeight - overscan) / STEP) * STEP)
      const end = Math.max(start + STEP, Math.ceil(((box.bottom - top) / rowHeight + overscan) / STEP) * STEP)
      setRange((r) => (r.start === start && r.end === end ? r : { start, end }))
    }
    let frame = 0
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; measure() }) }
    measure()
    window.addEventListener('scroll', later, true)
    window.addEventListener('resize', later)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', later, true)
      window.removeEventListener('resize', later)
    }
  }, [count, rowHeight, overscan])
  const start = Math.min(range.start, Math.max(0, count - STEP * 4))
  const end = Math.min(count, Math.max(range.end, start + STEP * 4))
  return { ref, start, end, before: start * rowHeight, after: Math.max(0, count - end) * rowHeight }
}
