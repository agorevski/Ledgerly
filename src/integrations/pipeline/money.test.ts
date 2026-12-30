import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { put as write } from '@/core/ledger'
import { readCold, useLedger } from '@/core/store'
import type { Activity, Rule, SourceRecord } from '@/core/types'
import { cashDuplicates, investmentBook, onlyAccount, positions, quantityChecks } from '@/engine'
import { account, tx } from '@/engine/fixtures'
import { act, actions, at, balance, base, batch, file, into, now, put, row, rows, save, start, TODAY, txs } from './fixtures'
import { correctCategory } from '@/data/edits'
import {
  applyImport, balanceConflicts, heldRows, holdingFacts, planImport, previewImport, recognise, reconcileBalance, setPrimarySource, storeSync, type ImportRule,
} from './index'
import { buildSteps, type BuildInput } from './build'
import { planSteps } from './plan'
import { runSteps } from './steps'
import type { PlanInput } from './types'
import { cleanPayee } from './text'

beforeEach(() => start())

const planBatch = (input: PlanInput) => runSteps(planSteps(input))
const buildImport = (input: BuildInput) => runSteps(buildSteps(input))
/** Every stated balance of an account compared with the ledger, newest first. */
const reconciliationOf = async (accountId: string) => {
  const data = now()
  const mine = new Set(data.sourceAccounts.filter((s) => s.accountId === accountId).map((s) => s.id))
  const held = (await heldRows()).flatMap((r) => {
    const row = r.item as { date: string; amount?: number }
    return r.kind === 'transaction' && mine.has(r.sourceAccountId ?? '') && row.amount ? [{ accountId, date: row.date, amount: row.amount }] : []
  })
  const facts = await holdingFacts(accountId)
  const own = { ...onlyAccount(data, accountId), balanceSnapshots: data.balanceSnapshots.filter((s) => s.accountId === accountId) }
  return own.balanceSnapshots.filter((s) => !s.id.startsWith('opening-')).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).map((s) => reconcileBalance(own, s, held, facts))
}

describe('transfers between owned accounts', () => {
  test('the two sides join, whichever comes first, and count neither as income nor as spending', async () => {
    await put(rows(row('2026-03-01', -30_000, 'Online transfer to savings')))
    const report = await put(rows(row('2026-03-03', 30_000, 'Transfer from checking')), into('sav'))
    expect(report).toMatchObject({ transfers: 1, counts: { updated: 1, created: 0 } })
    expect(txs()).toMatchObject([{ type: 'transfer', accountId: 'chk', toAccountId: 'sav', amount: 30_000, date: '2026-03-01' }])
    expect([balance('chk'), balance('sav')]).toEqual([70_000, 130_000])
    for (const id of ['chk', 'sav']) {
      const again = await put(id === 'chk' ? rows(row('2026-03-01', -30_000, 'Online transfer to savings')) : rows(row('2026-03-03', 30_000, 'Transfer from checking')), into(id))
      expect(again.counts).toMatchObject({ duplicates: 1, created: 0, updated: 0 })
    }
  })

  test('card and loan payments in one import, including equal ones on one day', async () => {
    const b = batch({
      accounts: ['a', 'c', 'l'].map((externalId) => ({ externalId, name: externalId })),
      transactions: [
        row('2026-03-01', -5000, 'CARD CREDIT CRD AUTOPAY', { account: 'a' }), row('2026-03-01', -5000, 'CARD CREDIT CRD AUTOPAY', { account: 'a' }), row('2026-03-05', -90_000, 'LOAN PMT', { account: 'a' }),
        row('2026-03-02', 5000, 'PAYMENT THANK YOU', { account: 'c' }), row('2026-03-02', 5000, 'PAYMENT THANK YOU', { account: 'c' }), row('2026-03-06', 90_000, 'Payment received', { account: 'l' }),
      ],
    })
    const report = await put(b, { ...into('chk', 'a'), ...into('card', 'c'), ...into('loan', 'l') })
    expect(report).toMatchObject({ transfers: 3, counts: { created: 6 } })
    expect(txs().map((t) => [t.type, t.toAccountId, t.classification])).toEqual([['transfer', 'card', undefined], ['transfer', 'card', undefined], ['transfer', 'loan', 'loan-payment']])
    expect([balance('chk'), balance('card'), balance('loan')]).toEqual([0, -10_000, -410_000])
  })

  test('uncertain pairs are saved apart', async () => {
    await put(rows(row('2026-03-01', -5000, 'Garage')))
    const plan = await planImport(rows(row('2026-03-01', 5000, 'Cheque'), row('2026-03-10', -700, 'Transfer to savings')), file(), into('sav'), at)
    expect(plan.items[0].transfer).toMatchObject({ state: 'possible', accountId: 'chk' })
    await save(plan)
    expect(txs().filter((t) => t.type === 'transfer')).toEqual([])
  })

  test('an edited or ambiguous counterpart is never changed by itself, but can be chosen', async () => {
    await start({ transactions: [tx({ id: 'mine', date: '2026-03-01', amount: 5000, payee: 'Transfer', categoryId: 'food' })] })
    const b = rows(row('2026-03-02', 5000, 'Transfer from checking'))
    const plan = await planImport(b, file(), into('sav'), at)
    expect(plan.items[0].transfer?.state).toBe('possible')
    await save(plan, { items: { 'transaction:0': { do: 'pair', with: 'mine' } } })
    expect(txs()).toMatchObject([{ id: 'mine', type: 'transfer', toAccountId: 'sav' }])
    expect(txs()[0].categoryId).toBeUndefined()
  })

  test('a transfer typed by hand is confirmed by both files', async () => {
    await start({ transactions: [tx({ id: 't', date: '2026-03-01', type: 'transfer', amount: 5000, accountId: 'chk', toAccountId: 'sav', payee: 'To savings' })] })
    expect((await put(rows(row('2026-03-02', -5000, 'Transfer to SAV')))).matched).toBe(1)
    expect((await put(rows(row('2026-03-02', 5000, 'Transfer from CHK')), into('sav'))).matched).toBe(1)
    expect(txs()).toHaveLength(1)
  })
})

