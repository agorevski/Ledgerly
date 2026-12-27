import { daysInMonth } from '@/core/dates'
import { TABLES, defaultSettings } from '@/core/store'
import type { ExposureDimension, LedgerData, Settings, TableName } from '@/core/types'

export const BACKUP_VERSION = 1
const FORMAT = 'ledgerly-backup'
const MAX_MESSAGES = 20

export type BackupResult =
  | { ok: true; data: LedgerData; createdAt: string; /** Harmless leftovers, such as a link to a deleted bill. */ warnings: string[] }
  | { ok: false; errors: string[] }

export const createBackup = (data: LedgerData, now: number): string => {
  const tables = Object.fromEntries(TABLES.map((t) => [t, data[t]]))
  return JSON.stringify({ format: FORMAT, version: BACKUP_VERSION, createdAt: new Date(now).toISOString(), data: { ...tables, settings: data.settings } })
}

type Obj = Record<string, unknown>
/** Returns what was expected, or null when the value is fine. */
type Check = (v: unknown) => string | null
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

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
})

const txType = oneOf('expense', 'income', 'transfer')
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
    id, name: str, kind: oneOf('checking', 'savings', 'cash', 'credit', 'investment', 'loan', 'asset'), institution: str, color: str,
    openingBalance: cents, openingDate: date, apr: optional(num), minPayment: optional(cents), creditLimit: optional(cents), dueDay: optional(num),
    valuations: optional(list(shape({ date, value: cents }))), reconciledThrough: optional(date),
    taxTreatment: optional(oneOf('taxable', 'tax-deferred', 'tax-free')), notes: optional(str), archived: bool, order: num,
  },
  categories: { id, name: str, kind: oneOf('expense', 'income'), icon: str, color: str, archived: optional(bool) },
  transactions: {
    id, date, type: txType, amount: cents, accountId: id, toAccountId: optional(id), payee: str, categoryId: optional(id),
    splits: optional(list(shape({ id, categoryId: id, amount: cents, note: optional(str) }))), tags: list(str), notes: optional(str),
    status: oneOf('pending', 'cleared', 'reconciled'), recurringId: optional(id), importId: optional(str), createdAt: num,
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
    id, accountId: id, symbol: str, name: str, assetClass: oneOf('us-stock', 'intl-stock', 'bond', 'crypto', 'cash', 'real-estate', 'other'),
    color: str, prices: list(shape({ date, price: positive })), exposure: optional(exposure),
  },
  trades: { id, holdingId: id, date, kind: oneOf('buy', 'sell'), shares: positive, price: positive, fee: cents },
  reminders: { id, title: str, date, notes: optional(str), done: bool },
  rules: { id, match: str, categoryId: id },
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
}
const LABEL: Record<TableName, string> = {
  accounts: 'Account', categories: 'Category', transactions: 'Transaction', recurring: 'Recurring payment', budgets: 'Budget', goals: 'Goal',
  holdings: 'Holding', trades: 'Trade', reminders: 'Reminder', rules: 'Rule', scenarios: 'Scenario', settings: 'Settings',
}
const describe = (table: TableName, row: Obj, index: number) => {
  if (table === 'settings') return LABEL.settings
  const name = [row.payee, row.name, row.title, row.match, row.id].find((v) => typeof v === 'string' && v)
  return `${LABEL[table]} ${index + 1}${name ? ` (${String(name).slice(0, 40)}${table === 'transactions' && typeof row.date === 'string' ? `, ${row.date}` : ''})` : ''}`
}
const show = (v: unknown) => {
  if (v === undefined) return 'missing'
  const s = JSON.stringify(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

/** Checks every row's fields, then that references resolve and splits add up. */
export const validateLedger = (data: unknown): { errors: string[]; warnings: string[] } => {
  const errors: string[] = []
  const warnings: string[] = []
  if (!isObj(data)) return { errors: ['The backup has no data section.'], warnings }
  const checkRow = (table: TableName, row: unknown, i: number) => {
    if (!isObj(row)) return void errors.push(`${LABEL[table]} ${i + 1} is not a valid record.`)
    for (const [field, check] of Object.entries(SCHEMA[table])) {
      const expected = check(row[field])
      if (expected) errors.push(`${describe(table, row, i)}: "${field}" is ${show(row[field])} but should be ${expected}.`)
    }
  }
  const ids = {} as Record<TableName, Set<string>>
  for (const table of TABLES) {
    const rows = data[table]
    if (!Array.isArray(rows)) {
      errors.push(`The "${table}" section is missing or damaged.`)
      continue
    }
    const seen = (ids[table] = new Set<string>())
    rows.forEach((row, i) => {
      checkRow(table, row, i)
      if (!isObj(row) || typeof row.id !== 'string') return
      if (seen.has(row.id)) errors.push(`${describe(table, row, i)}: the id "${row.id}" is used more than once.`)
      seen.add(row.id)
    })
  }
  checkRow('settings', data.settings, 0)
  // References are only meaningful once every row has the right shape.
  if (errors.length) return { errors, warnings }

  const ledger = data as unknown as LedgerData
  const need = (table: TableName, ref: string | undefined, where: string, problems = errors) => {
    if (ref !== undefined && !ids[table].has(ref)) problems.push(`${where} refers to a ${LABEL[table].toLowerCase()} that is not in the backup ("${ref}").`)
  }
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
  ledger.trades.forEach((t, i) => need('holdings', t.holdingId, describe('trades', t as unknown as Obj, i)))
  ledger.goals.forEach((g, i) => need('accounts', g.accountId, describe('goals', g as unknown as Obj, i), warnings))
  ledger.scenarios.forEach((s, i) => {
    const where = describe('scenarios', s as unknown as Obj, i)
    for (const item of s.items) {
      if (item.kind === 'cancel-subscriptions') for (const r of item.recurringIds) need('recurring', r, where, warnings)
      if (item.kind === 'save-more') need('goals', item.goalId, where, warnings)
      if (item.kind === 'extra-debt') need('accounts', item.accountId, where, warnings)
    }
  })
  return { errors, warnings }
}

const limit = (messages: string[]) =>
  messages.length > MAX_MESSAGES ? [...messages.slice(0, MAX_MESSAGES), `…and ${messages.length - MAX_MESSAGES} more problems.`] : messages

/** Never throws, and changes nothing: pass `data` to `replaceAll` once the user confirms. */
export const parseBackup = (text: string): BackupResult => {
  const fail = (...errors: string[]): BackupResult => ({ ok: false, errors: limit(errors) })
  let file: unknown
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return fail('This file is not valid JSON. It may be incomplete or damaged.')
  }
  if (!isObj(file) || file.format !== FORMAT) return fail('This is not a Ledgerly backup file.')
  if (!Number.isInteger(file.version) || (file.version as number) < 1) return fail('The backup has no valid version number.')
  if ((file.version as number) > BACKUP_VERSION) return fail(`This backup was made by a newer version of Ledgerly (format ${file.version}). Update the app, then try again.`)
  if (!isObj(file.data)) return fail('The backup has no data section.')
  const { settings } = file.data
  const data = { ...file.data, settings: isObj(settings) ? { ...defaultSettings(), ...(settings as unknown as Settings) } : settings } as unknown as LedgerData
  const { errors, warnings } = validateLedger(data)
  if (errors.length) return fail(...errors)
  const clean = Object.fromEntries([...TABLES, 'settings' as const].map((t) => [t, data[t]])) as unknown as LedgerData
  return { ok: true, data: clean, createdAt: typeof file.createdAt === 'string' ? file.createdAt : '', warnings: limit(warnings) }
}
