import type { Cents, ISODate } from '@/core/types'
import type { SourceActivity, SourceBalance, SourceBatch, SourceHolding, SourceRetirement, SourceTransaction } from '@/integrations/core'
import type { FileFormat, Inspection } from '@/integrations/formats'
import type { ReviewItem, StatementReview } from '@/integrations/pdf/types'
import type { AccountChoice, Decision, ImportPlan, ItemKind, PlanItem } from '@/integrations/pipeline'

export const FORMAT_LABEL: Record<FileFormat, string> = {
  csv: 'CSV', xlsx: 'Excel', xls: 'Older Excel', ofx: 'OFX', qfx: 'QFX', qif: 'QIF', json: 'JSON', pdf: 'PDF',
}
export const ACCEPT = '.csv,.tsv,.txt,.ofx,.qfx,.qif,.xlsx,.xls,.json,.pdf'

/* Accounts */

/** Files that do not say which account they belong to get a made-up id that a file from another account would share. */
export const isUnnamed = (account: { externalId: string; mask?: string }, inspection?: Pick<Inspection, 'issues'>): boolean =>
  !account.mask && (/^qif:untitled$|:unnumbered(:\d+)?$|(^|:)line-\d+$/.test(account.externalId) || !!inspection?.issues.some((i) => i.code === 'account'))

/**
 * Files rows of an unnamed account under the account the user picked, so that the next unnamed file is asked about again
 * and never compared with another account's rows.
 */
export const nameAccounts = (batch: SourceBatch, choices: Record<string, AccountChoice>, unnamed: ReadonlySet<string>, nameOf: (accountId: string) => string | undefined): { batch: SourceBatch; choices: Record<string, AccountChoice> } => {
  const ids = new Map<string, string>()
  for (const key of unnamed) {
    const c = choices[key]
    const id = c && ('use' in c ? c.use : 'create' in c ? c.create.id : undefined)
    if (id) ids.set(key, `account:${id}`)
  }
  if (!ids.size) return { batch, choices }
  const only = batch.accounts.length === 1 ? batch.accounts[0].externalId : undefined
  const move = <T extends { account?: string }>(list: T[]) => list.map((r) => { const to = ids.get(r.account ?? only ?? ''); return to ? { ...r, account: to } : r })
  const seen = new Set<string>()
  return {
    batch: {
      ...batch, transactions: move(batch.transactions), holdings: move(batch.holdings), activities: move(batch.activities), balances: move(batch.balances), retirement: move(batch.retirement),
      ...(batch.removedAccounts ? { removedAccounts: batch.removedAccounts.map((a) => ids.get(a ?? only ?? '') ?? a) } : {}),
      accounts: batch.accounts.map((a) => { const to = ids.get(a.externalId); return to ? { ...a, externalId: to, name: nameOf(to.slice('account:'.length)) ?? a.name } : a }).filter((a) => !seen.has(a.externalId) && seen.add(a.externalId)),
    },
    choices: Object.fromEntries(Object.entries(choices).map(([k, c]) => [ids.get(k) ?? k, c])),
  }
}

/* Records */

export type SourceRow = SourceTransaction | SourceActivity | SourceHolding | SourceBalance | SourceRetirement
const LISTS = { transaction: 'transactions', activity: 'activities', holding: 'holdings', balance: 'balances', retirement: 'retirement' } as const
export type RowKind = keyof typeof LISTS
export const ROW_KINDS = Object.keys(LISTS) as RowKind[]
export const rowsOf = (batch: SourceBatch, kind: RowKind) => batch[LISTS[kind]] as SourceRow[]
export const sourceRow = (batch: SourceBatch, item: Pick<PlanItem, 'kind' | 'index'>): SourceRow | undefined => (item.kind === 'removal' ? undefined : rowsOf(batch, item.kind)[item.index])
export const statementKey = (r: Pick<ReviewItem, 'kind' | 'index'>) => `${ROW_KINDS.find((k) => LISTS[k] === r.kind)}:${r.index}`

