import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { loadSync } from '@/app/sync'
import type { Cents, Connection } from '@/core/types'
import {
  emptyBatch, getProvider, ProviderError, registerProvider,
  type Capability, type IntegrationProvider, type SourceAccountInfo, type SourceBatch, type SourceTransaction,
} from './core'
import { toCents } from './formats/numbers'
import { connectAccounts, heldRows, recordsOf } from './pipeline'
import { balance, checked, now, start, txs } from './pipeline/fixtures'

/*
 * A complete provider for an invented aggregator, "Example Hub". docs/provider-integration-guide.md explains it part by part.
 * Everything between here and the tests is what a real adapter would have in src/integrations/providers/<id>.
 */

/** What the invented service sends. Amounts are text, and money leaving the account is positive. */
interface HubAccount { id: string; label: string; type: string; last4: string; balance: string; balanceDate: string }
interface HubEntry { id: string; accountId: string; day: string; amount: string; text: string; state: 'pending' | 'posted'; was?: string }
interface HubPage { accounts: HubAccount[]; entries: HubEntry[]; deleted: string[]; cursor: string; more: boolean }
interface HubApi {
  /** Opens the sign-in and resolves when the user has finished. */
  signIn(options: { signal?: AbortSignal; connection?: string }): Promise<{ id: string; bank: string; accounts: HubAccount[] }>
  changes(connection: string, cursor: string | undefined, signal?: AbortSignal): Promise<HubPage>
  remove(connection: string): Promise<void>
}
/** The service answers failures with a code, and sometimes a waiting time in seconds. */
class HubFailure extends Error { constructor(readonly code: string, readonly waitSeconds?: number) { super(code) } }

const cents = (value: string): Cents => {
  const c = /^-?\d+(\.\d+)?$/.test(value) ? toCents(value) : null
  if (!c?.exact) throw new Error(`"${value}" is not an amount in whole cents.`)
  return c.cents
}
const KINDS: Record<string, SourceAccountInfo['kind']> = { current: 'checking', savings: 'savings', card: 'credit' }
const accountOf = (a: HubAccount): SourceAccountInfo => ({ externalId: a.id, name: a.label, mask: a.last4, kind: KINDS[a.type], currency: 'USD' })
const transactionOf = (e: HubEntry): SourceTransaction => ({
  account: e.accountId, externalId: e.id, date: e.day, amount: -cents(e.amount) || 0, description: e.text, original: e,
  ...(e.state === 'pending' ? { pending: true } : {}), ...(e.was ? { replaces: e.was } : {}),
})

/** The app shows the message, so it is written here and never copied from the service. */
const translate = (e: unknown, signal?: AbortSignal): ProviderError => {
  if (signal?.aborted) return new ProviderError('cancelled', 'Cancelled.')
  if (!(e instanceof HubFailure)) return new ProviderError('network', 'Example Hub could not be reached.')
  if (e.code === 'SIGN_IN_AGAIN') return new ProviderError('needs-login', 'Your bank needs you to sign in again.')
  if (e.code === 'SLOW_DOWN') return new ProviderError('rate-limited', 'Example Hub asked for a pause.', (e.waitSeconds ?? 60) * 1000)
  return new ProviderError('unknown', 'Example Hub refused the request.')
}

const createExampleProvider = (api: HubApi): IntegrationProvider => {
  const capabilities: ReadonlySet<Capability> = new Set<Capability>(['connect', 'accounts', 'transactions', 'pending', 'balances', 'history', 'incremental'])
  return {
    id: 'example',
    name: 'Example Hub',
    capabilities,
    status: async () => ({ state: 'ready' }),
    async connect({ signal, reconnect } = {}) {
      try {
        const made = await api.signIn({ signal, connection: reconnect?.id })
        return { id: made.id, name: made.bank, accounts: made.accounts.map(accountOf), institution: { name: made.bank, kind: 'bank' } }
      } catch (e) { throw translate(e, signal) }
    },
    async disconnect(connection) {
      try { await api.remove(connection.id) } catch (e) { throw translate(e) }
    },
    async synchronize({ connection, signal }): Promise<SourceBatch> {
      const batch = emptyBatch()
      const accounts = new Map<string, HubAccount>()
      let cursor = connection.checkpoint
      try {
        // Every page is read before anything is returned, so a failure half way changes nothing.
        for (;;) {
          const page = await api.changes(connection.id, cursor, signal)
          for (const a of page.accounts) accounts.set(a.id, a)
          for (const e of page.entries) {
            try { batch.transactions.push(transactionOf(e)) } catch (x) { batch.errors.push({ message: (x as Error).message, original: e }) }
          }
          batch.removed.push(...page.deleted)
          cursor = page.cursor
          if (!page.more) break
        }
      } catch (e) { throw translate(e, signal) }
      for (const a of accounts.values()) {
        batch.accounts.push(accountOf(a))
        batch.balances.push({ account: a.id, date: a.balanceDate, balance: cents(a.balance), role: 'current', original: a })
      }
      batch.checkpoint = cursor
      return batch
    },
  }
}

/* Tests. All data is made up. */

