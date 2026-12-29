import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { put as write } from '@/core/ledger'
import { readCold, useLedger } from '@/core/store'
import type { Connection, SourceAccount } from '@/core/types'
import { balances, investmentBook, positions } from '@/engine'
import { tx } from '@/engine/fixtures'
import type { SourceBatch } from '@/integrations/core'
import { act, actions, at, balance, base, batch, checked, file, into, now, put, row, rows, save, start, TODAY, txs } from './fixtures'
import { applyRollback, connectAccounts, heldRows, planImport, planReview, previewRollback, storeSync, type Decisions } from './index'

beforeEach(() => start())
const undo = async (id: string | undefined, decisions = {}) => {
  const plan = await applyRollback(id!, decisions, TODAY)
  await checked()
  return plan
}
const source = (more: Partial<SourceAccount> = {}): SourceAccount => ({ id: 's-bank', connectionId: 'bank', externalId: 'acc', accountId: 'chk', name: 'Checking', lastSeenAt: 1, ...more })
const bank = () => now().connections.find((c) => c.id === 'bank')!
const sync = async (b: Partial<SourceBatch>, checkpoint?: string, connection: Connection = bank()) => {
  const r = await storeSync({ connection, batch: batch({ accounts: [{ externalId: 'acc', name: 'Checking' }], ...b }), ...(checkpoint ? { patch: { checkpoint } } : {}) }, at)
  await checked()
  return r
}
const t = (id: string, date: string, amount: number, description: string, more = {}) => row(date, amount, description, { account: 'acc', externalId: id, ...more })

describe('references that start again in every file', () => {
  const f = (date: string, payee: string, amount = -1500) => row(date, amount, payee, { externalId: '1' })
  const again = async (first: ReturnType<typeof row>, ...later: ReturnType<typeof row>[]) => {
    await start()
    await put(rows(first))
    return planImport(rows(...later), file(), into('chk'), at)
  }

  test('a later payment is new, whoever is paid, and both are recognised afterwards', async () => {
    for (const payee of ['Netflix', 'Gym']) {
      await save(await again(f('2026-03-10', 'Netflix'), f('2026-05-10', payee)))
      expect(txs().map((x) => [x.date, x.payee])).toEqual([['2026-03-10', 'Netflix'], ['2026-05-10', payee]])
      expect(balance('chk')).toBe(100_000 - 3000)
      for (const r of [f('2026-03-10', 'Netflix'), f('2026-05-10', payee)]) expect((await put(rows(r))).counts).toMatchObject({ duplicates: 1, created: 0, updated: 0 })
    }
    // Another amount months later is not a correction either.
    expect(actions(await again(f('2026-03-10', 'Netflix'), f('2026-05-10', 'Rent', -90_000)))).toEqual(['create'])
  })

  test('near dates are asked about, unless the file shows that the row moved', async () => {
    expect(actions(await again(f('2026-03-10', 'Netflix'), f('2026-03-10', 'Gym')))).toEqual(['review:possible'])
    expect(actions(await again(f('2026-03-02', 'Coffee'), f('2026-03-09', 'Coffee')))).toEqual(['review:possible'])
    const other = (date: string) => row(date, -9, 'Other', { externalId: 'o' + date })
    // The file covers 2 March and no longer has the row there.
    expect(actions(await again(f('2026-03-02', 'Coffee'), other('2026-03-01'), f('2026-03-04', 'Coffee'), other('2026-03-20')))).toEqual(['create', 'update:same-id', 'create'])
    // It still has it, under another number.
    expect(actions(await again(f('2026-03-02', 'Coffee'), f('2026-03-04', 'Coffee'), row('2026-03-02', -1500, 'Coffee', { externalId: '2' })))).toEqual(['create', 'review:new-id'])
  })

  test('a row waiting for review does not hide a later one with its number', async () => {
    expect(actions(await again({ ...f('2026-03-10', 'Netflix'), confidence: 0.5 }, f('2026-05-10', 'Netflix')))).toEqual(['create'])
  })

  test('rows of the earlier importer follow the same rule', async () => {
    await start({ transactions: [tx({ id: 'old', date: '2026-03-10', amount: 1500, payee: 'Netflix', importId: 'fit|chk|1|-1500|1' })] })
    const plan = (...r: ReturnType<typeof row>[]) => planImport(rows(...r), file(), into('chk'), at).then(actions)
    expect(await plan(f('2026-05-10', 'Netflix'))).toEqual(['create'])
    expect(await plan(f('2026-03-10', 'Netflix'))).toEqual(['match:same-row'])
    expect(await plan(f('2026-03-10', 'Gym'))).toEqual(['review:possible'])
  })
})

