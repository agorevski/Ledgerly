import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { put as write } from '@/core/ledger'
import { useLedger } from '@/core/store'
import { tradeToActivity } from '@/core/legacy'
import type { Activity, Holding, Transaction } from '@/core/types'
import { balanceAt, investmentBook } from '@/engine'
import { account, tx } from '@/engine/fixtures'
import { act, balance, base, batch, checked, file, into, now, put, row, start, TODAY } from './fixtures'
import { applyMerge, applyRollback, previewMerge, type MergeOptions, type MergePlan } from './index'
import { same } from './equal'

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}
type Next = () => number
const pick = <T>(next: Next, list: readonly T[]) => list[Math.floor(next() * list.length)]
const some = <T extends object>(next: Next, chance: number, value: T): Partial<T> => (next() < chance ? value : {})
const DAYS = ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02', '2026-03-06']
const OTHERS = ['sav', 'card', 'loan']
const SYMBOLS = ['AAA', 'BBB'] as const

let n = 0
const bankRow = (next: Next, accountId: string): Transaction => {
  const amount = pick(next, [100, 250, 1000])
  const common = { id: `own${++n}`, date: pick(next, DAYS), amount, payee: pick(next, ['Shop', 'Payment', 'To savings']), ...some(next, 0.4, { notes: `note ${pick(next, [1, 2])}` }), ...some(next, 0.4, { tags: [pick(next, ['x', 'y', 'z'])] }), ...some(next, 0.2, { status: 'reconciled' as const }) }
  if (next() < 0.35) {
    const other = pick(next, [...OTHERS, 'chk', 'dup'].filter((a) => a !== accountId))
    return tx({ ...common, type: 'transfer', ...(next() < 0.6 ? { accountId, toAccountId: other } : { accountId: other, toAccountId: accountId }) })
  }
  if (next() < 0.2) return tx({ ...common, accountId, splits: [{ id: `s${++n}`, categoryId: 'food', amount: 40 }, { id: `s${++n}`, categoryId: 'home', amount: amount - 40, note: `part ${pick(next, [1, 2])}` }] })
  return next() < 0.2 ? tx({ ...common, accountId, type: 'income', ...some(next, 0.5, { categoryId: 'pay' }) }) : tx({ ...common, accountId, ...some(next, 0.6, { categoryId: pick(next, ['food', 'home']) }) })
}
const investments = (next: Next, accountId: string) => {
  const holdings = SYMBOLS.map((symbol): Holding => ({ id: `${accountId}-${symbol}`, accountId, symbol, name: symbol, assetClass: 'other', color: '', prices: [{ date: '2026-03-01', price: 1000 }] }))
  const activities: Activity[] = []
  // Some were typed as trades by an earlier version, and read as activities since.
  const trade = (t: Parameters<typeof tradeToActivity>[0]) => activities.push(tradeToActivity(t, accountId))
  // Enough shares at the start that nothing is ever sold short.
  for (const h of holdings) trade({ id: `t${++n}`, holdingId: h.id, date: accountId === 'inv' ? '2026-01-05' : '2026-01-20', kind: 'buy', shares: 1000, price: 1000, fee: 0 })
  for (let i = Math.floor(next() * 6); i > 0; i--) {
    const h = pick(next, holdings)
    const q = pick(next, [3, 5])
    const fee = pick(next, [0, 0, 100])
    const kind = pick(next, ['buy', 'buy', 'sell'] as const)
    const date = pick(next, DAYS)
    const roll = next()
    if (roll < 0.4) trade({ id: `t${++n}`, holdingId: h.id, date, kind, shares: q, price: 1000, fee })
    else if (roll < 0.8) activities.push({ id: `a${++n}`, accountId, holdingId: h.id, date, kind, quantity: String(q), price: '10', fee, cash: kind === 'buy' ? -q * 1000 - fee : q * 1000 - fee, createdAt: n, ...some(next, 0.5, { description: `said ${pick(next, [1, 2])}` }) })
    else activities.push({ id: `a${++n}`, accountId, holdingId: h.id, date, kind: 'merger', quantity: String(q), direction: pick(next, ['in', 'out'] as const), fee: 0, cash: 0, createdAt: n })
  }
  return { holdings, activities }
}
const imported = (next: Next) => batch({
  transactions: Array.from({ length: Math.floor(next() * 5) }, () => row(pick(next, DAYS), -pick(next, [100, 250, 1000]), pick(next, ['Shop', 'Payment', 'To savings']), next() < 0.3 ? { memo: `memo ${pick(next, [1, 2])}` } : {})),
})
const importedInvestments = (next: Next) => batch({
  activities: Array.from({ length: Math.floor(next() * 4) }, () => {
    const quantity = pick(next, [3, 5])
    const kind = pick(next, ['buy', 'sell', 'merger'] as const)
    return act(pick(next, DAYS), kind, { description: 'from file', security: { symbol: pick(next, SYMBOLS), name: 'x' }, quantity: String(quantity), ...(kind === 'merger' ? { cash: 0, direction: pick(next, ['in', 'out'] as const) } : { price: '10', cash: (kind === 'buy' ? -1 : 1) * quantity * 1000 }) })
  }),
})

