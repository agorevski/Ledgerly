import { COLD, TABLES, type ColdData } from '@/core/ledger'
import { describe, fieldProblems, isObj, LABEL, legacyTradeProblem, ruleProblems, type Obj } from '@/core/schema'
import type { BalanceSnapshot, LedgerData, RetirementDetail, TableName, Tables } from '@/core/types'

export { describe, isObj, type Obj }

const article = (noun: string) => `${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}`

export interface Validation { errors: string[]; warnings: string[] }

/** Backups before version 3 kept purchases and sales in a section of their own. */
export const describeTrade = (row: Obj, index: number) => `Trade ${index + 1}${typeof row.id === 'string' && row.id ? ` (${row.id.slice(0, 40)})` : ''}`
export const checkLegacyTrades = (rows: unknown): string[] => {
  if (!Array.isArray(rows)) return ['The "trades" section is damaged.']
  const seen = new Set<unknown>()
  return rows.flatMap((row, i) => {
    const problem = legacyTradeProblem(row)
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
  const checkRow = (table: TableName, row: unknown, i: number) => void errors.push(...fieldProblems(table, row, i))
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

/** Checks every row's fields, then each row's own rules, then that references resolve. */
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
  const accountsOf = (where: string, r: { accountId: string; toAccountId?: string }) => {
    need('accounts', r.accountId, where)
    need('accounts', r.toAccountId, where)
  }
  ledger.transactions.forEach((t, i) => {
    const where = describe('transactions', t as unknown as Obj, i)
    accountsOf(where, t)
    errors.push(...ruleProblems('transactions', t as unknown as Obj, i))
    need('categories', t.categoryId, where)
    need('recurring', t.recurringId, where, warnings)
    need('importBatches', t.batchId, where, warnings)
    for (const s of t.splits ?? []) need('categories', s.categoryId, where)
  })
  ledger.recurring.forEach((r, i) => {
    const where = describe('recurring', r as unknown as Obj, i)
    accountsOf(where, r)
    errors.push(...ruleProblems('recurring', r as unknown as Obj, i))
    need('categories', r.categoryId, where)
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
