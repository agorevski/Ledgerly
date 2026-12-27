import type { Capability, IntegrationProvider } from './types'

/** Loaders keep a provider's code out of the bundle until it is used. */
const loaders = new Map<string, () => Promise<IntegrationProvider>>()
const loaded = new Map<string, Promise<IntegrationProvider>>()

export const registerProvider = (id: string, load: () => Promise<IntegrationProvider>) => {
  loaders.set(id, load)
  loaded.delete(id)
}
export const providerIds = () => [...loaders.keys()]
export const getProvider = (id: string): Promise<IntegrationProvider> => {
  const hit = loaded.get(id)
  if (hit) return hit
  const load = loaders.get(id)
  if (!load) return Promise.reject(new Error(`Unknown provider: ${id}`))
  const p = load()
  loaded.set(id, p)
  p.catch(() => loaded.delete(id))
  return p
}
export const supports = (provider: IntegrationProvider, capability: Capability) => provider.capabilities.has(capability)