describe('share counts stated before the history arrives', () => {
  const vti = { symbol: 'VTI', name: 'Total market', kind: 'etf' as const }
  const stated = (quantity: string, date: string, more = {}) => batch({ holdings: [{ security: vti, date, quantity, original: {}, ...more }] })
  const trade = (kind: 'buy' | 'sell', date: string, quantity: string) => act(date, kind, { security: vti, quantity, cash: (kind === 'buy' ? -1 : 1) * Number(quantity) * 10_000 })
  const history = (...activities: ReturnType<typeof act>[]) => batch({ activities })
  const shares = (date = TODAY) => positions(now(), date)[0]?.quantity ?? '0'
  const basis = () => { const p = positions(now(), TODAY)[0]; return [p.basis, p.costBasis] }
  const add = (b: SourceBatch) => put(b, into('inv'))

  test('the real purchase replaces them, and its cost becomes known', async () => {
    await add(stated('10', '2026-03-31'))
    expect(basis()[0]).toBe('unknown')
    await add(history(trade('buy', '2026-02-01', '10')))
    expect(['2026-02-15', '2026-03-31', TODAY].map(shares)).toEqual(['10', '10', '10'])
    expect(basis()).toEqual(['known', 100_000])
    expect(now().activities).toHaveLength(1)
    // On the day of the statement itself as well.
    await start()
    await add(stated('10', '2026-03-31'))
    await add(history(trade('buy', '2026-03-31', '10')))
    expect(shares()).toBe('10')
  })

  test('partial history leaves the rest, with the part of the stated cost that is not explained', async () => {
    await add(stated('10', '2026-03-31', { costBasis: 90_000 }))
    await add(history(trade('buy', '2026-02-01', '4')))
    expect([shares('2026-02-15'), shares()]).toEqual(['4', '10'])
    expect(basis()).toEqual(['known', 90_000])
    await add(history(trade('buy', '2026-02-05', '6')))
    expect([shares('2026-02-15'), shares()]).toEqual(['10', '10'])
    expect(now().activities.every((a) => a.kind === 'buy')).toBe(true)
  })

  test('sales and splits before the statement', async () => {
    await add(stated('10', '2026-03-31'))
    await add(history(trade('sell', '2026-02-10', '4')))
    expect([shares('2026-02-09'), shares('2026-02-20'), shares()]).toEqual(['14', '10', '10'])
    expect(investmentBook(now()).issues.filter((i) => i.code === 'oversold')).toEqual([])
    await add(history(act('2026-03-01', 'split', { security: vti, ratio: '2' }), trade('buy', '2026-01-10', '9')))
    expect(shares()).toBe('10')
    // More was bought than the statement shows: something left that nobody recorded.
    await add(history(trade('buy', '2026-03-05', '7')))
    expect([shares('2026-03-31'), shares()]).toEqual(['10', '10'])
    await add(history(trade('buy', '2026-04-05', '1')))
    expect([shares('2026-03-31'), shares()]).toEqual(['10', '11'])
  })

  test('several statements all hold, in any order of import', async () => {
    const parts = [stated('10', '2026-03-31'), stated('12', '2026-04-30'), history(trade('buy', '2026-02-01', '10'), trade('buy', '2026-04-10', '2')), stated('12', '2026-05-31')]
    for (const order of [[0, 1, 2, 3], [0, 2, 1, 3], [2, 0, 1, 3], [0, 1, 3, 2], [3, 2, 0, 1]]) {
      await start()
      for (const i of order) await add(parts[i])
      expect([order, shares('2026-03-31'), shares('2026-04-30'), shares()]).toEqual([order, '10', '12', '12'])
    }
  })

  test('a count taken before the trades of its day does not undo them', async () => {
    await add(stated('10', '2026-03-30'))
    await add(stated('10', '2026-03-31'))
    await add({ ...history(trade('buy', '2026-03-31', '5')), holdings: stated('15', '2026-04-01').holdings })
    expect(shares()).toBe('15')
  })

  test('undoing either import, in any order, leaves what the other one says', async () => {
    for (const quantity of ['4', '10', '15']) for (const first of [0, 1]) {
      await start()
      const ids = [(await add(stated('10', '2026-03-31'))).batchId, (await add(history(trade('buy', '2026-02-01', quantity)))).batchId]
      expect(shares()).toBe('10')
      expect((await undo(ids[first])).items.filter((i) => i.table === 'activities' && i.reasons.length)).toEqual([])
      expect([quantity, first, shares()]).toEqual([quantity, first, first ? '10' : quantity])
      await undo(ids[1 - first])
      expect(now().activities).toEqual([])
    }
    await start()
    const [one] = [await add(stated('10', '2026-03-31')), await add(stated('12', '2026-04-30'))]
    await undo(one.batchId)
    expect(shares()).toBe('12')
  })

  test('the total of an account that began with a statement stays as stated', async () => {
    const accounts = [{ externalId: 'b', name: 'Brokerage', kind: 'investment' as const }]
    const report = await put(batch({ accounts, holdings: [{ ...stated('10', '2026-03-31', { value: 120_000 }).holdings[0], account: 'b' }], balances: [{ account: 'b', date: '2026-03-31', balance: 150_000, role: 'closing', original: {} }] }), { b: { create: { kind: 'investment' } } })
    await put(batch({ accounts, activities: [{ ...trade('buy', '2026-02-01', '10'), account: 'b' }] }), {})
    expect(balance(report.accounts[0].accountId, '2026-03-31')).toBe(150_000)
  })
})

