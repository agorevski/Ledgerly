import { daysInMonth } from './dates'
import { retirementProblem } from './retirement'
import {
  ACCENTS, ACCOUNT_KINDS, ACTIVITY_KINDS, ASSET_CLASSES, CONTRIBUTION_SOURCES, EXPOSURE_DIMENSIONS, FREQUENCIES, GOAL_SCENES, MENU_IDS, SECURITY_KINDS,
  TAX_TREATMENTS, TX_CLASSES, TX_STATUSES, TX_TYPES, WEIGHT_SLACK, type ExposureDimension, type TableName, type Tables,
} from './types'

/*
 * What a valid row of each table looks like. Restoring a backup checks every row with these, and the store checks every
 * row it writes, so a row that would not restore is never saved.
 */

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
const oneOf = (...options: readonly (string | number)[]): Check => (v) => (options.includes(v as string) ? null : `one of ${options.join(', ')}`)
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

const fraction: Check = (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? null : 'a number from 0 to 1')
/** Published weights are rounded, so their sum may pass 1 by a little. */
const weights: Check = (v) =>
  list(shape({ key: id, weight: fraction }))(v)
  ?? ((v as { weight: number }[]).reduce((s, x) => s + x.weight, 0) > 1 + WEIGHT_SLACK ? 'a list whose weights add up to no more than 1' : null)
const DIMENSIONS = Object.fromEntries(EXPOSURE_DIMENSIONS.map((d) => [d, optional(weights)])) as Record<ExposureDimension, Check>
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
const assetClass = oneOf(...ASSET_CLASSES)
const accountKind = oneOf(...ACCOUNT_KINDS)
const contributionLimit = shape({ year: num, amount: cents })
const txType = oneOf(...TX_TYPES)
const txClass = oneOf(...TX_CLASSES)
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
const age: Check = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 120 ? null : 'an age from 0 to 120'
const eventFields = shape({ name: str, start: age, end: age, amount: cents })
const retirementPlan = shape({
  id, name: id,
  year: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1900 && v <= 9999 ? null : 'a calendar year',
  assumptions: (v) => isObj(v) ? retirementProblem(v) : 'an object of retirement assumptions',
  events: list((v) => {
    const problem = eventFields(v)
    if (problem) return problem
    const { start, end } = v as { start: number; end: number }
    return start > end ? 'an event ending at or after its start' : null
  }),
  returns: (v) => Array.isArray(v) && v.length <= 500 && v.every((r) => typeof r === 'number' && r >= -100 && r <= 1000)
    ? null : 'up to 500 annual returns from -100 to 1000 percent',
})

const menu = shape({ order: list(str), closed: list(str), pinned: list(str) })

