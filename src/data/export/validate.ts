import { daysInMonth } from '@/core/dates'
import { COLD, TABLES, type ColdData } from '@/core/store'
import { ACTIVITY_KINDS, CONTRIBUTION_SOURCES, type BalanceSnapshot, type ExposureDimension, type LedgerData, type RetirementDetail, type TableName, type Tables } from '@/core/types'

export type Obj = Record<string, unknown>
/** Returns what was expected, or null when the value is fine. */
type Check = (v: unknown) => string | null
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

const str: Check = (v) => (typeof v === 'string' ? null : 'text')
const id: Check = (v) => (typeof v === 'string' && v ? null : 'an id')
const bool: Check = (v) => (typeof v === 'boolean' ? null : 'true or false')
const num: Check = (v) => (typeof v === 'number' && Number.isFinite(v) ? null : 'a number')
const positive: Check = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? null : 'a number of zero or more')
const cents: Check = (v) => (Number.isSafeInteger(v) ? null : 'a whole number of cents')
const month: Check = (v) => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? null : 'a month such as 2026-01')
const date: Check = (v) =>
  typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(v) && Number(v.slice(8)) >= 1 && Number(v.slice(8)) <= daysInMonth(v.slice(0, 7))
    ? null : 'a date such as 2026-01-31'
const oneOf = (...options: (string | number)[]): Check => (v) => (options.includes(v as string) ? null : `one of ${options.join(', ')}`)
const optional = (check: Check): Check => (v) => (v === undefined ? null : check(v))
const list = (check: Check): Check => (v) => {
  if (!Array.isArray(v)) return 'a list'
  for (const [i, x] of v.entries()) {
    const problem = check(x)
    if (problem) return `a list where item ${i + 1} is ${problem}`
  }
  return null
}
const shape = (fields: Record<string, Check>): Check => (v) => {
  if (!isObj(v)) return 'an object'
  for (const [key, check] of Object.entries(fields)) {
    const problem = check(v[key])
    if (problem) return `an object whose "${key}" is ${problem}`
  }
  return null
}

const WEIGHT_TOLERANCE = 0.005
const fraction: Check = (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? null : 'a number from 0 to 1')
/** Published weights are rounded, so their sum may pass 1 by a little. */
const weights: Check = (v) =>
  list(shape({ key: id, weight: fraction }))(v)
  ?? ((v as { weight: number }[]).reduce((s, x) => s + x.weight, 0) > 1 + WEIGHT_TOLERANCE ? 'a list whose weights add up to no more than 1' : null)
const DIMENSIONS: Record<ExposureDimension, Check> = {
  region: optional(weights), country: optional(weights), sector: optional(weights), industry: optional(weights), currency: optional(weights),
  marketCap: optional(weights), style: optional(weights), creditQuality: optional(weights), maturity: optional(weights),
}
/** Shown as a link, so only web addresses are accepted. */
const webAddress: Check = (v) => {
  try { return typeof v === 'string' && /^https?:$/.test(new URL(v).protocol) ? null : 'a web address' } catch { return 'a web address' }
}
const exposure = shape({
  weights: (v) => shape(DIMENSIONS)(v) ?? (Object.keys(v as Obj).every((k) => Object.hasOwn(DIMENSIONS, k)) ? null : `an object with only ${Object.keys(DIMENSIONS).join(', ')}`),
  companies: optional(weights), expenseRatio: optional(fraction), source: oneOf('user', 'reference', 'sample'), asOf: optional(date), sourceUrl: optional(webAddress),
  basis: optional(oneOf('calculated', 'similar-fund')), note: optional(str),
})