describe('a transfer that names an account where the money may already be', () => {
  const income = (more = {}) => tx({ id: 'mine', accountId: 'sav', type: 'income', date: '2026-03-01', amount: 10_000, payee: 'From checking', categoryId: 'salary', ...more })
  const named = rows(row('2026-03-01', -10_000, 'Moved', { transferAccount: 'sav' }))
  const categories = () => [...base().categories, { id: 'salary', name: 'Salary', kind: 'income' as const, icon: '', color: '' }]
  const totals = () => [balance('chk'), balance('sav')]

  test('never changes that account unless the user joins the two', async () => {
    const answers: [Decisions | undefined, number][] = [[undefined, 2], [{ items: { 'transaction:0': { do: 'import' } } }, 2], [{ items: { 'transaction:0': { do: 'pair', with: 'mine' } } }, 1]]
    for (const more of [{}, { recurringId: 'monthly' }, { splits: [{ id: 'a', categoryId: 'salary', amount: 4000 }, { id: 'b', categoryId: 'salary', amount: 6000 }] }]) for (const [decisions, count] of answers) {
      if (count === 1 && 'splits' in more) continue
      await start({ categories: categories(), transactions: [income(more)], ...('recurringId' in more ? { recurring: [{ id: 'monthly', type: 'income' as const, name: 'x', amount: 10_000, accountId: 'sav', categoryId: 'salary', frequency: 'monthly' as const, startDate: '2026-03-01', nextDate: '2026-07-01', autopay: false, isSubscription: false, paused: false }] } : {}) })
      await put(named, into('chk'), decisions)
      expect([totals(), txs().length]).toEqual([[90_000, 110_000], count])
    }
  })

  test('also not when the row itself was doubtful, or its counterpart was left out or changed', async () => {
    await start({ categories: categories(), transactions: [income()] })
    const doubtful = rows(row('2026-03-01', -10_000, 'Moved', { transferAccount: 'sav', confidence: 0.5 }))
    await put(doubtful, into('chk'), { items: { 'transaction:0': { do: 'import' } } })
    expect(totals()).toEqual([90_000, 110_000])

    await start({ categories: categories() })
    const both = batch({ accounts: [{ externalId: 'a', name: 'a' }, { externalId: 'b', name: 'b' }], transactions: [row('2026-03-01', -10_000, 'Moved', { account: 'a', transferAccount: 'sav' }), row('2026-03-01', 10_000, 'Money', { account: 'b' })] })
    await put(both, { ...into('chk', 'a'), ...into('sav', 'b') }, { items: { 'transaction:1': { do: 'import', edits: { categoryId: 'salary' } } } })
    expect(totals()).toEqual([90_000, 110_000])
    // The counterpart is in the same file but doubtful.
    await start()
    const report = await put({ ...both, transactions: [both.transactions[0], { ...both.transactions[1], confidence: 0.5 }] }, { ...into('chk', 'a'), ...into('sav', 'b') })
    expect(totals()).toEqual([90_000, 100_000])
    const [plan] = await planReview(report.reviewIds, at)
    await save(plan, { items: { 'transaction:0': { do: 'import' } } })
    expect(totals()).toEqual([90_000, 110_000])
  })

  test('still moves the money when nothing else recorded it', async () => {
    await put(named)
    expect([totals(), txs().length]).toEqual([[90_000, 110_000], 1])
  })
})