const SCHEMA: Record<TableName, Record<string, Check>> = {
  accounts: {
    id, name: str, kind: accountKind, institution: str, color: str,
    openingBalance: cents, openingDate: date, apr: optional(num), minPayment: optional(cents), creditLimit: optional(cents), dueDay: optional(num),
    valuations: optional(list(shape({ date, value: cents }))), reconciledThrough: optional(date),
    taxTreatment: optional(oneOf(...TAX_TREATMENTS)), notes: optional(str), archived: bool, order: num,
    institutionId: optional(id), currency: optional(str), primarySource: optional(id),
  },
  categories: { id, name: str, kind: oneOf('expense', 'income'), icon: str, color: str, archived: optional(bool) },
  transactions: {
    id, date, type: txType, amount: cents, accountId: id, toAccountId: optional(id), payee: str, categoryId: optional(id),
    splits: optional(list(shape({ id, categoryId: id, amount: cents, note: optional(str) }))), tags: list(str), notes: optional(str),
    status: oneOf(...TX_STATUSES), recurringId: optional(id), importId: optional(str), createdAt: num,
    batchId: optional(id), authorizedDate: optional(date), checkNumber: optional(str),
    classification: optional(txClass),
  },
  recurring: {
    id, name: str, type: txType, amount: cents, accountId: id, toAccountId: optional(id), categoryId: optional(id),
    frequency: oneOf(...FREQUENCIES), startDate: date, secondDay: optional(num),
    nextDate: date, endDate: optional(date), autopay: bool, isSubscription: bool, paused: bool, notes: optional(str),
  },
  budgets: { id, categoryId: id, amount: cents, period: oneOf('weekly', 'monthly', 'yearly'), rollover: bool, startMonth: month },
  goals: {
    id, name: str, description: optional(str), target: cents, startingAmount: cents, startDate: date, monthly: cents, targetDate: optional(date),
    scene: oneOf(...GOAL_SCENES), accountId: optional(id),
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
    retirementPlans: optional(list(retirementPlan)),
    id: oneOf('settings'), name: str, currency: (v) => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? null : 'a currency code such as USD'),
    locale: (v) => {
      try { return typeof v === 'string' && Intl.getCanonicalLocales(v).length ? null : 'a locale such as en-US' } catch { return 'a locale such as en-US' }
    },
    theme: oneOf('light', 'dark', 'system'), accent: oneOf(...ACCENTS),
    density: oneOf('comfortable', 'compact'), privacy: bool, sidebarCollapsed: bool, menus: optional(shape(Object.fromEntries(MENU_IDS.map((m) => [m, optional(menu)])))), weekStart: oneOf(0, 1),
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
    kind: oneOf(...SECURITY_KINDS), currency: optional(str), assetClass: optional(assetClass),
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
export const LABEL: Record<TableName, string> = {
  accounts: 'Account', categories: 'Category', transactions: 'Transaction', recurring: 'Recurring payment', budgets: 'Budget', goals: 'Goal',
  holdings: 'Holding', reminders: 'Reminder', rules: 'Rule', scenarios: 'Scenario', settings: 'Settings',
  institutions: 'Institution', connections: 'Connection', sourceAccounts: 'Source account', securities: 'Security', activities: 'Investment activity',
  balanceSnapshots: 'Balance record', retirementDetails: 'Retirement detail', importBatches: 'Import', importTemplates: 'Import template', syncRuns: 'Sync',
  sourceRecords: 'Imported row', auditLog: 'Log entry',
}
/** Backups before version 3 kept purchases and sales in a section of their own. */
export const legacyTradeProblem = shape({ id, holdingId: id, date, kind: oneOf('buy', 'sell'), shares: positive, price: positive, fee: cents, alreadyOwned: optional(bool) })

/** Names a row for messages, by its position in its table when that is given. */
export const describe = (table: TableName, row: Obj, index?: number) => {
  if (table === 'settings') return LABEL.settings
  const name = [row.payee, row.name, row.title, row.match, row.fileName, row.id].find((v) => typeof v === 'string' && v)
  return `${LABEL[table]}${index === undefined ? '' : ` ${index + 1}`}${name ? ` (${String(name).slice(0, 40)}${table === 'transactions' && typeof row.date === 'string' ? `, ${row.date}` : ''})` : ''}`
}
const show = (v: unknown) => {
  if (v === undefined) return 'missing'
  const s = JSON.stringify(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

/** Every field of one row that has the wrong shape. */
export const fieldProblems = (table: TableName, row: unknown, index?: number): string[] => {
  if (!isObj(row)) return [`${LABEL[table]}${index === undefined ? '' : ` ${index + 1}`} is not a valid record.`]
  return Object.entries(SCHEMA[table]).flatMap(([field, check]) => {
    const expected = check(row[field])
    return expected ? [`${describe(table, row, index)}: "${field}" is ${show(row[field])} but should be ${expected}.`] : []
  })
}

type Moves = Pick<Tables['transactions'], 'type' | 'accountId' | 'toAccountId'>
const transferProblems = (r: Moves, where: string) =>
  r.type !== 'transfer' ? [] : !r.toAccountId ? [`${where} is a transfer without a destination account.`]
    : r.toAccountId === r.accountId ? [`${where} is a transfer from an account to itself.`] : []

/** Rules within one well-shaped row that the field checks cannot express. References to other rows are not checked. */
export const ruleProblems = (table: TableName, row: Obj, index?: number): string[] => {
  const where = describe(table, row, index)
  if (table === 'transactions') {
    const t = row as unknown as Tables['transactions']
    const total = t.splits?.length ? t.splits.reduce((s, x) => s + x.amount, 0) : t.amount
    return [...transferProblems(t, where), ...(total !== t.amount ? [`${where}: the splits add up to ${total / 100} but the amount is ${t.amount / 100}.`] : [])]
  }
  if (table === 'recurring') {
    const r = row as unknown as Tables['recurring']
    return [...transferProblems(r, where), ...(r.frequency === 'semimonthly' && r.secondDay === undefined ? [`${where} is twice a month but has no second day.`] : [])]
  }
  return []
}

/** Everything wrong with one row on its own: its fields, then its rules. */
export const rowProblems = (table: TableName, row: unknown, index?: number): string[] => {
  const fields = fieldProblems(table, row, index)
  return fields.length ? fields : ruleProblems(table, row as Obj, index)
}
