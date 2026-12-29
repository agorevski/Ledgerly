import { describe, expect, test } from 'vitest'
import { emptyData, type Change, type ColdData } from '@/core/ledger'
import type { LedgerData } from '@/core/types'
import { balances } from '@/engine'
import { ledger, rec, tx } from '@/engine/fixtures'
import { createSampleData } from '../sample'
import { createStarterData } from '../starter'
import { checkBackup, createBackup, csvText, emptyCold, parseBackup, transactionsToCsv } from './index'

const sample = createSampleData('2026-12-27')
const errorsAfter = (change: (file: { version: number; data: LedgerData }) => void) => {
  const file = JSON.parse(createBackup(sample, emptyCold(), 0))
  change(file)
  const r = parseBackup(JSON.stringify(file))
  return r.ok ? [] : r.errors
}

describe('backup', () => {
  test.each([['sample', sample], ['empty', emptyData()], ['starter', createStarterData('Sam', 'EUR', 'de-DE')]])('%s data round-trips identically', (_, data) => {
    const text = createBackup(data, emptyCold(), 5)
    const r = parseBackup(text)
    if (!r.ok) throw new Error(r.errors.join('\n'))
    expect(r.data).toStrictEqual(data)
    expect(r.warnings).toEqual([])
    expect(createBackup(r.data, r.cold, 5)).toBe(text)
  })

  test('rejects files that are not usable backups', () => {
    const text = createBackup(sample, emptyCold(), 0)
    for (const [input, message] of [[text.slice(0, -50), 'not valid JSON'], ['[]', 'not a Ledgerly backup'], ['{"a":1}', 'not a Ledgerly backup'], ['null', 'not a Ledgerly backup']]) {
      const r = parseBackup(input)
      expect(r.ok ? '' : r.errors[0]).toContain(message)
    }
    expect(errorsAfter((f) => { f.version = 99 })[0]).toContain('newer version')
  })

  test('names the damaged record', () => {
    expect(errorsAfter((f) => { f.data.transactions[0].amount = 1.5 })[0]).toMatch(/^Transaction 1 \(.+\): "amount" is 1.5 but should be a whole number of cents/)
    expect(errorsAfter((f) => { f.data.transactions[0].date = '2026-02-30' })[0]).toContain('"date"')
    expect(errorsAfter((f) => { delete (f.data as Partial<LedgerData>).goals })).toEqual(['The "goals" section is missing or damaged.'])
    expect(errorsAfter((f) => { f.data.accounts[1].id = f.data.accounts[0].id })[0]).toContain('more than once')
    expect(errorsAfter((f) => { f.data.settings.currency = 'dollars' })[0]).toContain('currency')
    expect(errorsAfter((f) => { (f.data.scenarios[0].items[0] as { kind: string }).kind = 'nope' })[0]).toContain('"kind"')
  })

  test('checks references and split totals', () => {
    expect(errorsAfter((f) => { f.data.accounts.pop(); f.data.accounts.shift() })[0]).toContain('account that is not in the backup')
    expect(errorsAfter((f) => { f.data.transactions.find((t) => t.splits)!.splits![0].amount += 1 })[0]).toContain('splits add up')
    expect(errorsAfter((f) => { delete (f.data.transactions.find((t) => t.type === 'transfer') as { toAccountId?: string }).toAccountId })[0]).toContain('without a destination')
    const many = errorsAfter((f) => { f.data.categories = [] })
    expect(many).toHaveLength(21)
    expect(many[20]).toMatch(/and \d+ more/)
  })

  test('checks exposure profiles and tax treatment', () => {
    const withProfile = (change: (e: Record<string, any>) => void) => errorsAfter((f) => { change(f.data.holdings[0].exposure!) })
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 1.01 }] })[0]).toContain('a number from 0 to 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: -0.1 }] })[0]).toContain('a number from 0 to 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 0.7 }, { key: 'japan', weight: 0.31 }] })[0]).toContain('add up to no more than 1')
    expect(withProfile((e) => { e.companies = [{ key: 'A', weight: 0.7 }, { key: 'B', weight: 0.4 }] })[0]).toContain('add up to no more than 1')
    expect(withProfile((e) => { e.weights.region = [{ key: 'us', weight: 0.7 }, { key: 'japan', weight: 0.3002 }] })).toEqual([])
    expect(withProfile((e) => { e.weights.toString = [] })[0]).toContain('"weights"')
    expect(withProfile((e) => { e.sourceUrl = 'javascript:alert(1)' })[0]).toContain('a web address')
    expect(withProfile((e) => { e.basis = 'guess' })[0]).toContain('one of calculated, similar-fund')
    expect(withProfile((e) => { e.note = { a: 1 } })[0]).toContain('text')
    expect(errorsAfter((f) => { (f.data.accounts[5] as { taxTreatment: string }).taxTreatment = 'none' })[0]).toContain('"taxTreatment"')
  })

  test('accepts backups made before exposure existed', () => {
    const old = {
      ...sample, holdings: sample.holdings.map(({ exposure: _, ...h }) => h), accounts: sample.accounts.map(({ taxTreatment: _, ...a }) => a),
    }
    const r = parseBackup(createBackup(old, emptyCold(), 0))
    expect(r.ok && r.data).toStrictEqual(old)
  })

  test('a link to a deleted bill is only a warning', () => {
    const r = parseBackup(createBackup({ ...sample, recurring: sample.recurring.filter((x) => x.id !== 'r-rent') }, emptyCold(), 0))
    expect(r.ok && r.warnings[0]).toContain('r-rent')
  })
})