/** Counts shares on its own, without the engine: every row is added or taken away once. */
const count = (rows: { symbol: string; shares: number }[]) => rows.reduce<Record<string, number>>((s, r) => ({ ...s, [r.symbol]: (s[r.symbol] ?? 0) + r.shares }), { AAA: 0, BBB: 0 })
const moves = () => {
  const symbols = new Map(now().holdings.map((h) => [h.id, h.symbol]))
  return new Map([
    ...now().activities.map((a) => [a.id, { symbol: symbols.get(a.holdingId!)!, shares: Number(a.quantity) * (a.kind === 'buy' || a.direction === 'in' ? 1 : -1) }] as const),
  ])
}
const held = () => {
  const out = { AAA: 0, BBB: 0 }
  for (const h of now().holdings) out[h.symbol as 'AAA'] += investmentBook(now()).holdings.get(h.id)!.held.toNumber()
  return out
}
const third = () => ['2026-02-26', ...DAYS, TODAY].map((d) => OTHERS.map((id) => balanceAt(now(), id, d)))
type Any = Transaction & Activity
const entries = () => new Map([...now().transactions, ...now().activities].map((r) => [r.id, r as Any]))

/** What the user typed, by field, in a form that can be looked for elsewhere. */
const FIELDS = ['payee', 'notes', 'tags', 'categoryId', 'splits', 'description', 'fee', 'date'] as const
/** Split lines have an id nobody sees. */
const bare = (v: unknown): unknown => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id').map(([k, x]) => [k, bare(x)])) : v)
const holds = (a: unknown, b: unknown): boolean => {
  const [where, value] = [bare(a), bare(b)]
  if (same(where, value)) return true
  if (typeof where === 'string' && typeof value === 'string') return where.split('\n').includes(value)
  if (Array.isArray(where) && Array.isArray(value) && value.every((v) => where.some((w) => same(w, v)))) return true
  return !!where && typeof where === 'object' && Object.values(where).some((v) => holds(v, value))
}
const answers = (next: Next, plan: MergePlan): MergeOptions => ({
  balance: pick(next, ['from', 'into'] as const),
  pairs: Object.fromEntries(plan.pairs.flatMap((p) => (next() < 0.6 ? [[p.fromId, next() < 0.7]] : []))),
})
const decided = async (next: Next, from: string, to: string) => {
  const options = answers(next, await previewMerge(from, to, {}, TODAY))
  const plan = await previewMerge(from, to, options, TODAY)
  options.values = Object.fromEntries(plan.pairs.map((p) => [p.fromId, Object.fromEntries(p.differences.flatMap((d) => (d.choice && next() < 0.7 ? [] : [[d.field, pick(next, d.field === 'notes' ? ['from', 'into', 'both'] as const : ['from', 'into'] as const)]])))]))
  return options
}

