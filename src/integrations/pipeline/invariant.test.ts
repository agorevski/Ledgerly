import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { put as write } from '@/core/ledger'
import { readCold, useLedger } from '@/core/store'
import type { Cents, ISODate, SourceRecord } from '@/core/types'
import { addDays } from '@/core/dates'
import { positions, txEffect } from '@/engine'
import type { SourceBatch, SourceTransaction } from '@/integrations/core'
import { act, at, balance, batch, file, into, now, put, row, save, start, TODAY } from './fixtures'
import { isPosition } from './positions'
import { applyRollback, heldRows, planImport, planReview, storeSync, type Decision, type ImportPlan } from './index'

/*
 * A made-up bank whose true entries are known. Files and updates show parts of it, overlapping, in any order and with
 * undo in between. Whoever answers the questions knows the truth, so whatever goes missing or counts twice was lost or
 * added without asking.
 */
/** More with the environment variable, for a longer search. */
const SEEDS = Number(process.env.SEEDS) || 50
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}
// Ids decide the order of rows that are otherwise equal, so they are the same in every run.
let ids = 0
const uuid = () => `00000000-0000-4000-8000-${String((ids += 7919) % 1e12).padStart(12, '0')}` as const
beforeEach(() => void vi.spyOn(crypto, 'randomUUID').mockImplementation(uuid))
afterEach(() => vi.restoreAllMocks())

interface Event { id: string; account: 'chk' | 'sav' | 'card'; date: ISODate; amount: Cents; payee: string; pending: boolean; alive: boolean; replaces?: string }
const count = (list: string[]) => list.reduce<Record<string, number>>((n, k) => ({ ...n, [k]: (n[k] ?? 0) + 1 }), {})
/** Entries of `a` that are missing in `b`, counting equal ones. */
const without = (a: string[], b: string[]) => {
  const left = count(b)
  return a.filter((k) => !(left[k] && left[k]--))
}

const world = (seed: number) => {
  const next = random(seed)
  for (let i = 0; i < 5; i++) next()
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]
  const day = () => addDays('2026-03-01', Math.floor(next() * 100))
  const refs = pick(['none', 'stable', 'restart'] as const)
  const events: Event[] = []
  /** What changed, for a source that gives everything since a cursor. */
  const log: string[] = []
  let made = 0
  const add = (e: Omit<Event, 'id' | 'alive'>) => {
    const event = { ...e, id: `e${++made}`, alive: true }
    events.push(event)
    log.push(event.id)
    return event
  }
  const happen = () => {
    const account = pick(['chk', 'chk', 'sav', 'sav', 'card'] as const)
    const amount = pick([-450, -1500, -1500, -4000, 2500, 10_000])
    const synced = account !== 'chk'
    if (next() < 0.15) {
      const date = day()
      add({ account: 'chk', date, amount: -10_000, payee: 'Transfer to savings', pending: false })
      add({ account: 'sav', date: addDays(date, pick([0, 1, 2])), amount: 10_000, payee: 'Transfer from checking', pending: false })
    } else add({ account, date: day(), amount, payee: pick(['Coffee', 'Netflix', 'Gym', 'Shop']), pending: synced && next() < 0.3 })
  }
  const change = () => {
    const e = pick(events.filter((x) => x.alive))
    if (!e) return
    if (e.pending) {
      e.alive = false
      const parts = next() < 0.4 ? [Math.round(e.amount * 0.6), e.amount - Math.round(e.amount * 0.6)] : [e.amount]
      for (const amount of parts) add({ account: e.account, date: addDays(e.date, pick([0, 1, 2])), amount, payee: e.payee, pending: false, replaces: e.id })
    } else if (e.account === 'sav' && next() < 0.3) e.alive = false
    else if (e.account === 'sav' || (e.account === 'chk' && refs === 'stable')) {
      const what = next()
      if (what < 0.4) e.amount += pick([-100, 100])
      else if (what < 0.7) e.date = addDays(e.date, pick([-1, 1]))
      else e.payee = `${e.payee} store`
    }
    log.push(e.id)
  }
  const shown = (e: Event): SourceTransaction => row(e.date, e.amount, e.payee, { original: { truth: e.id } })
  const inFile = (account: Event['account'], from: ISODate, to: ISODate): SourceBatch => batch({
    accounts: [{ externalId: account, name: account }],
    transactions: events.filter((e) => e.account === account && e.alive && !e.pending && e.date >= from && e.date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((e, i) => ({
      ...shown(e), account, ...(account === 'card' ? { description: `${e.payee} purchase` } : refs === 'stable' ? { externalId: e.id } : refs === 'restart' ? { externalId: String(i + 1) } : {}),
    })),
  })
  const since = (cursor: number): Partial<SourceBatch> => {
    const touched = [...new Set(log.slice(cursor))].map((id) => events.find((e) => e.id === id)!).filter((e) => e.account !== 'chk')
    return {
      accounts: ['sav', 'card'].map((externalId) => ({ externalId, name: externalId })), checkpoint: String(log.length),
      transactions: touched.filter((e) => e.alive).map((e) => ({ ...shown(e), account: e.account, externalId: e.id, ...(e.pending ? { pending: true } : {}), ...(e.replaces ? { replaces: e.replaces } : {}) })),
      removed: touched.filter((e) => !e.alive).map((e) => e.id),
    }
  }
  return { next, pick, day, events, happen, change, inFile, since }
}
const effects = () => now().transactions.flatMap((t) => [t.accountId, ...(t.toAccountId ? [t.toAccountId] : [])].map((a) => `${a} ${txEffect(t, a)}`))
const bank = () => now().connections[0]