describe('known balances', () => {
  test('history before the opening date keeps the balance, and a new account starts from what was stated', async () => {
    await put(rows(row('2025-11-01', 250_000, 'Payroll'), row('2025-12-01', -50_000, 'Rent')), into('chk'), { openings: { chk: 'included' } })
    expect(balance('chk')).toBe(100_000)
    expect(balance('chk', '2025-11-30')).toBe(150_000)

    const b = batch({
      accounts: [{ externalId: 'new', name: 'Joint' }],
      transactions: [row('2026-05-10', -2500, 'Shop', { account: 'new' }), row('2026-06-02', 10_000, 'Gift', { account: 'new' })],
      balances: [{ account: 'new', date: '2026-05-31', balance: 40_000, role: 'closing', original: {} }],
    })
    const plan = await planImport(b, file(), {}, at)
    expect(plan.undecided).toEqual(['new'])
    expect((await applyImport(plan, {}, at)).status).toBe('undecided')
    const report = await put(b, { new: { create: { kind: 'checking' } } })
    const id = report.accounts[0].accountId
    expect([balance(id), balance(id, '2026-05-31')]).toEqual([50_000, 40_000])
    expect(report.reconciliations).toMatchObject([{ difference: 0 }])
    // Older history arrives later: the stated balance still holds, without asking.
    await put(batch({ accounts: b.accounts, transactions: [row('2026-02-01', -9999, 'Old', { account: 'new' })] }), {})
    expect([balance(id), balance(id, '2026-05-31')]).toEqual([50_000, 40_000])
  })

  test('an account known only from its opening balance agrees with it', async () => {
    const b = batch({
      accounts: [{ externalId: 'new', name: 'Statement' }], transactions: [row('2026-05-10', -2500, 'Shop', { account: 'new', confidence: 0.5 })],
      balances: [{ account: 'new', date: '2026-05-01', balance: 40_000, role: 'opening', original: {} }, { account: 'new', date: '2026-05-31', balance: 37_500, role: 'closing', original: {}, confidence: 0.5 }],
    })
    const report = await put(b, { new: { create: { kind: 'checking' } } })
    expect(report.reconciliations).toMatchObject([{ date: '2026-04-30', stated: 40_000, calculated: 40_000, difference: 0, causes: [] }])
    // Days before that are still unknown.
    await put(batch({ accounts: b.accounts, balances: [{ account: 'new', date: '2026-03-31', balance: 9000, role: 'closing', original: {} }] }), {})
    expect((await reconciliationOf(report.accounts[0].accountId)).map((r) => [r.date, r.difference, r.causes[0]?.kind])).toEqual([['2026-04-30', 0, undefined], ['2026-03-31', 9000, 'before-opening']])
  })

  test('a doubtful opening balance asks, and a stated balance recommends the answer', async () => {
    await start({ accounts: [account({ id: 'chk', kind: 'checking', openingBalance: 0, openingDate: '2026-06-01' })] })
    const b = batch({ transactions: [row('2026-05-01', 7000, 'Pay')], balances: [{ date: '2026-06-15', balance: 7000, role: 'closing', original: {} }] })
    const plan = await planImport(b, file(), into('chk'), at)
    const preview = await previewImport(plan, {}, at)
    expect(preview.missing.openings).toEqual([])
    expect((await save(plan)).accounts[0].after).toBe(7000)

    await start({ transactions: [tx({ date: '2026-02-01', amount: 100 })] })
    const doubt = await planImport(batch({ transactions: [row('2025-12-01', 5000, 'Pay')], balances: [{ date: '2026-03-01', balance: 104_900, role: 'closing', original: {} }] }), file(), into('chk'), at)
    const { openings, missing } = await previewImport(doubt, {}, at)
    expect(missing.openings).toEqual(['chk'])
    expect(openings).toMatchObject([{ doubt: 'in-use', recommended: 'added' }])
  })

  test('discrepancies are explained', async () => {
    await start({ transactions: [
      tx({ id: 'p', date: '2026-03-05', amount: 700, status: 'pending' }), tx({ id: 'd1', date: '2026-04-05', amount: 1500, payee: 'Gym' }), tx({ id: 'd2', date: '2026-04-06', amount: 1500, payee: 'Gym' }),
    ] })
    const close = (date: string, amount: number) => batch({ balances: [{ date, balance: amount, role: 'closing', original: {} }] })
    const kinds = async (b: ReturnType<typeof close>) => (await put(b)).reconciliations[0].causes.map((c) => c.kind)
    expect(await kinds(close('2026-02-28', 100_000))).toEqual([])
    expect(await kinds(close('2026-03-31', 99_300))).toEqual(['pending', 'since'])
    expect(await kinds(close('2026-04-30', 98_500))).toContain('duplicate')
    expect(await kinds(close('2026-05-31', 90_000))).toEqual(['since'])
    // An amount that waits for review explains the gap.
    await start()
    await put(batch({ transactions: [row('2026-03-01', -4000, 'Blurry', { confidence: 0.5 })], balances: [{ date: '2026-03-31', balance: 96_000, role: 'closing', original: {} }] }))
    expect((await reconciliationOf('chk'))[0].causes[0]).toMatchObject({ kind: 'missing-row', held: 1 })
  })

  test('sources that disagree about a day follow the main source of the account', async () => {
    await start({ sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'acc', accountId: 'chk', name: 'C', lastSeenAt: 1 }] })
    await put(batch({ balances: [{ date: TODAY, balance: 100_000, role: 'closing', original: {} }] }))
    await storeSync({ connection: now().connections[0], batch: batch({ accounts: [{ externalId: 'acc', name: 'C', balance: 98_000 }] }) }, at)
    expect(balanceConflicts(now(), 'chk')).toMatchObject([{ date: TODAY, preferred: { source: 'statement' } }])
    await setPrimarySource('chk', 'bank')
    expect(balanceConflicts(now(), 'chk')).toMatchObject([{ preferred: { source: 'provider' }, others: [{ source: 'statement' }] }])
  })
})

