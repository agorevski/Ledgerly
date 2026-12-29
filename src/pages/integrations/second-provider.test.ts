import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'
import { loadSync } from '@/app/sync'
import { emptyData, useLedger } from '@/core/store'
import type { Connection } from '@/core/types'
import { registerProvider } from '@/integrations/core'
import { connectAccounts } from '@/integrations/pipeline'
import { endAtProvider } from './actions'
import { connectWith, saveConnection } from './Connect'
import { createSecondProvider } from './e2e/second-provider'
import { viewOf } from '@/app/providers'

const plaid: Connection = { id: 'bank', providerId: 'plaid', name: 'Bank', status: 'connected', createdAt: 1, schedule: 'daily' }
const saved = (id: string) => useLedger.getState().connections.find((c) => c.id === id)
let hub: ReturnType<typeof createSecondProvider>

beforeEach(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Nothing may be requested.'))))
  hub = createSecondProvider()
  registerProvider('hub', async () => hub.provider)
  await useLedger.getState().replaceAll({ ...emptyData(), connections: [plaid] })
})

test('every step of a connection goes to its own provider', async () => {
  const { engine, providers } = await loadSync()
  expect((await providers()).map((p) => p.id).sort()).toEqual(['hub', 'plaid'])

  const made = await connectWith(hub.provider, {})
  expect(saved('hub-connection')).toMatchObject({ providerId: 'hub', name: 'Hub Bank', schedule: 'manual' })
  await connectAccounts({ ...made.connection, schedule: 'daily' }, made.infos, { 'hub-1': { create: { kind: 'savings' } } }, made.institution)

  // Schedules wait until each provider has been turned on. Plaid is not, and gets no request.
  await engine.runDue()
  expect(hub.calls).toEqual(['connect'])
  hub.state.on = true
  await engine.runDue()
  expect(hub.calls).toEqual(['connect', 'sync hub-connection'])
  expect(useLedger.getState().transactions.map((t) => t.amount)).toEqual([700])

  hub.state.login = true
  expect((await engine.sync('hub-connection')).outcome).toBe('failed')
  expect(saved('hub-connection')).toMatchObject({ status: 'needs-login' })
  await connectWith(hub.provider, { reconnect: saved('hub-connection')! })
  expect(saved('hub-connection')).toMatchObject({ status: 'connected', providerId: 'hub', checkpoint: 'one' })

  await endAtProvider(saved('hub-connection')!)
  expect(hub.calls.slice(-2)).toEqual(['reconnect hub-connection', 'disconnect hub-connection'])
  await expect(endAtProvider(plaid)).rejects.toMatchObject({ code: 'not-configured' })
  expect(hub.calls.at(-1)).toBe('disconnect hub-connection')
  expect(saved('bank')).toEqual(plaid)
  expect(fetch).not.toHaveBeenCalled()
})

test('a provider cannot take over the connection of another, and an unknown one is not mistaken for Plaid', async () => {
  await expect(saveConnection('hub', { id: 'bank', name: 'Bank', accounts: [] })).rejects.toThrow(/Another provider/)
  expect(saved('bank')).toEqual(plaid)
  await expect(endAtProvider({ ...plaid, providerId: 'gone' })).rejects.toMatchObject({ code: 'unsupported' })
})

test('without a set-up of its own, a provider is described by its status', async () => {
  const { setup: _, ...bare } = hub.provider
  expect(await viewOf({ ...bare, status: async () => ({ state: 'ready' }) })).toEqual({ ready: true, badge: { tone: 'positive', label: 'Ready' } })
  expect(await viewOf({ ...bare, status: async () => { throw new Error('Closed today.') } })).toMatchObject({ ready: false, message: 'Closed today.' })
})
