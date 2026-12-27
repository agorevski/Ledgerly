import { useSyncExternalStore } from 'react'
import { todayISO } from '@/core/dates'

const onDayTick = (fn: () => void) => {
  const t = setInterval(fn, 30_000)
  document.addEventListener('visibilitychange', fn)
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', fn) }
}
/** Today's date; updates when the day rolls over while the app is open. */
export const useToday = () => useSyncExternalStore(onDayTick, todayISO)

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      const m = matchMedia(query)
      m.addEventListener('change', fn)
      return () => m.removeEventListener('change', fn)
    },
    () => matchMedia(query).matches,
  )
}
/** Below this width the sidebar is a drawer. Matches the 900px breakpoint in CSS. */
export const useIsMobile = () => useMedia('(max-width: 900px)')
