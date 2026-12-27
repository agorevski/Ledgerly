import { registerProvider } from '@/integrations/core'

export type { PlaidEnvironment, PlaidOverview, PlaidProvider, RemoteConnection } from './provider'

/** Makes Plaid available. Its code is loaded only when the provider is first used. */
export const registerPlaid = () => registerProvider('plaid', async () => new (await import('./provider')).PlaidProvider())
