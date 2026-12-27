import { useEffect, useMemo, useState } from 'react'
import { loadSync } from '@/app/sync'
import type { Connection } from '@/core/types'
import type { IntegrationProvider } from '@/integrations/core'

/** The providers behind these connections. Loads their code when there are any, and contacts nothing. */
export const useProvidersOf = (connections: Connection[]): IntegrationProvider[] => {
  const ids = [...new Set(connections.map((c) => c.providerId))].sort().join('|')
  const [all, setAll] = useState<IntegrationProvider[]>([])
  useEffect(() => {
    let gone = false
    if (ids) loadSync().then((s) => s.providers()).then((list) => { if (!gone) setAll(list) }, () => undefined)
    return () => { gone = true }
  }, [ids])
  return useMemo(() => all.filter((p) => ids.split('|').includes(p.id)), [all, ids])
}