const decimal: Check = (v) => (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? null : 'a number written as text, such as "12.5"')
const anything: Check = () => null
const failure = shape({ code: str, message: str })
const location = shape({ file: optional(str), row: optional(num), page: optional(num) })
const assetClass = oneOf('us-stock', 'intl-stock', 'bond', 'crypto', 'cash', 'real-estate', 'other')
const accountKind = oneOf('checking', 'savings', 'cash', 'credit', 'investment', 'loan', 'asset')
const contributionLimit = shape({ year: num, amount: cents })
const txType = oneOf('expense', 'income', 'transfer')
const txClass = oneOf('income', 'expense', 'transfer', 'investment', 'dividend', 'interest', 'tax', 'fee', 'contribution', 'distribution', 'loan-payment')
const textTest = shape({ op: oneOf('contains', 'equals', 'starts', 'merchant'), value: str })
const conditions = shape({
  payee: optional(textTest), description: optional(textTest), amount: optional(shape({ min: optional(cents), max: optional(cents) })), accountIds: optional(list(id)), direction: optional(oneOf('in', 'out')),
})
const SCENARIO: Record<string, Record<string, Check>> = {
  purchase: { price: cents, installments: positive, apr: num },
  car: { price: cents, down: cents, apr: num, termMonths: positive, upkeep: cents },
  'cancel-subscriptions': { recurringIds: list(id) },
  'save-more': { monthly: cents, goalId: optional(id) },
  'extra-debt': { accountId: id, monthly: cents, lumpSum: cents },
  'income-change': { monthly: cents },
  'expense-change': { monthly: cents },
}
const scenarioItem: Check = (v) => {
  const base = shape({ id, enabled: bool, name: str, date, kind: oneOf(...Object.keys(SCENARIO)) })(v)
  return base ?? shape(SCENARIO[(v as { kind: string }).kind])(v)
}

const percentLimit: Check = (v) => (v === null || (typeof v === 'number' && v > 0 && v <= 100) ? null : 'a percentage from 0 to 100, or null')