describe('classification', () => {
  const categories = [...base().categories, ...(['salary', 'interest-income', 'dividends'] as const).map((id) => ({ id, name: id, kind: 'income' as const, icon: '', color: '' })), ...['taxes', 'interest-fees', 'shopping'].map((id) => ({ id, name: id, kind: 'expense' as const, icon: '', color: '' }))]
  const classify = async (list: ReturnType<typeof row>[], rules: ImportRule[] = [], id = 'chk') => {
    await start({ categories, rules: rules as Rule[] })
    return (await planImport(rows(...list), file(), into(id), at)).items.map((i) => (i.draft!.table === 'transactions' ? [i.draft!.row.type, i.draft!.row.categoryId, i.draft!.row.classification] : i.draft!.row.kind))
  }

  test('recognises the kinds of movement from their wording', async () => {
    expect(await classify([
      row('2026-03-01', 500_000, 'ACME PAYROLL'), row('2026-03-02', 120, 'INTEREST PAID'), row('2026-03-03', -3500, 'OVERDRAFT FEE'), row('2026-03-04', -80_000, 'IRS USATAXPYMT'),
      row('2026-03-05', -90_000, 'MORTGAGE PMT'), row('2026-03-06', 900, 'DIVIDEND XYZ'), row('2026-03-07', -1000, 'Transfer to someone'), row('2026-03-08', -1500, 'City Taxi'), row('2026-03-09', 700, 'Mystery'),
    ])).toEqual([
      ['income', 'salary', undefined], ['income', 'interest-income', 'interest'], ['expense', 'interest-fees', 'fee'], ['expense', 'taxes', 'tax'],
      ['expense', undefined, 'loan-payment'], ['income', 'dividends', 'dividend'], ['expense', undefined, 'transfer'], ['expense', undefined, undefined], ['income', undefined, undefined],
    ])
  })

  test('rules run in order, with conditions, before anything built in', async () => {
    const rules: ImportRule[] = [
      { id: '1', match: 'costco', categoryId: 'shopping' },
      { id: '2', match: '', categoryId: 'food', order: 1, when: { payee: { op: 'starts', value: 'costco' }, amount: { max: 2000 }, direction: 'out', accountIds: ['chk'] } },
      { id: '3', match: '', categoryId: 'taxes', when: { description: { op: 'contains', value: 'ref 99' } }, classification: 'tax' },
    ]
    const list = [row('2026-03-01', -1500, 'COSTCO GAS'), row('2026-03-02', -9000, 'COSTCO WHSE'), row('2026-03-03', 500, 'COSTCO WHSE'), row('2026-03-04', -5, 'Post', { memo: 'REF 99' })]
    expect(await classify(list, rules)).toEqual([['expense', 'food', undefined], ['expense', 'shopping', undefined], ['expense', 'shopping', undefined], ['expense', 'taxes', 'tax']])
    expect((await classify([list[0]], rules, 'sav'))[0]).toEqual(['expense', 'shopping', undefined])
  })

  test('a correction is remembered, and choices already made stay', async () => {
    await start({ categories })
    await put(rows(row('2026-03-01', -100, 'Blue Door #12'), row('2026-03-02', -100, 'Interest charge')))
    const [a, b] = txs()
    await correctCategory([a.id], 'home')
    // An ordinary edit teaches as well, although the automatic choice was made more often.
    await useLedger.getState().commit('Edit', [write('transactions', { ...b, categoryId: 'food' })])
    await put(rows(row('2026-03-01', -100, 'Blue Door #12'), row('2026-04-01', -300, 'Blue Door #77'), row('2026-04-02', -300, 'Interest charge')))
    expect(txs().map((t) => t.categoryId)).toEqual(['home', 'food', 'home', 'food'])
    useLedger.getState().undo()
  })

  test('the wizard can edit a row, and later updates respect that', async () => {
    await start({ sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'acc', accountId: 'chk', name: 'C', lastSeenAt: 1 }] })
    const b = (amount: number, payee: string) => batch({ accounts: [{ externalId: 'acc', name: 'C' }], transactions: [row('2026-03-01', amount, payee, { account: 'acc', externalId: '1' })] })
    await put(b(-100, 'XYZ 1'), {}, { items: { 'transaction:0': { do: 'import', edits: { payee: 'Nice name', categoryId: 'food' } } } }, { connectionId: 'bank', kind: 'sync' })
    await put(b(-150, 'XYZ 2'), {}, undefined, { connectionId: 'bank', kind: 'sync' })
    expect(txs()).toMatchObject([{ payee: 'Nice name', categoryId: 'food', amount: 150 }])
  })
})