test('no true entry is lost or counted twice by overlapping files, updates, corrections and undo', async () => {
  let leftovers = 0
  for (let seed = 1; seed <= SEEDS; seed++) {
    const w = world(seed)
    ids = seed
    const trail: string[] = []
    await start({ sourceAccounts: ['sav', 'card'].map((id) => ({ id: `s-${id}`, connectionId: 'bank', externalId: id, accountId: id, name: id, lastSeenAt: 1 })) })
    const say = (what: string) => `seed ${seed}: ${trail.join(', ')}: ${what}`
    const truthOf = (r: SourceRecord) => (r.original as { truth?: string } | null)?.truth

    /** Every row just shown is either in the ledger or waits for an answer. */
    const nothingLost = async (b: Partial<SourceBatch>) => {
      const gone = new Set(b.transactions!.flatMap((t) => t.replaces ?? []))
      const rows = b.transactions!.filter((t) => !gone.has(t.externalId ?? '')).map((t) => `${t.account} ${t.amount}`)
      const held = (await heldRows()).flatMap((h) => (h.kind === 'transaction' ? [`${now().sourceAccounts.find((s) => s.id === h.sourceAccountId)!.accountId} ${(h.item as SourceTransaction).amount}`] : []))
      expect(without(rows, [...effects(), ...held]), say('lost')).toEqual([])
    }
    /** Answers questions as someone would who knows what really happened. */
    const answer = async (plan: ImportPlan) => {
      const { sourceRecords } = await readCold()
      const known = new Map<string, Set<string>>()
      for (const r of sourceRecords) if (r.targetId && truthOf(r) && r.outcome !== 'removed' && r.outcome !== 'review') known.set(r.targetId, (known.get(r.targetId) ?? new Set()).add(truthOf(r)!))
      const live = new Set(now().transactions.map((t) => t.id))
      const items: Record<string, Decision> = {}
      const used = new Set<string>()
      for (const i of plan.items) {
        if (i.action !== 'review') continue
        if (i.kind === 'removal') { items[i.key] = { do: 'remove' }; continue }
        const t = plan.batch.transactions[i.index]
        const e = w.events.find((x) => x.id === (t.original as { truth: string }).truth)!
        if (!e.alive) { items[i.key] = { do: 'skip' }; continue }
        const same = (id: string) => { const names = known.get(id); return live.has(id) && !used.has(id) && !!names && (names.has(e.id) || (!!e.replaces && names.has(e.replaces) && !w.events.some((x) => x.replaces === e.replaces && x.id !== e.id && names.has(x.id)))) }
        const target = i.candidates?.find((c) => same(c.id))?.id ?? [...known.keys()].find(same)
        if (target) used.add(target)
        items[i.key] = target ? { do: 'match', targetId: target } : { do: 'import' }
      }
      return items
    }
    const review = async () => {
      for (let i = 0; i < 6; i++) {
        const ids = (await heldRows()).map((h) => h.id)
        if (!ids.length) return
        // Answers build on each other, so they are given one by one.
        let [plan] = await planReview([ids[0]], at)
        // Undoing the first file of an account ends its link, so the account is chosen again.
        for (const key of plan.undecided) plan = await planImport(plan.batch, plan.source, into(key, key), at)
        const said = await answer(plan)
        await save(plan, { items: said })
        i--
        if ((await heldRows()).length >= ids.length) throw new Error(say(`the question stays: ${JSON.stringify(plan.items)}`))
      }
    }
    const batches: { id: string; kind: 'file' | 'sync'; rows: Partial<SourceBatch> }[] = []
    const importFile = async (account: 'chk' | 'card', from: ISODate, to: ISODate) => {
      const b = w.inFile(account, from, to)
      const plan = await planImport(b, file(), into(account, account), at)
      const { batchId } = await save(plan, w.next() < 0.5 ? { items: await answer(plan) } : undefined)
      if (batchId) batches.push({ id: batchId, kind: 'file', rows: b })
      await nothingLost(b)
    }
    const update = async () => {
      const b = w.since(Number(bank().checkpoint ?? 0))
      const { batchId } = await storeSync({ connection: bank(), batch: batch(b), patch: { checkpoint: b.checkpoint } }, at)
      if (batchId) batches.push({ id: batchId, kind: 'sync', rows: b })
      await nothingLost(b)
    }
    for (let i = 0; i < 6; i++) w.happen()
    for (let step = 0; step < 14; step++) {
      const what = w.next()
      if (what < 0.25) { trail.push('new'); w.happen(); w.happen() }
      else if (what < 0.45) { trail.push('change'); w.change() }
      else if (what < 0.6) {
        const [a, b] = [w.day(), w.day()].sort()
        const account = w.pick(['chk', 'chk', 'card'] as const)
        trail.push(`${account} file ${a}..${b}`)
        await importFile(account, a, b)
      } else if (what < 0.8) { trail.push('update'); await update() }
      else if (what < 0.9) { trail.push('answer'); await review() }
      else {
        const last = batches.findLastIndex((b) => b.kind === 'sync')
        const open = batches.filter((b, i) => b.kind === 'file' || i === last)
        if (!open.length) continue
        const b = w.pick(open)
        trail.push(`undo ${b.kind}`)
        batches.splice(batches.indexOf(b), 1)
        await applyRollback(b.id, {}, TODAY)
        // What the other imports contain is still there, as far as it is still true.
        for (const other of batches) await nothingLost({
          transactions: other.rows.transactions!.filter((t) => { const e = w.events.find((x) => x.id === (t.original as { truth: string }).truth)!; return e.alive && e.amount === t.amount && e.pending === !!t.pending }),
        })
      }
    }
    trail.push('everything')
    await update()
    await review()
    for (let round = 0; round < 2; round++) {
      await useLedger.getState().commit('Fetch everything again', [write('connections', (({ checkpoint: _c, ...rest }) => rest)(bank()))])
      await update()
      for (const account of ['chk', 'card'] as const) await importFile(account, '2026-01-01', TODAY)
      await review()
    }
    const truth = w.events.filter((e) => e.alive)
    expect({ extra: without(effects(), truth.map((e) => `${e.account} ${e.amount}`)), missing: without(truth.map((e) => `${e.account} ${e.amount}`), effects()) }, say('at the end')).toEqual({ extra: [], missing: [] })
    for (const [id, opening] of [['chk', 100_000], ['sav', 100_000], ['card', -20_000]] as const)
      expect(balance(id), say(id)).toBe(truth.reduce((s, e) => s + (e.account === id ? e.amount : 0), opening as number))

    // Undoing everything, in any order, leaves nothing behind that the user was not told about.
    const told = new Set<string>()
    for (;;) {
      const open = now().importBatches.filter((b) => b.status === 'applied')
      if (!open.length) break
      const plan = await applyRollback(w.pick(open).id, {}, TODAY)
      for (const i of plan.items) if (i.reasons.length) told.add(i.id)
    }
    // An entry can also have waited for another import to go.
    for (let i = 0; i < 2; i++) for (const b of now().importBatches.filter((x) => x.status === 'partly-rolled-back')) await applyRollback(b.id, {}, TODAY)

    const silent = now().transactions.filter((t) => !told.has(t.id))
    expect([silent.map((t) => `${t.accountId} ${t.payee} ${t.amount}`), (await heldRows()).length], say('after undoing everything')).toEqual([[], 0])
    if (!now().transactions.length) expect([balance('chk'), balance('sav'), balance('card')], say('after undoing everything')).toEqual([100_000, 100_000, -20_000])
    leftovers += now().transactions.length
  }
  // The few that stay were moved between accounts by several corrections, and each was listed as changed.
  expect(leftovers).toBeLessThanOrEqual(Math.ceil(SEEDS / 100))
}, 3_600_000)