test('a connected account without entries counts from the day its balance was stated', async () => {
  const connection = { ...bank(), id: 'new' }
  const infos = [{ externalId: 'sv', name: 'New savings', kind: 'savings' as const, balance: 500_000 }]
  await connectAccounts(connection, infos, { sv: { create: { kind: 'savings' } } })
  await storeSync({ connection, batch: batch({ accounts: infos }) }, at)
  await checked()
  const id = now().sourceAccounts.find((s) => s.externalId === 'sv')!.accountId!
  expect(balance(id)).toBe(500_000)
  expect(Object.values(balances(now(), TODAY)).reduce((a, b) => a + b, 0)).toBe(100_000 + 100_000 - 20_000 - 500_000 + 500_000)
  // An entry of that day was already part of the balance.
  await storeSync({ connection: now().connections.find((c) => c.id === 'new')!, batch: batch({ accounts: infos, transactions: [row(TODAY, -700, 'Shop', { account: 'sv', externalId: '1' })] }) }, at)
  expect(balance(id)).toBe(500_000)
})

test('a sync that began before the previous one was undone is refused', async () => {
  await start({ sourceAccounts: [source()] })
  const first = await sync({ transactions: [t('1', '2026-03-01', -100, 'A')] }, 'c1')
  const began = bank()
  await undo(first.batchId)
  expect(bank().checkpoint).toBeUndefined()
  await expect(sync({ transactions: [t('2', '2026-03-02', -200, 'B')] }, 'c2', began)).rejects.toMatchObject({ code: 'stale-checkpoint' })
  expect([bank().checkpoint, txs()]).toEqual([undefined, []])
  await sync({ transactions: [t('1', '2026-03-01', -100, 'A'), t('2', '2026-03-02', -200, 'B')] }, 'c2')
  expect(txs()).toHaveLength(2)
  // Nor does it bring back a connection the user ended meanwhile.
  const running = bank()
  await useLedger.getState().commit('End', [write('connections', { ...running, status: 'disconnected' })])
  await expect(sync({}, 'c3', running)).rejects.toMatchObject({ code: 'stale-checkpoint' })
})