describe('hostile files', () => {
  test('thousands of equal rows are matched one to one, in time that grows with their number', async () => {
    const N = 20_000
    const many = (n: number, date: string, amount: number, more = {}) => Array.from({ length: n }, () => row(date, amount, 'Transfer', more))
    const data = base()
    const plan = (transactions: ReturnType<typeof row>[], d = data, known: SourceRecord[] = []) => planBatch({ batch: rows(...transactions), source: file(), data: d, known, today: TODAY, choices: into('chk') })
    const count = (p: ReturnType<typeof plan>) => p.items.reduce<Record<string, number>>((n, i) => ({ ...n, [i.action]: (n[i.action] ?? 0) + 1 }), {})
    const started = performance.now()
    // One reference for every row is no reference.
    const same = many(N, '2026-03-02', -450, { externalId: '0' })
    const first = plan(same)
    expect(count(first)).toEqual({ create: N })
    const built = buildImport({ plan: first, data, known: [], now: 1 })
    const known = built.changes.flatMap((c) => (c.table === 'sourceRecords' ? [c.row as SourceRecord] : []))
    expect(count(plan(same, built.next, known))).toEqual({ duplicate: N })
    const moved = plan(many(N, '2026-03-03', -450).map((r) => ({ ...r, description: 'Transfer to X' })), built.next)
    expect(count(moved)).toEqual({ review: N })
    expect(new Set(moved.items.map((i) => i.candidates![0].id)).size).toBe(N)
    const both = planBatch({
      batch: batch({ accounts: [{ externalId: 'a', name: 'a' }, { externalId: 'b', name: 'b' }], transactions: [...many(N, '2026-03-02', -450, { account: 'a' }), ...many(N, '2026-03-02', 450, { account: 'b' })] }),
      source: file(), data, known: [], today: TODAY, choices: { ...into('chk', 'a'), ...into('sav', 'b') },
    })
    expect(new Set(both.items.map((i) => i.transfer?.state === 'certain' && i.transfer.key)).size).toBe(2 * N)
    expect(performance.now() - started).toBeLessThan(20_000)
  }, 60_000)

  test('a very long description is recognised quickly', () => {
    const started = performance.now()
    for (const word of ['vanguard ', 'credit card ', 'online payment- ', 'service ', '-', ' ref 12345678 x']) {
      const subject = { payee: '', description: word.repeat(200_000), amount: -1 }
      recognise(subject)
      cleanPayee(undefined, subject.description)
    }
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('investments', () => {
  const fund = { symbol: 'FND', name: 'Fund', kind: 'etf' as const }
  const held = (quantity: string | undefined, date: string, more = {}) => ({ security: fund, date, original: {}, ...(quantity ? { quantity } : {}), ...more })
  const shares = (date = TODAY) => positions(now(), date).map((p) => [p.holding.symbol, p.quantity, p.basis]).sort()

  test('activity, prices and holdings are written exactly, and repeating them changes nothing', async () => {
    const b = batch({
      activities: [
        act('2026-03-01', 'transfer-in', { cash: 100_000, description: 'Deposit' }), act('2026-03-02', 'buy', { security: fund, quantity: '3.333333', price: '100.01', fee: 100, cash: -33_437 }),
        act('2026-03-10', 'dividend', { security: fund, cash: 250, capitalGain: 'long' }), act('2026-03-11', 'reinvest', { security: fund, quantity: '0.5', price: '100', cash: 0 }), act('2026-04-01', 'split', { security: fund, ratio: '2' }),
      ],
      holdings: [held('7.666666', '2026-05-31', { price: '51.5', value: 39_483 })],
    })
    const report = await put(b, into('inv'))
    expect(report).toMatchObject({ counts: { created: 6 }, quantities: [] })
    expect(shares()).toEqual([['FND', '7.666666', 'known']])
    expect(now().holdings[0].prices).toEqual([{ date: '2026-05-31', price: 5150 }])
    expect(investmentBook(now()).issues).toEqual([])
    expect(balance('inv')).toBe(100_000 - 33_437 + 250 + 39_483)
    expect(reconcileBalance(now(), { accountId: 'inv', date: '2026-05-31', source: 'statement', balance: 106_796 }))
      .toMatchObject({ calculated: 106_296, difference: 500 })
    const before = now()
    expect((await put(b, into('inv'))).counts).toMatchObject({ created: 0, duplicates: 6 })
    expect([now().activities.length, now().holdings.length, now().securities.length]).toEqual([before.activities.length, 1, 1])
  })

  test('a first statement creates positions, with the cost only where it is stated, and cash from the total', async () => {
    const b = batch({
      accounts: [{ externalId: 'b', name: 'Brokerage', kind: 'investment' }],
      holdings: [
        { ...held('10', '2026-05-31', { value: 100_000, costBasis: 80_000 }), account: 'b' }, { account: 'b', security: { symbol: 'NOC', name: 'No cost' }, date: '2026-05-31', quantity: '1', value: 5000, original: {} },
      ],
      balances: [{ account: 'b', date: '2026-05-31', balance: 112_345, role: 'closing', original: {} }],
    })
    const report = await put(b, { b: { create: { kind: 'investment' } } })
    expect(shares()).toEqual([['FND', '10', 'known'], ['NOC', '1', 'unknown']])
    expect(balance(report.accounts[0].accountId)).toBe(112_345)
    expect(report.reconciliations[0].difference).toBe(0)

    // The next statement shows more shares and nothing says how they arrived.
    const next = await put(batch({ accounts: b.accounts, holdings: [{ ...held('12', '2026-06-29', { value: 120_000 }), account: 'b' }] }), {})
    expect(shares()[0]).toEqual(['FND', '12', 'partial'])
    expect(next.warnings.join()).toContain('unknown cost')
    // An older statement is a fact about the past, not a change.
    await put(batch({ accounts: b.accounts, holdings: [{ ...held('9', '2026-04-30'), account: 'b' }] }), {})
    expect(shares()[0][1]).toBe('12')
    expect(quantityChecks(now(), await holdingFacts(report.accounts[0].accountId)).filter((c) => !c.matches).map((c) => c.fact.date)).toEqual(['2026-04-30'])
  })

  test('shares held before the imported history are worked out, and a mismatch later is only reported', async () => {
    const b = batch({ activities: [act('2026-03-02', 'sell', { security: fund, quantity: '4', cash: 40_000 }), act('2026-04-01', 'split', { security: fund, ratio: '3' })], holdings: [held('18', '2026-05-31', { value: 180_000 })] })
    await put(b, into('inv'))
    expect(shares()).toEqual([['FND', '18', 'unknown']])
    expect(now().activities.find((a) => a.id.startsWith('position-'))).toMatchObject({ quantity: '10', date: '2026-03-01' })
    const report = await put(batch({ holdings: [held('20', '2026-06-20')] }), into('inv'))
    expect(report.quantities).toMatchObject([{ stated: '20', calculated: '18' }])
    expect(shares()[0][1]).toBe('18')
  })

  test('cash stated in the file gives the starting cash of a new account', async () => {
    const b = batch({
      accounts: [{ externalId: 'f', name: 'Fidelity', kind: 'investment' }],
      activities: [act('2026-03-02', 'transfer-in', { account: 'f', cash: 500_000 }), act('2026-03-03', 'buy', { account: 'f', security: fund, quantity: '20', price: '100', cash: -200_000 })],
      holdings: [{ account: 'f', security: { name: 'Cash', kind: 'cash' }, date: '2026-03-03', value: 310_000, original: {} }],
    })
    const [a] = (await put(b, { f: { create: { kind: 'investment' } } })).accounts
    expect(a.startKnown).toBe(true)
    expect([now().accounts.find((x) => x.id === a.accountId)!.openingBalance, balance(a.accountId, '2026-03-02')]).toEqual([10_000, 510_000])
  })

  test('values without shares, cash rows and pending activity never become positions', async () => {
    const b = batch({ holdings: [
      held(undefined, '2026-05-31', { value: 5000 }), { security: { name: 'Cash', kind: 'cash' }, date: '2026-05-31', value: 700, original: {} }, { security: { name: 'Pending Activity' }, date: '2026-05-31', value: 90, confidence: 0.5, original: {} },
    ] })
    const report = await put(b, into('inv'))
    expect(report.counts).toMatchObject({ created: 2, review: 1 })
    expect(report.warnings.join()).toContain('no number of shares')
    expect(now().activities).toEqual([])
    expect(balance('inv')).toBe(700)
    expect((await readCold()).sourceRecords.map((r) => (r.applied as { value?: number }).value)).toContain(5000)
  })

  test('money moved in is one transfer whichever side arrives first, and dividends are never counted twice', async () => {
    await put(batch({ activities: [act('2026-03-02', 'contribution', { cash: 50_000 }), act('2026-03-05', 'contribution', { cash: 9000, contribution: 'employer-match' })] }), into('inv'))
    await put(rows(row('2026-03-01', -50_000, 'IRA contribution'), row('2026-03-05', -9000, 'Transfer out')))
    expect(txs().filter((t) => t.type === 'transfer')).toMatchObject([{ accountId: 'chk', toAccountId: 'inv', amount: 50_000, classification: 'contribution' }])
    expect(now().activities).toMatchObject([{ contribution: 'employer-match' }])
    expect(balance('inv')).toBe(59_000)
    expect((await put(batch({ activities: [act('2026-03-02', 'contribution', { cash: 50_000 })] }), into('inv'))).counts.duplicates).toBe(1)

    // A bank-style file for the same account describes a dividend: it is stored as investment activity.
    await put(rows(row('2026-04-01', 500, 'DIVIDEND FND')), into('inv'))
    expect(now().activities).toHaveLength(2)
    const plan = await planImport(batch({ activities: [act('2026-04-02', 'dividend', { security: fund, cash: 500 })] }), file(), into('inv'), at)
    expect(actions(plan)).toEqual(['review:possible'])
    expect(cashDuplicates(now())).toEqual([])
  })

  test('a purchase entered by hand, a foreign amount and a missing amount are asked about', async () => {
    const typed: Activity = { id: 't', accountId: 'inv', holdingId: 'h', date: '2026-03-01', kind: 'buy', quantity: '2', price: '10', fee: 0, cash: -2000, createdAt: 0 }
    await start({ holdings: [{ id: 'h', accountId: 'inv', symbol: 'FND', name: 'Fund', assetClass: 'other', color: '', prices: [] }], activities: [typed] })
    const b = batch({ activities: [
      act('2026-03-02', 'buy', { security: fund, quantity: '2', cash: -2000 }), act('2026-03-05', 'dividend', { cash: 100, currency: 'EUR' }), act('2026-03-06', 'fee', { description: 'Fee' }),
    ] })
    const plan = await planImport(b, file(), into('inv'), at)
    expect(actions(plan)).toEqual(['review:possible', 'review:currency', 'review:missing-cash'])
    const decide = (cash?: number) => ({ items: { 'activity:0': { do: 'match' as const, targetId: 't' }, 'activity:1': { do: 'import' as const, edits: cash === undefined ? {} : { cash } } } })
    expect(await applyImport(plan, decide(), at)).toMatchObject({ status: 'undecided', missing: { items: ['activity:1'] } })
    await save(plan, decide(110))
    expect(now().activities.find((a) => a.id !== 't')).toMatchObject({ kind: 'dividend', cash: 110 })
    expect(now().activities).toContainEqual(typed)
  })

  test('adding holdings to an account whose balance already counts them asks first', async () => {
    await start({ accounts: [account({ id: 'inv', kind: 'investment', openingBalance: 100_000, openingDate: '2026-01-01' })] })
    const plan = await planImport(batch({ holdings: [held('10', '2026-05-31', { value: 90_000 })] }), file(), into('inv'), at)
    expect((await previewImport(plan, {}, at)).openings).toMatchObject([{ doubt: 'holdings', outcomes: { included: { today: 100_000 }, added: { today: 190_000 } } }])
    await save(plan, { openings: { inv: 'included' } })
    expect(balance('inv')).toBe(100_000)
  })

  test('vesting facts are stored as imported, and absent ones stay absent', async () => {
    const b = batch({ retirement: [{ asOf: '2026-05-31', vestedRatio: '0.4', vestingSchedule: [{ years: 1, ratio: '0.2' }], sources: [{ source: 'employer-match', balance: 5 }], original: {} }] })
    const report = await put(b, into('inv'))
    expect(now().retirementDetails).toMatchObject([{ origin: 'imported', vestedRatio: '0.4', vestingSchedule: [{ years: 1, ratio: '0.2' }] }])
    expect(now().retirementDetails[0].vestedBalance).toBeUndefined()
    expect(report.warnings.join()).toContain('original record')
  })
})

describe('which way shares moved', () => {
  const security = (symbol: string) => ({ symbol, name: symbol })
  const held = () => Object.fromEntries(now().holdings.map((h) => [h.symbol, investmentBook(now()).holdings.get(h.id)!.held.toNumber()]))
  const buys = [act('2026-02-01', 'buy', { security: security('TGT'), quantity: '50', price: '10', cash: -50_000 }), act('2026-02-01', 'buy', { security: security('ACQ'), quantity: '100', price: '10', cash: -100_000 })]
  const merger = (target: object, acquirer: object) => batch({ activities: [act('2026-03-01', 'merger', { security: security('TGT'), quantity: '50', cash: 0, ...target }), act('2026-03-01', 'merger', { security: security('ACQ'), quantity: '25', cash: 0, ...acquirer })] })

  test('a merger into a holding that is already there adds its shares', async () => {
    await put(batch({ activities: buys }), into('inv'))
    await put(merger({ quantity: '-50' }, { direction: 'in' }), into('inv'))
    expect(held()).toEqual({ TGT: 0, ACQ: 125 })
  })
  test('without a direction it waits for the user, and nothing is removed meanwhile', async () => {
    await put(batch({ activities: buys }), into('inv'))
    const plan = await planImport(merger({}, {}), file(), into('inv'), at)
    expect(actions(plan)).toEqual(['review:direction', 'review:direction'])
    await expect(save(plan, { items: { 'activity:0': { do: 'import' } } })).rejects.toThrow('activity:0')
    await save(plan, { items: { 'activity:0': { do: 'import', edits: { direction: 'out' } }, 'activity:1': { do: 'import', edits: { direction: 'in' } } } })
    expect(held()).toEqual({ TGT: 0, ACQ: 125 })
    const odd = await planImport(batch({ activities: [act('2026-04-01', 'transfer-in', { security: security('ACQ'), quantity: '-5' }), act('2026-04-02', 'spin-off', { security: security('ACQ'), quantity: '-5', cash: 0 }), act('2026-04-03', 'split', { security: security('ACQ'), quantity: '5', cash: 0 })] }), file(), into('inv'), at)
    expect(actions(odd)).toEqual(['review:direction', 'review:direction', 'review:direction'])
  })
  test('rows stored before directions were kept get one when the source sends them again', async () => {
    await put(batch({ activities: buys }), into('inv'))
    await start({ ...now(), sourceAccounts: [{ id: 's', connectionId: 'bank', externalId: 'i', accountId: 'inv', name: 'I', lastSeenAt: 1 }] })
    const sent = (direction?: 'out') => batch({ accounts: [{ externalId: 'i', name: 'I' }], activities: [act('2026-03-01', 'merger', { account: 'i', externalId: 'm', security: security('TGT'), quantity: '50', cash: 0, direction: 'out' })].map((a) => ({ ...a, direction })) })
    const { batchId } = await storeSync({ connection: now().connections[0], batch: sent('out') }, at)
    const stored = now().activities.find((a) => a.batchId === batchId)!
    const { direction: _d, ...old } = stored
    await useLedger.getState().commit('Old', [write('activities', old), ...(await readCold()).sourceRecords.filter((r) => r.targetId === stored.id).map((r) => write('sourceRecords', { ...r, applied: { row: old, source: (({ direction: _x, ...rest }) => rest)((r.applied as { source: { direction?: string } }).source) } }))])
    await storeSync({ connection: now().connections[0], batch: sent('out') }, at)
    expect(now().activities.find((a) => a.id === stored.id)!.direction).toBe('out')
  })
})