const SCHEMA: Record<TableName, Record<string, Check>> = {
  accounts: {
    id, name: str, kind: accountKind, institution: str, color: str,
    openingBalance: cents, openingDate: date, apr: optional(num), minPayment: optional(cents), creditLimit: optional(cents), dueDay: optional(num),
    valuations: optional(list(shape({ date, value: cents }))), reconciledThrough: optional(date),
    taxTreatment: optional(oneOf('taxable', 'tax-deferred', 'tax-free')), notes: optional(str), archived: bool, order: num,
    institutionId: optional(id), currency: optional(str), primarySource: optional(id),
  },
  categories: { id, name: str, kind: oneOf('expense', 'income'), icon: str, color: str, archived: optional(bool) },
  transactions: {
    id, date, type: txType, amount: cents, accountId: id, toAccountId: optional(id), payee: str, categoryId: optional(id),
    splits: optional(list(shape({ id, categoryId: id, amount: cents, note: optional(str) }))), tags: list(str), notes: optional(str),
    status: oneOf('pending', 'cleared', 'reconciled'), recurringId: optional(id), importId: optional(str), createdAt: num,
    batchId: optional(id), authorizedDate: optional(date), checkNumber: optional(str),
    classification: optional(txClass),
  },
  recurring: {
    id, name: str, type: txType, amount: cents, accountId: id, toAccountId: optional(id), categoryId: optional(id),
    frequency: oneOf('weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'yearly'), startDate: date, secondDay: optional(num),
    nextDate: date, endDate: optional(date), autopay: bool, isSubscription: bool, paused: bool, notes: optional(str),
  },
  budgets: { id, categoryId: id, amount: cents, period: oneOf('weekly', 'monthly', 'yearly'), rollover: bool, startMonth: month },
  goals: {
    id, name: str, description: optional(str), target: cents, startingAmount: cents, startDate: date, monthly: cents, targetDate: optional(date),
    scene: oneOf('japan', 'lighthouse', 'car', 'laptop', 'home', 'beach', 'graduation', 'mountain'), accountId: optional(id),
    contributions: list(shape({ id, date, amount: cents, note: optional(str) })), isEmergencyFund: optional(bool), archived: bool, order: num,
  },
  holdings: {
    id, accountId: id, symbol: str, name: str, assetClass,
    color: str, prices: list(shape({ date, price: positive })), exposure: optional(exposure),
  },
  reminders: { id, title: str, date, notes: optional(str), done: bool },
  rules: { id, match: str, categoryId: id, when: optional(conditions), classification: optional(txClass), order: optional(num), learned: optional(bool) },
  scenarios: { id, name: str, createdAt: num, items: list(scenarioItem) },
  settings: {
    id: oneOf('settings'), name: str, currency: (v) => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? null : 'a currency code such as USD'),
    locale: (v) => {
      try { return typeof v === 'string' && Intl.getCanonicalLocales(v).length ? null : 'a locale such as en-US' } catch { return 'a locale such as en-US' }
    },
    theme: oneOf('light', 'dark', 'system'), accent: oneOf('green', 'blue', 'purple', 'orange', 'pink', 'graphite'),
    density: oneOf('comfortable', 'compact'), privacy: bool, sidebarCollapsed: bool, weekStart: oneOf(0, 1),
    widgets: list(shape({ id: str, visible: bool })), dismissed: list(str),
    exposureLimits: optional(shape({ company: percentLimit, sector: percentLimit, country: percentLimit })), lastBackupAt: optional(num), onboarded: bool, isSample: bool,
  },
  institutions: { id, name: str, kind: oneOf('bank', 'card', 'brokerage', 'retirement', 'other'), color: optional(str) },
  connections: {
    id, providerId: id, institutionId: optional(id), name: str, status: oneOf('connected', 'needs-login', 'error', 'disconnected'), createdAt: num,
    lastSyncAt: optional(num), lastError: optional(shape({ code: str, message: str, at: num })), checkpoint: optional(str), schedule: oneOf('manual', 'daily', 'twice-daily'),
  },
  sourceAccounts: {
    id, connectionId: id, externalId: str, accountId: optional(id), name: str, mask: optional(str), kind: optional(accountKind), currency: optional(str),
    owner: optional(str), lastSeenAt: num,
  },
  securities: {
    id, symbol: optional(str), cusip: optional(str), isin: optional(str), name: str,
    kind: oneOf('stock', 'etf', 'mutual-fund', 'bond', 'cash', 'crypto', 'option', 'other'), currency: optional(str), assetClass: optional(assetClass),
  },
  activities: {
    id, accountId: id, holdingId: optional(id), date, settlementDate: optional(date),
    kind: oneOf(...ACTIVITY_KINDS),
    quantity: optional(decimal), direction: optional(oneOf('in', 'out')), price: optional(decimal), fee: cents, cash: cents, ratio: optional(decimal), costBasis: optional(cents),
    lots: optional(list(shape({ activityId: id, quantity: decimal }))), method: optional(oneOf('average')),
    contribution: optional(oneOf(...CONTRIBUTION_SOURCES)),
    description: optional(str), batchId: optional(id), createdAt: num,
  },
  balanceSnapshots: {
    id, accountId: id, date, balance: cents, available: optional(cents), currency: optional(str), source: oneOf('statement', 'provider', 'user'), batchId: optional(id),
  },
  retirementDetails: {
    id, accountId: id, asOf: date, origin: oneOf('imported', 'user-estimate'), vestedBalance: optional(cents), vestedRatio: optional(decimal),
    vestingSchedule: optional(list(shape({ years: num, ratio: decimal }))), serviceStart: optional(date), matchFormula: optional(str),
    contributionLimit: optional(contributionLimit), employerStockId: optional(id), batchId: optional(id),
  },
  importBatches: {
    id, createdAt: num, connectionId: id, kind: oneOf('file', 'sync'), fileName: optional(str), fileHash: optional(str), format: optional(str), accountIds: list(id),
    counts: shape({ processed: num, created: num, updated: num, duplicates: num, review: num, rejected: num, removed: num }),
    status: oneOf('applied', 'rolled-back', 'partly-rolled-back'), warnings: list(str),
  },
  importTemplates: { id, name: str, institutionId: optional(id), presetId: optional(str), signature: str, mapping: anything, lastUsedAt: num },
  syncRuns: {
    id, connectionId: id, startedAt: num, finishedAt: optional(num), trigger: oneOf('initial', 'manual', 'scheduled'),
    status: oneOf('running', 'succeeded', 'failed'), attempts: num, batchId: optional(id), error: optional(failure),
  },
  sourceRecords: {
    id, batchId: id, sourceAccountId: optional(id), kind: oneOf('transaction', 'activity', 'balance', 'holding', 'retirement'), externalId: optional(str),
    fingerprint: str, original: anything, location: optional(location),
    outcome: oneOf('created', 'updated', 'matched', 'duplicate', 'review', 'rejected', 'removed'), targetId: optional(id), applied: anything, message: optional(str),
  },
  auditLog: { id, at: num, action: str, batchId: optional(id), detail: anything },
}
const LABEL: Record<TableName, string> = {
  accounts: 'Account', categories: 'Category', transactions: 'Transaction', recurring: 'Recurring payment', budgets: 'Budget', goals: 'Goal',
  holdings: 'Holding', reminders: 'Reminder', rules: 'Rule', scenarios: 'Scenario', settings: 'Settings',
  institutions: 'Institution', connections: 'Connection', sourceAccounts: 'Source account', securities: 'Security', activities: 'Investment activity',
  balanceSnapshots: 'Balance record', retirementDetails: 'Retirement detail', importBatches: 'Import', importTemplates: 'Import template', syncRuns: 'Sync',
  sourceRecords: 'Imported row', auditLog: 'Log entry',
}
export const describe = (table: TableName, row: Obj, index: number) => {
  if (table === 'settings') return LABEL.settings
  const name = [row.payee, row.name, row.title, row.match, row.fileName, row.id].find((v) => typeof v === 'string' && v)
  return `${LABEL[table]} ${index + 1}${name ? ` (${String(name).slice(0, 40)}${table === 'transactions' && typeof row.date === 'string' ? `, ${row.date}` : ''})` : ''}`
}
const article = (noun: string) => `${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}`
const show = (v: unknown) => {
  if (v === undefined) return 'missing'
  const s = JSON.stringify(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

export interface Validation { errors: string[]; warnings: string[] }

const LEGACY_TRADE = shape({ id, holdingId: id, date, kind: oneOf('buy', 'sell'), shares: positive, price: positive, fee: cents, alreadyOwned: optional(bool) })
/** Backups before version 3 kept purchases and sales in a section of their own. */
export const describeTrade = (row: Obj, index: number) => `Trade ${index + 1}${typeof row.id === 'string' && row.id ? ` (${row.id.slice(0, 40)})` : ''}`
export const checkLegacyTrades = (rows: unknown): string[] => {
  if (!Array.isArray(rows)) return ['The "trades" section is damaged.']
  const seen = new Set<unknown>()
  return rows.flatMap((row, i) => {
    const problem = LEGACY_TRADE(row)
    if (problem) return [`${describeTrade(isObj(row) ? row : {}, i)} is not a valid record: it should be ${problem}.`]
    const t = row as Obj
    const twice = seen.has(t.id)
    seen.add(t.id)
    return twice ? [`${describeTrade(t, i)}: the id "${String(t.id)}" is used more than once.`] : []
  })
}

/** Manual imports use a built-in connection that need not be stored. */
const BUILT_IN_CONNECTION = 'manual'

/** Checks every field of every row. Cold tables are checked only when given. */
export const checkRows = (data: unknown, cold?: unknown): string[] => {
  const errors: string[] = []
  if (!isObj(data)) return ['The backup has no data section.']
  const checkRow = (table: TableName, row: unknown, i: number) => {
    if (!isObj(row)) return void errors.push(`${LABEL[table]} ${i + 1} is not a valid record.`)
    for (const [field, check] of Object.entries(SCHEMA[table])) {
      const expected = check(row[field])
      if (expected) errors.push(`${describe(table, row, i)}: "${field}" is ${show(row[field])} but should be ${expected}.`)
    }
  }
  const checkTable = (table: TableName, rows: unknown) => {
    if (!Array.isArray(rows)) return void errors.push(`The "${table}" section is missing or damaged.`)
    const seen = new Set<string>()
    rows.forEach((row, i) => {
      checkRow(table, row, i)
      if (!isObj(row) || typeof row.id !== 'string') return
      if (seen.has(row.id)) errors.push(`${describe(table, row, i)}: the id "${row.id}" is used more than once.`)
      seen.add(row.id)
    })
  }
  for (const table of TABLES) checkTable(table, data[table])
  checkRow('settings', data.settings, 0)
  if (cold !== undefined) for (const table of COLD) checkTable(table, isObj(cold) ? cold[table] : undefined)
  return errors
}

/** Checks every row's fields, then that references resolve and splits add up. */
export const validateLedger = (data: unknown, cold?: unknown): Validation => {
  const errors = checkRows(data, cold)
  const warnings: string[] = []
  // References are only meaningful once every row has the right shape.
  if (errors.length) return { errors, warnings }

  const ledger = data as unknown as LedgerData
  const ids = Object.fromEntries(TABLES.map((t) => [t, new Set(ledger[t].map((r) => r.id))])) as Record<(typeof TABLES)[number], Set<string>>
  const need = (table: (typeof TABLES)[number], ref: string | undefined, where: string, problems = errors) => {
    if (ref !== undefined && !ids[table].has(ref)) problems.push(`${where} refers to ${article(LABEL[table].toLowerCase())} that is not in the backup ("${ref}").`)
  }
  const needConnection = (ref: string | undefined, where: string, problems = errors) => {
    if (ref !== BUILT_IN_CONNECTION) need('connections', ref, where, problems)
  }
  const each = <K extends TableName>(table: K, rows: Tables[K][], check: (row: Tables[K], where: string) => void) =>
    rows.forEach((row, i) => check(row, describe(table, row as unknown as Obj, i)))
  const accountsOf = (where: string, r: { type: string; accountId: string; toAccountId?: string }) => {
    need('accounts', r.accountId, where)
    need('accounts', r.toAccountId, where)
    if (r.type === 'transfer' && !r.toAccountId) errors.push(`${where} is a transfer without a destination account.`)
    if (r.type === 'transfer' && r.toAccountId === r.accountId) errors.push(`${where} is a transfer from an account to itself.`)
  }
  ledger.transactions.forEach((t, i) => {
    const where = describe('transactions', t as unknown as Obj, i)
    accountsOf(where, t)
    need('categories', t.categoryId, where)
    need('recurring', t.recurringId, where, warnings)
    need('importBatches', t.batchId, where, warnings)
    if (!t.splits?.length) return
    for (const s of t.splits) need('categories', s.categoryId, where)
    const total = t.splits.reduce((s, x) => s + x.amount, 0)
    if (total !== t.amount) errors.push(`${where}: the splits add up to ${total / 100} but the amount is ${t.amount / 100}.`)
  })
  ledger.recurring.forEach((r, i) => {
    const where = describe('recurring', r as unknown as Obj, i)
    accountsOf(where, r)
    need('categories', r.categoryId, where)
    if (r.frequency === 'semimonthly' && r.secondDay === undefined) errors.push(`${where} is twice a month but has no second day.`)
  })
  ledger.budgets.forEach((b, i) => need('categories', b.categoryId, describe('budgets', b as unknown as Obj, i)))
  ledger.rules.forEach((r, i) => need('categories', r.categoryId, describe('rules', r as unknown as Obj, i)))
  ledger.holdings.forEach((h, i) => need('accounts', h.accountId, describe('holdings', h as unknown as Obj, i)))
  ledger.goals.forEach((g, i) => need('accounts', g.accountId, describe('goals', g as unknown as Obj, i), warnings))
  ledger.scenarios.forEach((s, i) => {
    const where = describe('scenarios', s as unknown as Obj, i)
    for (const item of s.items) {
      if (item.kind === 'cancel-subscriptions') for (const r of item.recurringIds) need('recurring', r, where, warnings)
      if (item.kind === 'save-more') need('goals', item.goalId, where, warnings)
      if (item.kind === 'extra-debt') need('accounts', item.accountId, where, warnings)
    }
  })
  each('accounts', ledger.accounts, (a, where) => {
    need('institutions', a.institutionId, where, warnings)
    needConnection(a.primarySource, where, warnings)
  })
  each('connections', ledger.connections, (c, where) => need('institutions', c.institutionId, where, warnings))
  each('sourceAccounts', ledger.sourceAccounts, (s, where) => {
    needConnection(s.connectionId, where)
    need('accounts', s.accountId, where, warnings)
  })
  each('activities', ledger.activities, (a, where) => {
    need('accounts', a.accountId, where)
    need('holdings', a.holdingId, where)
    for (const lot of a.lots ?? []) need('activities', lot.activityId, where)
    need('importBatches', a.batchId, where, warnings)
  })
  for (const table of ['balanceSnapshots', 'retirementDetails'] as const) {
    each(table, ledger[table], (r: BalanceSnapshot | RetirementDetail, where) => {
      need('accounts', r.accountId, where, warnings)
      need('importBatches', r.batchId, where, warnings)
    })
  }
  each('retirementDetails', ledger.retirementDetails, (r, where) => need('holdings', r.employerStockId, where))
  each('importBatches', ledger.importBatches, (b, where) => {
    needConnection(b.connectionId, where, warnings)
    for (const a of b.accountIds) need('accounts', a, where, warnings)
  })
  each('importTemplates', ledger.importTemplates, (t, where) => need('institutions', t.institutionId, where, warnings))
  each('syncRuns', ledger.syncRuns, (r, where) => {
    needConnection(r.connectionId, where, warnings)
    need('importBatches', r.batchId, where, warnings)
  })
  if (cold !== undefined) {
    const { sourceRecords, auditLog } = cold as ColdData
    // A record keeps the id of its target after the user deletes that target, so targetId is not checked.
    each('sourceRecords', sourceRecords, (r, where) => {
      need('importBatches', r.batchId, where, warnings)
      need('sourceAccounts', r.sourceAccountId, where, warnings)
    })
    each('auditLog', auditLog, (r, where) => need('importBatches', r.batchId, where, warnings))
  }
  return { errors, warnings }
}