describe('version 2', () => {
  const batch = { id: 'b', createdAt: 1, connectionId: 'manual', kind: 'file' as const, accountIds: ['chk'], counts: { processed: 1, created: 1, updated: 0, duplicates: 0, review: 0, rejected: 0, removed: 0 }, status: 'applied' as const, warnings: [] }
  const full = ledger({
    transactions: [tx({ date: '2026-01-02', amount: 100, batchId: 'b', classification: 'fee' })],
    institutions: [{ id: 'i', name: 'Bank', kind: 'bank' }],
    connections: [{ id: 'c', providerId: 'plaid', institutionId: 'i', name: 'Bank', status: 'connected', createdAt: 1, schedule: 'daily' }],
    sourceAccounts: [{ id: 's', connectionId: 'c', externalId: 'x', accountId: 'chk', name: 'Checking', lastSeenAt: 1 }],
    securities: [{ id: 'sec', name: 'Fund', kind: 'etf' }],
    activities: [{ id: 'a', accountId: 'chk', date: '2026-01-02', kind: 'dividend', quantity: '1.5', fee: 0, cash: 5, createdAt: 1 }],
    balanceSnapshots: [{ id: 'n', accountId: 'chk', date: '2026-01-02', balance: 5, source: 'statement' }],
    retirementDetails: [{ id: 'r', accountId: 'chk', asOf: '2026-01-02', origin: 'imported', vestedRatio: '0.5' }],
    importBatches: [batch], importTemplates: [{ id: 't', name: 'T', signature: 'x', mapping: { any: [1] }, lastUsedAt: 1 }],
    syncRuns: [{ id: 'y', connectionId: 'c', startedAt: 1, trigger: 'manual', status: 'succeeded', attempts: 1 }],
  })
  const cold: ColdData = {
    sourceRecords: [{ id: 'q', batchId: 'b', sourceAccountId: 's', kind: 'transaction', fingerprint: 'f', original: { raw: ['x'] }, outcome: 'created', targetId: 'deleted-since' }],
    auditLog: [{ id: 'l', at: 1, action: 'import', batchId: 'b' }],
  }

  test('every table round-trips, including those read on demand', () => {
    const r = parseBackup(createBackup(full, cold, 0))
    expect(r).toMatchObject({ ok: true, warnings: [] })
    expect(r.ok && [r.data, r.cold]).toStrictEqual([full, cold])
  })

  test('checks the new tables', () => {
    const broken = (change: (d: any) => void) => {
      const file = JSON.parse(createBackup(full, cold, 0))
      change(file.data)
      const r = parseBackup(JSON.stringify(file))
      return r.ok ? r.warnings : r.errors
    }
    expect(broken((d) => { d.activities[0].quantity = 1.5 })[0]).toContain('"quantity"')
    expect(broken((d) => { d.activities[0].direction = 'up' })[0]).toContain('"direction"')
    expect(broken((d) => { d.activities[0].direction = 'out' })).toEqual([])
    expect(broken((d) => { d.sourceRecords[0].outcome = 'x' })[0]).toContain('"outcome"')
    expect(broken((d) => { delete d.auditLog })).toEqual(['The "auditLog" section is missing or damaged.'])
    expect(broken((d) => { delete d.connections })).toEqual(['The "connections" section is missing or damaged.'])
    expect(broken((d) => { d.connections = [] })[0]).toContain('Source account 1 (Checking) refers to a connection')
    expect(broken((d) => { d.importBatches = [] })[0]).toContain('refers to an import')
    expect(broken((d) => { d.balanceSnapshots[0].accountId = 'gone' })[0]).toContain('Balance record 1')
  })

  test('restores version 1, which had none of these tables', () => {
    const old = JSON.parse(createBackup(sample, emptyCold(), 0))
    old.version = 1
    for (const t of Object.keys(old.data)) if (!old.data[t].length && t !== 'settings') delete old.data[t]
    const r = parseBackup(JSON.stringify(old))
    expect(r.ok && [r.data, r.cold]).toStrictEqual([sample, emptyCold()])
  })
})

