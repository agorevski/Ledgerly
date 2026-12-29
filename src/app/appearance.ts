import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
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

/** Only these settings, so that changing another one does not re-render the caller. */
export const useAppearanceSettings = () =>
  useLedger(useShallow(({ settings: s }) => ({ theme: s.theme, accent: s.accent, density: s.density })))

export function useAppearance() {
  const ready = useLedger((s) => s.ready)
  const { theme, accent, density } = useAppearanceSettings()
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