const account = (balance: string, balanceDate: string): HubAccount => ({ id: 'hub-1', label: 'Everyday', type: 'current', last4: '4321', balance, balanceDate })
const entry = (id: string, day: string, amount: string, text: string, more: Partial<HubEntry> = {}): HubEntry => ({ id, accountId: 'hub-1', day, amount, text, state: 'posted', ...more })
const page = (cursor: string, more: Partial<HubPage>): HubPage => ({ accounts: [], entries: [], deleted: [], cursor, more: false, ...more })

/** Pages by the cursor that asks for them. */
let pages: Record<string, HubPage>
let failure: HubFailure | undefined
const removed: string[] = []
const api: HubApi = {
  signIn: async () => ({ id: 'hub-connection', bank: 'Example Bank', accounts: [account('0', '2026-06-01')] }),
  changes: async (_, cursor) => {
    if (failure) throw failure
    return pages[cursor ?? 'start'] ?? page(cursor!, {})
  },
  remove: async (id) => void removed.push(id),
}

const saved = () => now().connections.find((c) => c.id === 'hub-connection')!
const sync = async () => (await loadSync()).engine.sync('hub-connection')
const rows = () => txs().map((t) => [t.date, t.type, t.amount, t.payee, t.status])

beforeEach(async () => {
  failure = undefined
  pages = {
    start: page('page-2', { more: true, entries: [entry('t1', '2026-06-01', '-2500.00', 'EXAMPLE EMPLOYER PAYROLL'), entry('t2', '2026-06-03', '64.10', 'CORNER GROCER')] }),
    'page-2': page('day-1', { accounts: [account('2435.90', '2026-06-05')], entries: [entry('t3', '2026-06-05', '18.50', 'NOODLE BAR', { state: 'pending' }), entry('t4', '2026-06-05', 'n/a', 'BROKEN')] }),
    'day-1': page('day-2', { accounts: [account('2480.50', '2026-06-08')], entries: [entry('t5', '2026-06-06', '19.50', 'NOODLE BAR', { was: 't3' })], deleted: ['t2', 't3'] }),
  }
  // This one line, in src/main.tsx, is what makes a real provider known to the app.
  registerProvider('example', async () => createExampleProvider(api))
  await start({ accounts: [], connections: [] })
  const made = await (await getProvider('example')).connect!({})
  const connection: Connection = { id: made.id, providerId: 'example', name: made.name, status: 'connected', createdAt: 1, schedule: 'daily' }
  await connectAccounts(connection, made.accounts, { 'hub-1': { create: { kind: 'checking' } } }, made.institution)
})

test('a new provider needs only an adapter and its registration', async () => {
  expect(await sync()).toMatchObject({ outcome: 'succeeded' })
  expect(rows()).toEqual([
    ['2026-06-01', 'income', 250_000, 'EXAMPLE EMPLOYER PAYROLL', 'cleared'],
    ['2026-06-03', 'expense', 6_410, 'CORNER GROCER', 'cleared'],
    ['2026-06-05', 'expense', 1_850, 'NOODLE BAR', 'pending'],
  ])
  // The unreadable row is reported and kept, and the first balance is worked back from the one the service states.
  expect(now().importBatches[0].counts).toMatchObject({ rejected: 1 })
  expect(now().accounts[0].openingBalance).toBe(0)
  expect(now().balanceSnapshots.map((b) => b.balance)).toContain(243_590)
  expect(saved()).toMatchObject({ checkpoint: 'day-1', status: 'connected' })
  const [first] = txs()
  expect((await recordsOf(first.id))[0].original).toMatchObject({ id: 't1', amount: '-2500.00' })
  expect(await heldRows()).toEqual([])
  await checked()
})

test('later runs post pending rows, take out withdrawn ones and never add a row twice', async () => {
  await sync()
  const pending = txs().find((t) => t.payee === 'NOODLE BAR')!
  await sync()
  expect(rows()).toEqual([
    ['2026-06-01', 'income', 250_000, 'EXAMPLE EMPLOYER PAYROLL', 'cleared'],
    ['2026-06-06', 'expense', 1_950, 'NOODLE BAR', 'cleared'],
  ])
  expect(txs()[1].id).toBe(pending.id)
  const before = rows()
  await sync()
  expect(rows()).toEqual(before)
  expect(saved().checkpoint).toBe('day-2')
  await checked()
})

test('a failure keeps the position, so nothing is skipped next time', async () => {
  await sync()
  failure = new HubFailure('SIGN_IN_AGAIN')
  expect(await sync()).toMatchObject({ outcome: 'failed', run: { error: { code: 'needs-login' } } })
  expect(saved()).toMatchObject({ checkpoint: 'day-1', status: 'needs-login' })
  failure = undefined
  await sync()
  expect(saved()).toMatchObject({ checkpoint: 'day-2', status: 'connected' })
  expect(balance(now().accounts[0].id, '2026-06-08')).toBe(248_050)
})

test('disconnecting ends the connection at the service', async () => {
  await (await getProvider('example')).disconnect!(saved())
  expect(removed).toEqual(['hub-connection'])
})
