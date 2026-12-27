import { emptyBatch, ProviderError, type IntegrationProvider, type SourceAccountInfo } from '@/integrations/core'

/** A small invented aggregator, for tests that the screens and the runtime work with a provider they have never heard of. */
export const createSecondProvider = () => {
  const calls: string[] = []
  const state = { on: false, login: false }
  const accounts: SourceAccountInfo[] = [{ externalId: 'hub-1', name: 'Hub savings', kind: 'savings', currency: 'USD' }]
  const provider: IntegrationProvider = {
    id: 'hub',
    name: 'Example Hub',
    capabilities: new Set(['connect', 'accounts', 'transactions', 'balances', 'incremental']),
    wording: { signIn: 'Example Hub asks for your consent.', disconnect: 'Example Hub forgets your consent.' },
    setup: {
      summary: 'Optional. Example Hub reads accounts with your consent.',
      details: [{ title: 'What Example Hub costs', points: ['Three coins for each bank.'] }],
      enabled: () => state.on,
      inspect: async () => state.on
        ? { ready: true, badge: { tone: 'positive', label: 'Hub ready' }, actions: [{ label: 'Leave Example Hub', run: async () => { state.on = false } }], advice: { warning: { title: 'This costs three coins', points: ['Paid at once.'], agree: 'Pay three coins' } } }
        : {
          ready: false, badge: { tone: 'neutral', label: 'Hub off' },
          form: { submit: 'Join', fields: [{ id: 'name', label: 'Hub name' }], run: async ({ name }) => { if (name !== 'me') throw new Error('Example Hub does not know that name.'); state.on = true; return 'Joined Example Hub' } },
        },
    },
    status: async () => ({ state: state.on ? 'ready' : 'not-configured' }),
    async connect({ reconnect } = {}) {
      calls.push(reconnect ? `reconnect ${reconnect.id}` : 'connect')
      state.login = false
      return { id: 'hub-connection', name: 'Hub Bank', accounts, institution: { name: 'Hub Bank', kind: 'bank' } }
    },
    async disconnect(c) { calls.push(`disconnect ${c.id}`) },
    async synchronize({ connection: c }) {
      calls.push(`sync ${c.id}`)
      if (state.login) throw new ProviderError('needs-login', 'Give your consent again.')
      return {
        ...emptyBatch(), accounts, checkpoint: 'one',
        transactions: [{ account: 'hub-1', externalId: 't1', date: '2026-12-01', amount: -700, description: 'Hub shop', original: { id: 't1' } }],
        balances: [{ account: 'hub-1', date: '2026-12-02', balance: 9300, role: 'current', original: {} }],
      }
    },
  }
  return { provider, calls, state }
}