describe('undoing one of several imports that contain the same rows', () => {
  const day = (d: number) => row(`2026-03-${String(d).padStart(2, '0')}`, -100 * d, `Shop ${d}`)
  const range = (from: number, to: number) => rows(...Array.from({ length: to - from + 1 }, (_, i) => day(from + i)))
  const days = () => txs().map((x) => Number(x.date.slice(8)))
  const seq = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

  test('keeps what the other one has, and undoing both leaves nothing, in any order', async () => {
    for (const order of [[0, 1], [1, 0]]) {
      await start()
      const ids = [(await put(range(1, 18))).batchId!, (await put(range(9, 28))).batchId!]
      const plan = await undo(ids[order[0]])
      expect(days()).toEqual(order[0] ? seq(1, 18) : seq(9, 28))
      expect(plan.items.filter((i) => i.reasons.length).every((i) => i.reasons.includes('other-source'))).toBe(true)
      expect(balance('chk')).toBe(100_000 - days().reduce((a, d) => a + 100 * d, 0))
      // The row now belongs to the import that still has it.
      expect(now().importBatches.find((b) => b.id === ids[order[0]])!.status).toBe('rolled-back')
      await undo(ids[order[1]])
      expect([txs(), balance('chk')]).toEqual([[], 100_000])
    }
  })

  test('also with three imports, stated balances, rows waiting for review and an entry the user changed', async () => {
    const b = (from: number, to: number) => ({ ...range(from, to), balances: [{ date: '2026-03-31', balance: 5000, role: 'closing' as const, original: {} }] })
    const doubt = { ...day(10), confidence: 0.5 }
    const files = [b(1, 9), b(5, 12), b(8, 20)].map((f) => ({ ...f, transactions: f.transactions.map((x) => (x.date === doubt.date ? doubt : x)) }))
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [1, 0, 2]]) {
      await start()
      const ids: string[] = []
      for (const f of files) ids.push((await put(f)).batchId!)
      const waiting = async () => (await heldRows()).length
      const left = new Set([0, 1, 2])
      for (const i of order) {
        await undo(ids[i])
        left.delete(i)
        const want = [...new Set([...left].flatMap((n) => files[n].transactions))].filter((x) => x !== doubt).map((x) => Number(x.date.slice(8)))
        expect([order, i, days()]).toEqual([order, i, [...new Set(want)].sort((x, y) => x - y)])
        expect([order, i, await waiting()]).toEqual([order, i, Number([...left].some((n) => files[n].transactions.includes(doubt)))])
        expect(now().balanceSnapshots.length).toBe(left.size ? 1 : 0)
      }
    }
    await start()
    const first = await put(range(1, 3))
    const second = await put(range(2, 3))
    await useLedger.getState().commit('Edit', [write('transactions', { ...txs()[1], notes: 'mine' })])
    await undo(first.batchId)
    expect(days()).toEqual([2, 3])
    // It is still known that the user changed it.
    expect((await undo(second.batchId)).items.filter((i) => i.reasons.length).map((i) => i.reasons)).toEqual([['edited']])
  })

  test('a transfer keeps the side the other import has', async () => {
    const [out, into_] = [rows(row('2026-03-01', -5000, 'Transfer to savings')), rows(row('2026-03-02', 5000, 'Transfer from checking'))]
    for (const order of [[0, 1], [1, 0], [2, 1, 0], [1, 2, 0], [0, 2, 1]]) {
      await start()
      const ids = [(await put(out)).batchId!, (await put(into_, into('sav'))).batchId!, ...(order.length > 2 ? [(await put(into_, into('sav'))).batchId!] : [])]
      expect(txs()).toHaveLength(1)
      const left = new Set(ids.keys())
      for (const i of order) {
        await undo(ids[i])
        left.delete(i)
        expect([order, i, balance('chk'), balance('sav')]).toEqual([order, i, left.has(0) ? 95_000 : 100_000, left.has(1) || left.has(2) ? 105_000 : 100_000])
      }
      expect(txs()).toEqual([])
    }
  })

  test('a repeated full synchronisation counts as well', async () => {
    await start({ sourceAccounts: [source()] })
    const b = { transactions: [t('1', '2026-03-01', -100, 'A')] }
    const [one, two] = [await sync(b, 'c1'), await sync(b, 'c2')]
    await undo(one.batchId)
    expect(txs()).toHaveLength(1)
    await undo(two.batchId)
    expect(txs()).toEqual([])
  })

  test('imports from before repeats were noted are asked about until the later file is read again', async () => {
    const first = await put(range(1, 18))
    const later = { ...file('later.csv'), fileHash: 'h' }
    const second = await put(range(9, 28), into('chk'), undefined, later)
    // As the earlier version left it.
    const cold = await readCold()
    const { batchId } = second
    await useLedger.getState().replaceAll(now(), {
      sourceRecords: cold.sourceRecords.filter((r) => !(r.batchId === batchId && r.outcome === 'duplicate')),
      auditLog: cold.auditLog.map((e) => (e.batchId === batchId ? { ...e, detail: { ...(e.detail as object), repeats: undefined } } : e)),
    })
    const plan = await previewRollback(first.batchId!, {}, TODAY)
    expect([plan.removed, plan.items.filter((i) => i.reasons.includes('maybe-other')).length, plan.warnings.join()]).toEqual([0, 18, expect.stringContaining('later.csv')])
    await put(range(9, 28), into('chk'), undefined, later)
    await undo(first.batchId)
    expect(days()).toEqual(seq(9, 28))
  })
})

