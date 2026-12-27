import { expect } from 'vitest'
import { readCold, snapshot, useLedger } from '@/core/store'
import type { LedgerData } from '@/core/types'
import { validateLedger } from '@/data/export'
import { balanceAt, compareTx } from '@/engine'
import { account, ledger } from '@/engine/fixtures'
import { emptyBatch, type SourceActivity, type SourceBatch, type SourceTransaction } from '@/integrations/core'
import { applyImport, planImport } from './store'
import type { AccountChoice, Decisions, ImportPlan, ImportReport, ImportSource } from './types'

/** Test helpers over the real store and an in-memory IndexedDB. All data is made up. */
export const TODAY = '2026-06-30'
export const at = { today: TODAY }
export const file = (fileName = 'bank.csv'): ImportSource => ({ connectionId: 'manual', kind: 'file', fileName })
export const row = (date: string, amount: number, description: string, more: Partial<SourceTransaction> = {}): SourceTransaction =>
  ({ date, amount, description, original: { date, amount, description }, ...more })
export const act = (date: string, kind: SourceActivity['kind'], more: Partial<SourceActivity> = {}): SourceActivity =>
  ({ date, kind, description: kind, original: { date, kind, ...more }, ...more })
export const batch = (b: Partial<SourceBatch>): SourceBatch => ({ ...emptyBatch(), ...b })
export const rows = (...transactions: SourceTransaction[]) => batch({ transactions })

export const base = (d: Partial<LedgerData> = {}) => ledger({
  accounts: ['chk', 'sav'].map((id) => account({ id, kind: id === 'chk' ? 'checking' : 'savings', openingBalance: 100_000, openingDate: '2026-01-01' }))
    .concat(account({ id: 'card', kind: 'credit', openingBalance: -20_000, openingDate: '2026-01-01' }), account({ id: 'loan', kind: 'loan', openingBalance: -500_000, openingDate: '2026-01-01' }), account({ id: 'inv', kind: 'investment', openingDate: '2026-01-01' })),
  connections: [{ id: 'bank', providerId: 'fake', name: 'Bank', status: 'connected', createdAt: 1, schedule: 'manual' }],
  ...d,
})
export const start = (d: Partial<LedgerData> = {}) => useLedger.getState().replaceAll(base(d), { sourceRecords: [], auditLog: [] })

export const now = () => snapshot()
export const txs = () => [...now().transactions].sort(compareTx)
export const balance = (id: string, date = TODAY) => balanceAt(now(), id, date)
export const into = (id: string, key = ''): Record<string, AccountChoice> => ({ [key]: { use: id } })

/** Every saved ledger must be valid, or a backup of it could not be restored. */
export const checked = async () => {
  await useLedger.getState().load()
  expect(validateLedger(now(), await readCold())).toEqual({ errors: [], warnings: [] })
}
export const save = async (plan: ImportPlan, decisions?: Decisions): Promise<ImportReport> => {
  const r = await applyImport(plan, decisions, at)
  if (r.status !== 'applied') throw new Error(JSON.stringify(r.status === 'changed' ? r.keys : r.missing))
  await checked()
  return r.report
}
export const put = async (b: SourceBatch, choices: Record<string, AccountChoice> = into('chk'), decisions?: Decisions, source = file()) => save(await planImport(b, source, choices, at), decisions)
export const actions = (plan: ImportPlan) => plan.items.map((i) => (i.reason ? `${i.action}:${i.reason}` : i.action))
/** The ledger without its import history and unlinked sources, in a fixed order. */
export const books = (d: LedgerData = now()) => {
  const { importBatches: _b, syncRuns: _s, settings: _t, ...tables } = d
  tables.sourceAccounts = tables.sourceAccounts.filter((s) => s.accountId).map((s) => ({ ...s, lastSeenAt: 0 }))
  return Object.fromEntries(Object.entries(tables).map(([k, list]) => [k, [...(list as { id: string }[])].sort((a, b) => (a.id < b.id ? -1 : 1))]))
}