describe('repair', () => {
  const today = '2026-12-27'
  const apply = (data: LedgerData, changes: Change[]) => {
    const next = { ...data } as unknown as Record<string, { id: string }[]>
    for (const c of changes) next[c.table] = [...next[c.table].filter((r) => r.id !== c.id), ...(c.row ? [c.row as { id: string }] : [])]
    return next as unknown as LedgerData
  }
  const sorted = (d: LedgerData) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? [...v].sort((a, b) => (a.id < b.id ? -1 : 1)) : v]))
  const damaged = ledger({
    transactions: [
      tx({ id: '1', date: '2026-02-01', amount: 500, accountId: 'gone', payee: 'Cafe' }),
      tx({ id: '2', date: '2026-03-01', amount: 700, type: 'transfer', toAccountId: 'gone' }),
      tx({ id: '3', date: '2026-03-02', amount: 900, categoryId: 'nope' }),
      tx({ id: '4', date: '2026-03-03', amount: 300, splits: [{ id: 'a', categoryId: 'food', amount: 100 }, { id: 'b', categoryId: 'lost', amount: 150 }] }),
      tx({ id: '5', date: '2026-03-04', amount: 100, type: 'transfer' }),
      tx({ id: '6', date: '2026-03-05', amount: 100, type: 'transfer', toAccountId: 'chk' }),
      tx({ id: '7', date: '2026-03-06', amount: 50, categoryId: 'food' }),
    ],
    recurring: [rec({ id: 'twice', startDate: '2026-01-20', frequency: 'semimonthly' })],
    rules: [{ id: 'rule', match: 'x', categoryId: 'lost' }],
  })

  test('a flawed backup is reported when it is made, and offers a repair when it is restored', () => {
    const made = checkBackup(damaged, emptyCold(), today)!
    expect(made.errors.length).toBeGreaterThan(5)
    const r = parseBackup(createBackup(damaged, emptyCold(), 0), today)
    if (r.ok || !r.repaired) throw new Error('expected a repair')
    expect(r.errors).toEqual(made.errors)
    expect(parseBackup(createBackup(r.repaired.data, emptyCold(), 0)).ok).toBe(true)
    expect(sorted(apply(damaged, made.repair!.changes))).toEqual(sorted(r.repaired.data))
    expect(checkBackup(sample, emptyCold(), today)).toBeNull()
  })

  test('changes only what it lists, and no existing balance', () => {
    const { data, steps, changes } = checkBackup(damaged, emptyCold(), today)!.repair!
    const before = balances(damaged, today)
    expect(balances(data, today)).toMatchObject(before)
    expect(balances(data, today).gone).toBe(200)
    expect(data.accounts.find((a) => a.id === 'gone')).toMatchObject({ name: 'Recovered account', openingBalance: 0, openingDate: '2026-02-01' })
    expect(data.transactions.find((t) => t.id === '3')).not.toHaveProperty('categoryId')
    expect(data.transactions.find((t) => t.id === '4')!.splits!.map((s) => s.amount)).toEqual([100, 150, 50])
    expect(data.transactions.find((t) => t.id === '7')).toBe(damaged.transactions[6])
    const listed = steps.flatMap((s) => [s.text, ...s.items]).join('\n')
    for (const c of changes) {
      const row = c.row ?? (damaged[c.table as 'transactions'] as { id: string }[]).find((r) => r.id === c.id)!
      const i = (damaged[c.table as 'transactions'] as { id: string }[]).findIndex((r) => r.id === c.id)
      expect(listed).toContain(i < 0 ? (row as unknown as { name: string }).name : { transactions: 'Transaction', recurring: 'Recurring payment', rules: 'Rule' }[c.table as 'transactions'] + ` ${i + 1}`)
    }
  })

  test('employer stock without its holding, and import rules with conditions', () => {
    const rule = { id: 'q', match: '', categoryId: 'food', order: 1, when: { payee: { op: 'starts', value: 'A' }, amount: { max: 5 }, direction: 'out' } }
    const data = ledger({ rules: [rule], retirementDetails: [{ id: 'r', accountId: 'chk', asOf: '2026-01-02', origin: 'imported', employerStockId: 'gone', vestedRatio: '0.5' }] } as Partial<LedgerData>)
    const r = parseBackup(createBackup(data, emptyCold(), 0))
    if (r.ok || !r.repaired) throw new Error('expected a repair')
    expect(r.errors).toHaveLength(1)
    expect(r.repaired.data.retirementDetails).toStrictEqual([{ id: 'r', accountId: 'chk', asOf: '2026-01-02', origin: 'imported', vestedRatio: '0.5' }])
    expect(r.repaired.data.rules).toStrictEqual([rule])
    const bad = parseBackup(createBackup(ledger({ rules: [{ ...rule, when: { direction: 'up' } }] } as unknown as Partial<LedgerData>), emptyCold(), 0))
    expect(!bad.ok && bad.errors[0]).toContain('"when"')
  })

  test('offers nothing when a record itself is damaged', () => {
    const file = JSON.parse(createBackup(damaged, emptyCold(), 0))
    file.data.transactions[0].amount = 1.5
    const r = parseBackup(JSON.stringify(file))
    expect(!r.ok && r.repaired).toBeUndefined()
  })

  test('a missing account that held investments comes back as an investment account', () => {
    const lost = { ...sample, accounts: sample.accounts.filter((a) => a.id !== 'brokerage') }
    const { data } = checkBackup(lost, emptyCold(), today)!.repair!
    expect(data.accounts.find((a) => a.id === 'brokerage')).toMatchObject({ kind: 'investment' })
  })
})

