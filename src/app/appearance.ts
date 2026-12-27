import { useEffect } from 'react'
import { useLedger } from '@/core/store'
import type { Settings } from '@/core/types'
import { useMedia } from './hooks'

/** Mirrors the settings that index.html applies before the first paint. Keep the key in step with it. */
const KEY = 'ledgerly:appearance'

export const useResolvedTheme = (): 'light' | 'dark' => {
  const theme = useLedger((s) => s.settings.theme)
  const dark = useMedia('(prefers-color-scheme: dark)')
  return theme === 'system' ? (dark ? 'dark' : 'light') : theme
}

export function useAppearance() {
  const ready = useLedger((s) => s.ready)
  const { theme, accent, density } = useLedger((s) => s.settings)
  const resolved = useResolvedTheme()
  useEffect(() => {
    if (!ready) return
    const root = document.documentElement
    root.dataset.theme = resolved
    root.dataset.accent = accent
    root.dataset.density = density
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', resolved === 'dark' ? '#15181b' : '#f7f5f1')
    try { localStorage.setItem(KEY, JSON.stringify({ theme, accent, density })) } catch { /* storage may be blocked */ }
  }, [ready, theme, resolved, accent, density])
}

/** Failures already show in the sidebar and as a toast. */
export const saveSettings = (patch: Partial<Settings>) => void useLedger.getState().updateSettings(patch).catch(() => undefined)
