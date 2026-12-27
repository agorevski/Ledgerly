import { useCallback, useEffect, useRef, useState } from 'react'
import { isActive, loadSync } from '@/app/sync'
import { useLedger } from '@/core/store'
import type { IntegrationProvider, SetupView } from '@/integrations/core'
import { messageOf } from './actions'

/** `view` is missing while the provider is being asked for the first time. */
export interface Source { provider: IntegrationProvider; view?: SetupView }

/** Whether the user turned a provider on. One without a set-up needs no turning on. */
export const isEnabled = (p: IntegrationProvider) => p.setup?.enabled() ?? true

export const viewOf = async (provider: IntegrationProvider): Promise<SetupView> => {
  const hasConnections = useLedger.getState().connections.some((c) => c.providerId === provider.id && isActive(c))
  try {
    if (provider.setup) return await provider.setup.inspect({ hasConnections })
    const { state, message } = await provider.status()
    return { ready: state === 'ready', badge: state === 'ready' ? { tone: 'positive', label: 'Ready' } : { tone: 'warning', label: 'Not available' }, ...(message ? { message } : {}) }
  } catch (e) {
    return { ready: false, badge: { tone: 'warning', label: 'Not available' }, message: messageOf(e) }
  }
}

/** Every provider that can connect to institutions, and how it is doing. The caller asks for the first check. */
export const useProviders = () => {
  const [sources, setSources] = useState<Source[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const turn = useRef(0)
  const check = useCallback(async () => {
    const mine = ++turn.current
    try {
      const list = await (await loadSync()).providers()
      if (mine !== turn.current) return
      setError(null)
      setSources((before) => list.map((provider) => ({ provider, view: before?.find((s) => s.provider === provider)?.view })))
      await Promise.all(list.map(async (provider) => {
        const view = await viewOf(provider)
        // A later check may have finished first.
        if (mine === turn.current) setSources((now) => now?.map((s) => (s.provider === provider ? { provider, view } : s)) ?? null)
      }))
    } catch (e) { setError(messageOf(e)) }
  }, [])
  useEffect(() => {
    // Set-up can happen in another window, so look again when the user comes back from it.
    const onFocus = () => void check()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [check])
  return { sources, error, check }
}