describe('trades in backups before version 3', () => {
  const holding = { id: 'h', accountId: 'inv', symbol: 'ABC', name: 'ABC', assetClass: 'us-stock' as const, color: '', prices: [] }
  const base = ledger({ accounts: [...ledger().accounts, { ...ledger().accounts[0], id: 'inv', kind: 'investment' }], holdings: [holding] })
  const buy = { id: 't1', holdingId: 'h', date: '2026-01-02', kind: 'buy', shares: 2.5, price: 1000, fee: 25 }
  const restore = (trades: unknown[], version = 2) => {
    const file = JSON.parse(createBackup(base, emptyCold(), 0))
    Object.assign(file, { version })
    file.data.trades = trades
    return parseBackup(JSON.stringify(file))
  }

  test('become activities with the same ids and figures', () => {
    const r = restore([buy, { ...buy, id: 't2', kind: 'sell', shares: 1, fee: 0 }])
    if (!r.ok) throw new Error(r.errors.join('\n'))
    expect(r.data.activities).toEqual([
      { id: 't1', accountId: 'inv', holdingId: 'h', date: '2026-01-02', kind: 'buy', quantity: '2.5', price: '10', fee: 25, cash: -2525, createdAt: 0 },
      { id: 't2', accountId: 'inv', holdingId: 'h', date: '2026-01-02', kind: 'sell', quantity: '1', price: '10', fee: 0, cash: 1000, method: 'average', createdAt: 0 },
    ])
    expect(r.data).not.toHaveProperty('trades')
    // Cash, plus the 1.5 shares left at the price of the last trade.
    expect(balances(r.data, '2026-01-02').inv).toBe(-2525 + 1000 + 1500)
  })
  test('a damaged trade stops the restore, and newer backups have none', () => {
    const r = restore([{ ...buy, alreadyOwned: 'yes' }])
    expect(!r.ok && r.errors[0]).toContain('"alreadyOwned"')
    expect(!r.ok && r.repaired).toBeUndefined()
    expect(restore([buy], 3)).toMatchObject({ ok: true, data: { activities: [] } })
  })
  test('one whose holding is missing is removed only by a repair the user agrees to', () => {
    const r = restore([buy, { ...buy, id: 't2', holdingId: 'gone' }])
    if (r.ok || !r.repaired) throw new Error('expected a repair')
    expect(r.errors).toEqual(['Trade 2 (t2) refers to a holding that is not in the backup ("gone").'])
    expect(r.repaired.steps).toHaveLength(1)
    expect(r.repaired.steps[0].items[0]).toMatch(/^Trade 2 \(t2\): bought 2.5 at 10.00 on /)
    expect(r.repaired.data.activities.map((a) => a.id)).toEqual(['t1'])
  })
  test('one sold while nothing was held is removed only by a repair the user agrees to, and a sale is cut to what was held', () => {
    const r = restore([{ ...buy, id: 't0', kind: 'sell', date: '2026-01-01' }, buy, { ...buy, id: 't2', kind: 'sell', shares: 4, fee: 0 }])
    if (r.ok || !r.repaired) throw new Error('expected a repair')
    expect(r.errors).toEqual(['Trade 1 (t0) never counted, because nothing was held when it was sold.'])
    expect(r.repaired.steps[0].items[0]).toMatch(/^Trade 1 \(t0\): sold 2.5 at 10.00 on /)
    expect(r.repaired.data.activities.map((a) => [a.id, a.quantity, a.cash])).toEqual([['t1', '2.5', -2525], ['t2', '2.5', 2500]])
  })
})

test('CSV export guards formulas and writes one line per split', () => {
  for (const s of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', ' =1']) expect(csvText(s)).toBe(`"'${s}"`)
  expect(csvText('A-1 "x"')).toBe('"A-1 ""x"""')
  const t = sample.transactions.find((x) => x.splits)!
  const lines = transactionsToCsv(sample, [t]).trim().split('\r\n').slice(1)
  expect(lines).toHaveLength(3)
  expect(Math.round(lines.reduce((s, l) => s + Number(/",(-?[\d.]+),"/.exec(l)![1]) * 100, 0))).toBe(-t.amount)
})