describe('balances printed on a statement', () => {
  const info = [{ externalId: 'x', name: 'Card', kind: 'checking' as const }]
  const statement = (opening: object, amount = -5000) => batch({
    accounts: info, transactions: [row('2026-05-06', amount, 'Shop', { account: 'x' })],
    balances: [{ account: 'x', date: '2026-05-01', balance: 100_000, role: 'opening', original: {}, ...opening }, { account: 'x', date: '2026-05-31', balance: 90_000, role: 'closing', original: {} }],
  })
  const create = { x: { create: { kind: 'checking' as const } } }
  test('the opening balance decides where a new account starts, and the closing one shows what is missing', async () => {
    const report = await put(statement({}), create)
    const id = report.accounts[0].accountId
    expect(['2026-04-30', '2026-05-01', TODAY].map((d) => balance(id, d))).toEqual([100_000, 100_000, 95_000])
    expect(report.reconciliations).toMatchObject([{ date: '2026-05-31', difference: -5000 }])
  })
  test('an opening balance nobody confirmed is never contradicted', async () => {
    const report = await put(statement({ confidence: 0.5 }), create)
    expect(report.accounts[0]).toMatchObject({ startKnown: false })
    expect(report.warnings.join()).toContain('opening balance')
    await start()
    expect((await put(statement({ confidence: 0.5 }, -10_000), create)).accounts[0]).toMatchObject({ startKnown: true, after: 90_000 })
  })
})

test('files of investment and retirement accounts suggest the account that already has their rows', async () => {
  const fund = { symbol: 'FND', name: 'Fund' }
  const kinds: Partial<SourceBatch>[] = [
    { activities: [act('2026-03-02', 'contribution', { cash: 50_000, contribution: 'employer-match' }), act('2026-03-16', 'contribution', { cash: 9000 })] },
    { activities: [act('2026-03-02', 'transfer-in', { security: fund, quantity: '2', cash: 0 })] },
    { holdings: [{ security: fund, date: '2026-03-31', quantity: '10', original: {} }] },
    { retirement: [{ asOf: '2026-03-31', vestedBalance: 500, original: {} }] },
    { balances: [{ date: '2026-03-31', balance: 123_456, role: 'closing', original: {} }] },
  ]
  for (const b of kinds) {
    await start()
    const file1 = batch({ accounts: [{ externalId: 'file:a', name: 'contributions.csv', kind: 'investment' }], ...b })
    const id = (await put(file1, { 'file:a': { create: { kind: 'investment', name: 'Plan' } } })).accounts[0].accountId
    const again = await planImport({ ...file1, accounts: [{ ...file1.accounts[0], externalId: 'file:b' }] }, file(), {}, at)
    expect(again.accounts[0], Object.keys(b)[0]).toMatchObject({ state: 'suggested', accountId: id })
  }
})