export interface Described { date: ISODate; title: string; detail: string[]; amount?: Cents; /** The source leaves out a value the reader would expect. */ unknown?: string }
/** One row in words. What the source leaves out is named as unknown, never shown as zero. */
export const describe = (kind: ItemKind, row: SourceRow, label: (activity: SourceActivity) => string): Described => {
  if (kind === 'transaction') {
    const t = row as SourceTransaction
    return { date: t.date, title: t.merchant || t.description, amount: t.amount, detail: [t.merchant && t.merchant !== t.description ? t.description : '', t.memo ?? '', t.category ?? '', t.pending ? 'Pending' : '', t.checkNumber ? `Check ${t.checkNumber}` : ''].filter(Boolean) }
  }
  if (kind === 'activity') {
    const a = row as SourceActivity
    const inShares = a.quantity && (a.kind === 'split' || a.kind === 'transfer-in' || a.kind === 'transfer-out')
    return {
      date: a.date, title: [label(a), a.security?.symbol || a.security?.name].filter(Boolean).join(' '),
      detail: [a.quantity ? `${a.quantity} shares${a.price ? ` at ${a.price}` : ''}` : '', a.ratio ? `Ratio ${a.ratio}` : '', a.description].filter(Boolean),
      ...(a.cash !== undefined && !(inShares && !a.cash) ? { amount: a.cash } : inShares || a.kind === 'split' ? {} : { unknown: 'Amount unknown' }),
    }
  }
  if (kind === 'holding') {
    const h = row as SourceHolding
    return {
      date: h.date, title: h.security.symbol || h.security.name,
      detail: [h.security.symbol && h.security.name !== h.security.symbol ? h.security.name : '', h.quantity !== undefined ? `${h.quantity} shares` : h.security.kind === 'cash' ? 'Cash' : 'Shares unknown', h.price ? `at ${h.price}` : '', h.costBasis === undefined && h.security.kind !== 'cash' ? 'Cost unknown' : ''].filter(Boolean),
      ...(h.value !== undefined ? { amount: h.value } : { unknown: 'Value unknown' }),
    }
  }
  if (kind === 'balance') {
    const b = row as SourceBalance
    return { date: b.date, title: { opening: 'Opening balance', closing: 'Closing balance', current: 'Current balance' }[b.role], detail: [], amount: b.balance }
  }
  const r = row as SourceRetirement
  return {
    date: r.asOf, title: 'Retirement plan details',
    detail: [r.vestedRatio ? `${Number((Number(r.vestedRatio) * 100).toFixed(4))}% vested` : 'Vested share unknown', r.matchFormula ? `Match: ${r.matchFormula}` : '', r.vestingSchedule?.length ? `Vesting over ${r.vestingSchedule.length} steps` : ''].filter(Boolean),
    ...(r.vestedBalance !== undefined ? { amount: r.vestedBalance } : { unknown: 'Vested balance unknown' }),
  }
}

/* Statements */

export type Mark = 'ok' | 'skip'
export type Fixes = Record<string, Partial<SourceTransaction & SourceActivity & SourceHolding & SourceBalance>>

export const patchRow = <T extends object>(row: T, fix: object | undefined): T => {
  if (!fix) return row
  const next = { ...row, ...fix } as Record<string, unknown>
  for (const k of Object.keys(fix)) if (next[k] === undefined) delete next[k]
  return next as T
}
/** What the user confirmed counts as certain. The rest keeps its doubt and waits for a decision. Positions never move. */
export const settleStatement = (batch: SourceBatch, marks: Record<string, Mark>, fixes: Fixes): SourceBatch => {
  const settle = <T extends { confidence?: number }>(kind: RowKind, list: T[]) => list.map((row, i): T => {
    const key = `${kind}:${i}`
    const next = patchRow(row, fixes[key])
    if (marks[key] !== 'ok') return next
    const { confidence: _c, ...sure } = next
    return sure as T
  })
  return {
    ...batch, transactions: settle('transaction', batch.transactions), activities: settle('activity', batch.activities), holdings: settle('holding', batch.holdings),
    balances: settle('balance', batch.balances), retirement: settle('retirement', batch.retirement),
  }
}

