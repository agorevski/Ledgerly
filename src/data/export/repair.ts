import { fmtDate, parts } from '@/core/dates'
import { del, put, TABLES, type Change, type ColdData } from '@/core/store'
import type { Account, Category, ISODate, LedgerData, Tables, TableName, Transaction } from '@/core/types'
import { checkRows, describe, validateLedger, type Obj } from './validate'

/** One kind of change, in plain words, with every record it touches. */
export interface RepairStep { text: string; items: string[] }
export interface Repair {
  data: LedgerData
  /** The same repair as one batch, for a ledger that is in use. */
  changes: Change[]
  steps: RepairStep[]
}

const freeName = (base: string, taken: string[]) => {
  const used = new Set(taken.map((n) => n.toLowerCase()))
  let name = base
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`
  return name
}
const freeId = (base: string, taken: Set<string>) => {
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  return id
}
const amount = (cents: number) => (cents / 100).toFixed(2)

/**
 * Makes every reference resolve while keeping every amount that counts towards a balance.
 * Pure, and never applied without consent. Null when nothing is wrong, or when records are damaged
 * in a way that cannot be repaired without guessing.
 */
export const planRepair = (source: LedgerData, today: ISODate, cold?: ColdData): Repair | null => {
  if (checkRows(source, cold).length || !validateLedger(source, cold).errors.length) return null
  const data: LedgerData = { ...source }
  const steps: RepairStep[] = []
  const names = new Map<object, string>()
  for (const t of TABLES) source[t].forEach((row, i) => names.set(row, describe(t, row as unknown as Obj, i)))
  /** Rewritten rows keep the description of the original, so positions match the list of problems. */
  const nameOf = (row: object) => names.get(row) ?? ''
  const step = (text: string, items: string[]) => { if (items.length) steps.push({ text, items }) }
  /** `change` returns the same row to keep it, a new one to replace it, or null to remove it. */
  const edit = <K extends (typeof TABLES)[number]>(table: K, text: string, change: (row: Tables[K]) => Tables[K] | null, note?: (row: Tables[K]) => string) => {
    const touched: string[] = []
    const rows = (data[table] as Tables[K][]).flatMap((row) => {
      const next = change(row)
      if (next === row) return [row]
      touched.push(nameOf(row) + (note ? `: ${note(row)}` : ''))
      if (!next) return []
      names.set(next, nameOf(row))
      return [next]
    })
    if (touched.length) (data[table] as Tables[K][]) = rows
    step(text, touched)
  }
  const idsOf = (table: (typeof TABLES)[number]) => new Set(data[table].map((r) => r.id))

  edit('transactions', 'Removed, because each is a transfer from an account to itself and changes no balance', (t) => (t.type === 'transfer' && t.toAccountId === t.accountId ? null : t))
  edit('recurring', 'Removed, because each is a repeating transfer from an account to itself', (r) => (r.type === 'transfer' && r.toAccountId === r.accountId ? null : r))
  edit('recurring', 'Given a second day of the month, about half a month after the first', (r) => {
    if (r.frequency !== 'semimonthly' || r.secondDay !== undefined) return r
    const day = parts(r.startDate).d
    return { ...r, secondDay: day <= 15 ? day + 15 : day - 15 }
  })

  // Trades reach their account only through the holding, so these count towards nothing today.
  const holdings = idsOf('holdings')
  edit('trades', 'Removed, because the holding is missing. These trades are not part of any balance now', (t) => (holdings.has(t.holdingId) ? t : null),
    (t) => `${t.kind === 'buy' ? 'bought' : 'sold'} ${t.shares} at ${amount(t.price)} on ${fmtDate(t.date)}`)
  edit('activities', 'Kept with its effect on cash, but no longer linked to the missing holding', (a) => {
    if (a.holdingId === undefined || holdings.has(a.holdingId)) return a
    const { holdingId: _, ...rest } = a
    return rest
  })
  edit('retirementDetails', 'Kept, but without the employer stock, because that holding is missing', (r) => {
    if (r.employerStockId === undefined || holdings.has(r.employerStockId)) return r
    const { employerStockId: _, ...rest } = r
    return rest
  })
  const activities = idsOf('activities')
  edit('activities', 'Uses the account’s usual method for cost, because the chosen lots are missing', (a) => {
    if (!a.lots?.some((l) => !activities.has(l.activityId))) return a
    const { lots: _, ...rest } = a
    return rest
  })

  const accounts = idsOf('accounts')
  const NOWHERE = freeId('recovered-account', accounts)
  const noDestination = (r: { type: string; toAccountId?: string }) => r.type === 'transfer' && !r.toAccountId
  edit('transactions', 'Sent to a recovered account, because each is a transfer without a destination', (t) => (noDestination(t) ? { ...t, toAccountId: NOWHERE } : t))
  edit('recurring', 'Sent to a recovered account, because each is a repeating transfer without a destination', (r) => (noDestination(r) ? { ...r, toAccountId: NOWHERE } : r))

  const lost = new Map<string, { first: ISODate; invested: boolean; items: string[] }>()
  const useAccount = (id: string | undefined, date: ISODate, row: object, invested = false) => {
    if (id === undefined || accounts.has(id)) return
    const l = lost.get(id) ?? { first: today, invested: false, items: [] }
    if (date < l.first) l.first = date
    l.invested ||= invested
    l.items.push(nameOf(row))
    lost.set(id, l)
  }
  for (const t of data.transactions) { useAccount(t.accountId, t.date, t); useAccount(t.toAccountId, t.date, t) }
  for (const r of data.recurring) { useAccount(r.accountId, r.startDate, r); useAccount(r.toAccountId, r.startDate, r) }
  for (const h of data.holdings) {
    const dates = [...h.prices.map((p) => p.date), ...data.trades.filter((t) => t.holdingId === h.id).map((t) => t.date)].sort()
    useAccount(h.accountId, dates[0] ?? today, h, true)
  }
  for (const a of data.activities) useAccount(a.accountId, a.date, a, true)
  for (const [id, l] of lost) {
    const account: Account = {
      id, name: freeName('Recovered account', data.accounts.map((a) => a.name)), kind: l.invested ? 'investment' : 'checking', institution: '', color: '#7d8590',
      openingBalance: 0, openingDate: l.first, archived: false, order: Math.max(-1, ...data.accounts.map((a) => a.order)) + 1,
    }
    data.accounts = [...data.accounts, account]
    step(`Added: an account named “${account.name}”, starting at ${amount(0)} on ${fmtDate(l.first)}, to hold these records. Its balance counts towards your net worth, so check it afterwards`, l.items)
  }

  const categories = idsOf('categories')
  const GAP = freeId('recovered-category', categories)
  const total = (t: Transaction) => t.splits!.reduce((s, x) => s + x.amount, 0)
  edit('transactions', 'Given one more split line, so that the lines add up to the amount. The amount itself stays the same', (t) => {
    if (!t.splits?.length || total(t) === t.amount) return t
    const id = freeId(`${t.id}-difference`, new Set(t.splits.map((s) => s.id)))
    return { ...t, splits: [...t.splits, { id, categoryId: GAP, amount: t.amount - total(t) }] }
  }, (t) => `${amount(t.amount - total(t))} added`)
  // Splits, budgets and rules cannot exist without a category, so theirs is recreated. Everything else becomes uncategorised.
  const needed = new Map<string, { kind: Category['kind']; items: string[] }>()
  const useCategory = (id: string, kind: Category['kind'], row: object) => {
    if (categories.has(id)) return
    const n = needed.get(id) ?? { kind, items: [] }
    if (!n.items.includes(nameOf(row))) n.items.push(nameOf(row))
    needed.set(id, n)
  }
  for (const t of data.transactions) for (const s of t.splits ?? []) useCategory(s.categoryId, t.type === 'income' ? 'income' : 'expense', t)
  for (const b of data.budgets) useCategory(b.categoryId, 'expense', b)
  for (const r of data.rules) useCategory(r.categoryId, data.transactions.find((t) => t.categoryId === r.categoryId)?.type === 'income' ? 'income' : 'expense', r)
  for (const row of [...data.transactions, ...data.recurring]) if (row.categoryId && needed.has(row.categoryId)) useCategory(row.categoryId, 'expense', row)
  for (const [id, n] of needed) {
    const category: Category = { id, name: freeName('Recovered category', data.categories.map((c) => c.name)), kind: n.kind, icon: 'tag', color: '#7d8590' }
    data.categories = [...data.categories, category]
    categories.add(id)
    step(`Added: a category named “${category.name}”, which these records use. You can rename or merge it`, n.items)
  }
  const uncategorise = <T extends { categoryId?: string }>(r: T): T => {
    if (r.categoryId === undefined || categories.has(r.categoryId)) return r
    const { categoryId: _, ...rest } = r
    return rest as T
  }
  edit('transactions', 'Uncategorised, because the category is missing', uncategorise)
  edit('recurring', 'Uncategorised, because the category is missing', uncategorise)

  const connections = idsOf('connections').add('manual')
  const sources = new Map<string, string[]>()
  for (const s of data.sourceAccounts) if (!connections.has(s.connectionId)) sources.set(s.connectionId, [...(sources.get(s.connectionId) ?? []), nameOf(s)])
  for (const [id, items] of sources) {
    const name = freeName('Recovered connection', data.connections.map((c) => c.name))
    data.connections = [...data.connections, { id, providerId: 'unknown', name, status: 'disconnected', createdAt: 0, schedule: 'manual' }]
    step(`Added: a disconnected connection named “${name}”, so that these keep their import history`, items)
  }

  if (validateLedger(data, cold).errors.length) return null
  return { data, steps, changes: difference(source, data) }
}

const difference = (before: LedgerData, after: LedgerData): Change[] =>
  TABLES.flatMap((table) => {
    if (before[table] === after[table]) return []
    const rows = after[table] as Tables[TableName][]
    const old = new Set<unknown>(before[table])
    const kept = new Set(rows.map((r) => r.id))
    return [...before[table].filter((r) => !kept.has(r.id)).map((r) => del(table, r.id)), ...rows.filter((r) => !old.has(r)).map((r) => put(table, r as never))]
  })