describe('removals', () => {
  const two = [{ externalId: 'A', name: 'Bank A' }, { externalId: 'B', name: 'Bank B' }]
  const choices = { ...into('chk', 'A'), ...into('sav', 'B') }
  test('stay inside the account of the file that asks for them', async () => {
    await put(batch({ accounts: [two[0]], transactions: [row('2026-03-01', -100, 'Shop', { account: 'A', externalId: '1001' })] }), into('chk', 'A'))
    const correction = batch({ accounts: [two[1]], removed: ['1001'], removedAccounts: ['B'] })
    expect((await put(correction, into('sav', 'B'))).counts).toMatchObject({ removed: 0, duplicates: 1 })
    // Both accounts in one file, and a file that does not say.
    expect((await put({ ...correction, accounts: two }, choices)).counts).toMatchObject({ removed: 0 })
    expect((await put({ ...correction, removedAccounts: undefined }, into('sav', 'B'))).counts).toMatchObject({ removed: 0 })
    expect(txs()).toHaveLength(1)
    // A new row with that number in the other account does not protect it either.
    const own = batch({ accounts: two, removed: ['1001'], removedAccounts: ['A'], transactions: [row('2026-03-01', -100, 'X', { account: 'B', externalId: '1001' })] })
    expect((await put(own, choices)).counts).toMatchObject({ removed: 1, created: 1 })
  })

  test('ask when the number was used more than once', async () => {
    for (const month of ['03', '05']) await put(batch({ accounts: [two[0]], transactions: [row(`2026-${month}-01`, -100, 'Shop', { account: 'A', externalId: '1' })] }), into('chk', 'A'))
    const plan = await planImport(batch({ accounts: [two[0]], removed: ['1'], removedAccounts: ['A'] }), file(), into('chk', 'A'), at)
    expect(actions(plan)).toEqual(['review:repeated-id'])
  })

  test('never delete an entry typed by hand that the source only confirmed', async () => {
    await start({ sourceAccounts: [source()], transactions: [tx({ id: 'typed', date: '2026-03-01', amount: 100, payee: 'Shop' })] })
    await sync({ transactions: [t('1', '2026-03-01', -100, 'Shop')] })
    const r = await sync({ removed: ['1'] })
    expect(r.report.counts).toMatchObject({ removed: 0, review: 1 })
    expect(txs()).toHaveLength(1)
  })
})

describe('one pending entry that posts as several', () => {
  beforeEach(() => start({ sourceAccounts: [source()] }))
  const p = t('p', '2026-03-01', -4000, 'Shop hold', { pending: true })
  const [a, b] = [t('q1', '2026-03-02', -2500, 'Shop', { replaces: 'p' }), t('q2', '2026-03-02', -1500, 'Shop', { replaces: 'p' })]
  test('one row takes its place and the rest are new', async () => {
    await sync({ transactions: [p] })
    const id = txs()[0].id
    await sync({ transactions: [a, b], removed: ['p'] })
    expect(txs().map((x) => [x.amount, x.status]).sort()).toEqual([[1500, 'cleared'], [2500, 'cleared']])
    expect(txs().find((x) => x.amount === 2500)!.id).toBe(id)
    expect((await sync({ transactions: [a, b] })).report.counts).toMatchObject({ created: 0, updated: 0, duplicates: 2 })
  })
  test('also when they post on different days', async () => {
    await sync({ transactions: [p] })
    await sync({ transactions: [a], removed: ['p'] })
    await sync({ transactions: [b] })
    expect(balance('chk')).toBe(100_000 - 4000)
  })
  test('when the user split or reconciled it, all of them wait, and the total stays right', async () => {
    const changes = [{ status: 'reconciled' as const }, { splits: [{ id: 'a', categoryId: 'food', amount: 1000 }, { id: 'b', categoryId: 'home', amount: 3000 }] }]
    for (const change of changes) for (const days of [[[a, b]], [[a], [b]], [[b], [a]]]) {
      await start({ sourceAccounts: [source()] })
      await sync({ transactions: [p] })
      await useLedger.getState().commit('Edit', [write('transactions', { ...txs()[0], ...change })])
      for (const [i, rows] of days.entries()) await sync({ transactions: rows, removed: i ? [] : ['p'] })
      expect([txs().map((x) => x.amount), balance('chk')]).toEqual([[4000], 96_000])
      const waiting = await heldRows()
      expect(waiting.length).toBeGreaterThan(0)
      // Asked once.
      await sync({ transactions: days.flat() })
      expect(await heldRows()).toHaveLength(waiting.length)
    }
  })
})