/** Rows clear enough to confirm together: read from real text without a warning, or from a scan and verified against the printed totals. */
export const isClear = (item: Pick<ReviewItem, 'confidence'>) => item.confidence >= 0.6
/** Every total printed on the statement for this account agrees with the rows. */
export const addsUp = (s: StatementReview) => s.checks.length > 0 && s.checks.every((c) => c.agrees)

/* Decisions */

export type Group = 'review' | 'import' | 'skip' | 'problem'
export const groupOf = (item: PlanItem): Group | null =>
  item.reason === 'ignored-account' ? null : item.action === 'review' ? 'review' : item.action === 'reject' ? 'problem' : item.action === 'duplicate' || item.action === 'match' ? 'skip' : 'import'

export const groupItems = (plan: ImportPlan): Record<Group, PlanItem[]> & { ignored: number } => {
  const out = { review: [] as PlanItem[], import: [] as PlanItem[], skip: [] as PlanItem[], problem: [] as PlanItem[], ignored: 0 }
  for (const i of plan.items) {
    const g = groupOf(i)
    if (g) out[g].push(i)
    else out.ignored++
  }
  return out
}

/** What will happen to a row, given what the user chose. */
export const outcomeOf = (item: PlanItem, d: Decision | undefined): 'import' | 'match' | 'skip' | 'later' | 'problem' => {
  if (item.action === 'reject') return 'problem'
  if (item.reason === 'ignored-account' || d?.do === 'review') return 'later'
  if (d) return d.do === 'match' ? 'match' : d.do === 'skip' ? 'skip' : 'import'
  return item.action === 'review' ? 'later' : item.action === 'duplicate' || item.action === 'match' ? 'skip' : 'import'
}

/** Rows whose effect on cash is not stated need an amount before they can be saved. */
export const needsCash = (plan: ImportPlan, item: PlanItem) =>
  item.kind === 'activity' && (item.reason === 'missing-cash' || item.reason === 'currency')
  || (item.kind === 'activity' && plan.batch.activities[item.index].cash === undefined && !!item.warnings?.some((w) => /does not state the effect on cash/.test(w)))

/** Rows that do not say which way the shares went. A merger or a split cannot be saved without it. */
export const needsDirection = (item: PlanItem): 'no' | 'choose' | 'fixed' => {
  const row = item.draft?.table === 'activities' ? item.draft.row : undefined
  if (item.kind !== 'activity' || !row) return 'no'
  if (item.reason !== 'direction' && !(row.kind === 'merger' && !row.direction && item.reason === 'missing-cash')) return 'no'
  return row.kind === 'merger' || row.kind === 'spin-off' || row.kind === 'split' || row.kind === 'transfer-in' ? 'choose' : 'fixed'
}

/** Each possible transfer once, from the side that comes first. */
export const possibleTransfers = (plan: ImportPlan): PlanItem[] => {
  const seen = new Set<string>()
  return plan.items.filter((i) => {
    if (i.transfer?.state !== 'possible' || i.action !== 'create' || seen.has(i.key)) return false
    if (i.transfer.key) seen.add(i.transfer.key)
    return true
  })
}

/** Whether the column screen has anything for the user to decide. */
export const needsMapping = (i: Inspection): boolean =>
  !!i.mapping && (!i.ready || !!i.mapping.unsure?.length || !!i.table?.unknownActions.length || i.issues.some((x) => x.code === 'more-tables'))

export const dateOrderOf = (locale: string): 'mdy' | 'dmy' => {
  const order = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(2020, 0, 2)).map((p) => p.type)
  return order.indexOf('month') < order.indexOf('day') ? 'mdy' : 'dmy'
}

/** Original values of any shape as label and text. Shown as plain text, never as markup. */
export const originalFields = (value: unknown): [string, string][] => {
  const text = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value.slice(0, 100).map((v, i) => [String(i + 1), text(v)])
  if (typeof value === 'object') return Object.entries(value).filter(([, v]) => text(v) !== '').slice(0, 100).map(([k, v]) => [k, text(v)])
  return [['Text', text(value)]]
}
export const hideDigits = (s: string) => s.replace(/\d/g, '•')
