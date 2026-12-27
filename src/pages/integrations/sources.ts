import { isActive } from '@/app/sync'
import { fmtDate, fromDate, todayISO } from '@/core/dates'
import type { BalanceSnapshot, Connection, LedgerData, SourceAccount, SyncRun } from '@/core/types'
import type { Capability, SourceAccountInfo } from '@/integrations/core'

export const MANUAL = 'manual'

export type Origin = 'manual' | 'imported' | 'synced'
export interface AccountOrigin {
  origin: Origin
  /** The live connection that needs the user, or else the first live one. */
  connection?: Connection
}
type OriginData = Pick<LedgerData, 'accounts' | 'connections' | 'sourceAccounts' | 'importBatches' | 'transactions'>

/** How each account gets its data. A live connection outweighs files, and files outweigh entries made by hand. */
export const accountOrigins = (data: OriginData): Map<string, AccountOrigin> => {
  const live = new Map(data.connections.filter(isActive).map((c) => [c.id, c]))
  const imported = new Set(data.importBatches.filter((b) => b.status !== 'rolled-back').flatMap((b) => b.accountIds))
  // Files read before imports kept a history left only this mark.
  for (const t of data.transactions) if (t.importId || t.batchId) imported.add(t.accountId)
  const feeds = new Map<string, Connection[]>()
  for (const s of data.sourceAccounts) {
    if (!s.accountId) continue
    const c = live.get(s.connectionId)
    if (c) feeds.set(s.accountId, [...(feeds.get(s.accountId) ?? []), c])
    else imported.add(s.accountId)
  }
  return new Map(data.accounts.map((a): [string, AccountOrigin] => {
    const list = feeds.get(a.id)
    if (list) return [a.id, { origin: 'synced', connection: list.find((c) => c.status !== 'connected') ?? list[0] }]
    return [a.id, { origin: imported.has(a.id) && a.kind !== 'asset' ? 'imported' : 'manual' }]
  }))
}

/** 'manual' covers files and figures typed in; anything else is a connection id. */
export const balanceSource = (s: BalanceSnapshot, batches: LedgerData['importBatches']): string =>
  (s.source === 'user' ? undefined : batches.find((b) => b.id === s.batchId)?.connectionId) ?? MANUAL

/** Rows each source added to an account and that are still there. Rows it only confirmed are not counted. */
export const entriesBySource = (data: Pick<LedgerData, 'transactions' | 'activities' | 'importBatches'>, accountId: string) => {
  const batches = new Map(data.importBatches.map((b) => [b.id, b.connectionId]))
  const counts = new Map<string, number>()
  let byHand = 0
  for (const t of [...data.transactions, ...data.activities]) {
    if (t.accountId !== accountId && !('toAccountId' in t && t.toAccountId === accountId)) continue
    const from = t.batchId ? batches.get(t.batchId) ?? MANUAL : 'importId' in t && t.importId ? MANUAL : undefined
    if (from) counts.set(from, (counts.get(from) ?? 0) + 1)
    else byHand++
  }
  return { counts, byHand }
}

export const infoOf = (s: SourceAccount): SourceAccountInfo => ({
  externalId: s.externalId, name: s.name, ...(s.mask ? { mask: s.mask } : {}), ...(s.kind ? { kind: s.kind } : {}), ...(s.currency ? { currency: s.currency } : {}), ...(s.owner ? { owner: s.owner } : {}),
})

const CAPABILITIES: Partial<Record<Capability, string>> = {
  transactions: 'Transactions', pending: 'Pending transactions', balances: 'Balances', holdings: 'Holdings', activities: 'Investment activity', retirement: 'Retirement details', history: 'Past transactions',
}
export const capabilityLabels = (list: ReadonlySet<Capability>) => (Object.keys(CAPABILITIES) as Capability[]).filter((c) => list.has(c)).map((c) => CAPABILITIES[c]!)

/** What went wrong, for a person. Messages of codes not listed here were already written for the user. */
export const plainError = (error: { code: string; message: string }): string => ({
  'needs-login': 'The institution wants you to sign in again. Nothing is lost, and updates continue afterwards.',
  'rate-limited': 'The institution, or the service that connects to it, asked for a pause because there were too many requests. Ledgerly tries again later.',
  network: 'The institution, or the service that connects to it, could not be reached. Check your internet connection, or try again later.',
  'not-ready': 'The institution is still preparing your data. Ledgerly tries again later.',
}[error.code] ?? error.message)

export const when = (at: number, today = todayISO()): string => {
  const d = new Date(at)
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(d)
  return `${fromDate(d) === today ? 'Today' : fmtDate(fromDate(d))}, ${time}`
}

/** Entries left behind by a closed tab stay 'running', so only recent ones count. */
export const runningElsewhere = (runs: SyncRun[], connectionId: string, now: number) =>
  runs.some((r) => r.connectionId === connectionId && r.status === 'running' && now - r.startedAt < 15 * 60_000)