test('stated share counts hold whatever part of the real history arrives, and undo gives the rest back', async () => {
  const symbols = ['AAA', 'BBB']
  const show = (id: string) => ({ symbol: id, name: `Fund ${id}`, kind: 'etf' as const })
  for (let seed = 1; seed <= SEEDS * 2; seed++) {
    const next = random(seed * 7919)
    await start()
    /** What really happened, worked out here without the engine. */
    const truth = symbols.flatMap((symbol) => {
      let held = 0
      return Array.from({ length: 3 + Math.floor(next() * 5) }, (_, i) => {
        const date = addDays('2026-01-05', i * 14 + Math.floor(next() * 12))
        const kind = held > 4 && next() < 0.35 ? 'sell' as const : held && next() < 0.15 ? 'split' as const : 'buy' as const
        const n = kind === 'sell' ? 1 + Math.floor(next() * (held - 1)) : 1 + Math.floor(next() * 9)
        held = kind === 'sell' ? held - n : kind === 'split' ? held * 2 : held + n
        return { symbol, date, held, a: act(date, kind, kind === 'split' ? { security: show(symbol), ratio: '2' } : { security: show(symbol), quantity: String(n), cash: (kind === 'buy' ? -1 : 1) * n * 1000 }) }
      })
    })
    const heldOn = (symbol: string, date: ISODate) => truth.findLast((x) => x.symbol === symbol && x.date <= date)?.held ?? 0
    const now0 = () => Object.fromEntries(symbols.map((s) => [s, positions(now(), TODAY).filter((p) => p.holding.symbol === s).map((p) => Number(p.quantity))[0] ?? 0]))
    const on = (symbol: string, date: ISODate) => positions(now(), date).filter((p) => p.holding.symbol === symbol).map((p) => Number(p.quantity))[0] ?? 0
    const statement = (date: ISODate): SourceBatch => batch({ holdings: symbols.flatMap((s) => (heldOn(s, date) ? [{ security: show(s), date, quantity: String(heldOn(s, date)), original: {} }] : [])) })
    const latest = '2026-05-31'
    // Statements first, in the order of their dates, then the history in overlapping pieces.
    const dates = [...new Set([addDays('2026-02-01', Math.floor(next() * 60)), latest])]
    const trail: string[] = []
    const say = () => `seed ${seed}: ${trail.join(', ')}`
    const ids: string[] = []
    for (const d of dates) { trail.push(`statement ${d}`); ids.push((await put(statement(d), into('inv'))).batchId!) }
    const holds = () => { for (const d of dates) for (const s of symbols) if (heldOn(s, d)) expect([s, d, on(s, d)], say()).toEqual([s, d, heldOn(s, d)]) }
    holds()
    const history = (rows: typeof truth) => batch({ activities: rows.map((x) => x.a) })
    for (let i = 0; i < 3; i++) {
      const part = truth.filter(() => next() < 0.5)
      if (!part.length) continue
      trail.push(`history ${part.map((x) => `${x.symbol} ${x.date} ${x.a.kind} ${x.a.quantity ?? ''}`).join(' + ')}`)
      ids.push((await put(history(part), into('inv'))).batchId!)
      holds()
      if (next() < 0.3) {
        const id = ids.pop()!
        trail.push('undo it')
        await applyRollback(id, {}, TODAY)
        holds()
      }
    }
    trail.push('all of it')
    ids.push((await put(history(truth), into('inv'))).batchId!)
    holds()
    // A piece that covers the day of a purchase but leaves it out makes an equal one nearby doubtful. Until someone answers,
    // stated shares stand in for it.
    const doubts = await heldRows()
    if (doubts.length) {
      trail.push('answer')
      const [plan] = await planReview(doubts.map((d) => d.id), at)
      const missing = (i: ImportPlan['items'][number]) => { const a = plan.batch.activities[i.index]; return !now().activities.some((x) => x.date === a.date && x.kind === a.kind && x.quantity === a.quantity && now().holdings.find((h) => h.id === x.holdingId)?.symbol === a.security?.symbol) }
      const r = await save(plan, { items: Object.fromEntries(plan.items.map((i): [string, Decision] => [i.key, missing(i) ? { do: 'import' } : { do: 'skip' }])) })
      if (r.batchId) ids.push(r.batchId)
      holds()
    }
    expect(now0(), say()).toEqual(Object.fromEntries(symbols.map((s) => [s, heldOn(s, TODAY)])))
    expect(now().activities.filter((a) => isPosition(a.id)), say()).toEqual([])
    expect(now().activities, say()).toHaveLength(truth.length)
    while (ids.length) {
      const [id] = ids.splice(Math.floor(next() * ids.length), 1)
      trail.push(`undo ${id.slice(-6)}`)
      await applyRollback(id, {}, TODAY)
    }
    expect(now().activities, say()).toEqual([])
  }
}, 3_600_000)