test('merging and undoing keep other accounts, share counts and everything the user typed', async () => {
  let [combined, undone, differing] = [0, 0, 0]
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed * 2_654_435)
    n = 0
    const bank = seed % 2 === 0
    const [one, two] = bank ? ['chk', 'dup'] : ['inv', 'inv2']
    const sides = bank ? undefined : [investments(next, one), investments(next, two)]
    await start({
      accounts: base().accounts.concat(account({ id: 'dup', kind: 'checking', openingBalance: 90_000, openingDate: '2026-01-01' }), account({ id: 'inv2', kind: 'investment', openingBalance: 5_000_000, openingDate: '2026-01-01' })),
      transactions: bank ? [one, two].flatMap((id) => Array.from({ length: Math.floor(next() * 6) }, () => bankRow(next, id))) : [],
      ...(sides ? { holdings: sides.flatMap((s) => s.holdings), activities: sides.flatMap((s) => s.activities) } : {}),
    })
    /** Rows typed by hand, and values the user changed in imported ones. */
    const typed = new Map([...entries()].map(([id, r]) => [id, FIELDS.flatMap((f) => (r[f] === undefined || (Array.isArray(r[f]) && !r[f].length) ? [] : [[f, r[f]] as const]))]))
    const own = new Set(typed.keys())
    const made = new Map<string, Any>()
    const batches: string[] = []
    for (const id of [one, two]) {
      const before = entries()
      const report = await put(bank ? imported(next) : importedInvestments(next), into(id), { openings: { [id]: 'included' } }, file(`${id}.csv`))
      if (report.batchId) batches.push(report.batchId)
      for (const [key, r] of entries()) if (!before.has(key)) made.set(key, r)
    }
    for (const r of [...made.values()]) if (bank && next() < 0.2) {
      const notes = `edited ${r.id}`
      await useLedger.getState().commit('Edit', [write('transactions', { ...r, notes })])
      typed.set(r.id, [['notes', notes]])
    }

    const [from, to] = next() < 0.5 ? [one, two] : [two, one]
    const options = await decided(next, from, to)
    const [before, others, shares, wanted] = [entries(), third(), moves(), balance(options.balance === 'from' ? from : to)]
    const plan = await applyMerge(from, to, options, TODAY)
    await checked()
    const after = entries()
    const where = `seed ${seed}`

    expect(third(), where).toEqual(others)
    expect(balance(to), where).toBe(wanted)

    const joined = plan.pairs.filter((p) => p.combine)
    combined += joined.length
    differing += joined.filter((p) => p.differences.length).length
    const partner = new Map(joined.flatMap((p) => [[p.fromId, p], [p.intoId, p]] as const))
    // One of each pair is counted.
    const once = [...shares].filter(([id]) => !joined.some((p) => p.fromId === id)).map(([, m]) => m)
    if (!bank) {
      expect(held(), where).toEqual(count(once))
      expect(Object.fromEntries(plan.shares.map((s) => [s.symbol, Number(s.after)])), where).toEqual(held())
    }
    const internal = new Set(plan.internal)
    for (const id of before.keys()) if (!partner.has(id) && !internal.has(id)) expect(after.has(id), `${where} ${id}`).toBe(true)
    for (const [id, values] of typed) {
      if (internal.has(id)) continue
      const pair = partner.get(id)
      const row = after.get(id) ?? after.get(pair!.fromId === id ? pair!.intoId : pair!.fromId)
      const shown = pair && [pair.differences, pair.lost, pair.from.date, pair.into.date, 'payee' in pair.from && [pair.from.payee, (pair.into as Transaction).payee]]
      for (const [field, value] of values) expect(holds(row![field], value) || (!!pair && holds(shown, value)), `${where} ${id} ${field} ${JSON.stringify(value)}`).toBe(true)
    }

    /* Undoing, in any order */
    const kept = new Set([...own].flatMap((id) => (after.has(id) ? [id] : partner.has(id) ? [partner.get(id)!.fromId, partner.get(id)!.intoId].filter((x) => after.has(x)) : [])))
    for (const id of next() < 0.5 ? batches : [...batches].reverse()) {
      const was = entries()
      const plan = await applyRollback(id, {}, TODAY)
      await checked()
      const left = entries()
      const gone = [...was.keys()].filter((x) => !left.has(x))
      undone += gone.length
      for (const x of gone) {
        const origin = made.get(x)
        expect(origin, `${where} removed ${x}`).toBeTruthy()
        // It belongs to the import that is undone, also when another one had brought it first.
        expect(was.get(x)!.batchId, `${where} removed ${x}`).toBe(id)
        const rest = ({ batchId: _b, accountId: _a, toAccountId: _t, holdingId: _h, importId: _i, ...r }: Any) => r
        expect(rest(was.get(x)!), `${where} ${x}`).toEqual(rest(origin!))
      }
      for (const x of kept) expect(left.has(x), `${where} kept ${x}`).toBe(true)
      // Everything else this import made is still there, and is explained.
      for (const [x, r] of was) if (r.batchId === id && left.has(x)) expect(plan.items.some((i) => i.id === x && i.reasons.length), `${where} silent ${x}`).toBe(true)
      expect(held(), where).toEqual(count([...moves().values()]))
    }
  }
  expect(Math.min(combined, undone, differing)).toBeGreaterThan(30)
}, 120_000)
