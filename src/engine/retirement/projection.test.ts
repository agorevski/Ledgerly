import { expect, test } from 'vitest'
import { createBackup, emptyCold, parseBackup } from '@/data/export'
import { readReturns, retirementAccounts, retirementSnapshot } from './plan'
import { replay } from './simulation'
import { account, ledger, tx } from '@/engine/fixtures'
import { createProjector, earliestAge, newPlan, problem, project, resolvePlan } from './projection'
import { calculate } from './scenarios'

const today = '2026-12-01'

test('keeps market paths for cosmetic edits but recomputes for cash flow and tax changes', () => {
  const snapshot = retirementSnapshot(ledger(), today)
  const draft = newPlan(snapshot, 2026)
  const plan = { ...resolvePlan(draft, snapshot, 2026, true), end: 51, essential: 10000, volatility: 0 }
  const run = createProjector()
  const event = { name: 'Work', start: 45, end: 50, amount: 20000 }
  const first = run(plan, [event])
  const edited = run({ ...plan, riskBonds: 15, taxState: 10 }, [{ ...event, name: 'Consulting' }])
  expect(edited.result).toBe(first.result)
  expect(edited.plan.taxState).toBe(10)
  const taxed = run({ ...edited.plan, includeTax: 1 }, [event])
  expect(taxed.tax).not.toBeNull()
  expect(run(taxed.plan, [{ ...event, amount: 0 }]).result.success).toBe(0)
  const policies = calculate({ kind: 'policies', projection: first })
  expect(policies.kind === 'policies' && policies.results[plan.policy]).toBe(first.result)
})

test('uses active base-currency assets, keeps unclassified savings separate and counts expenses net of refunds', () => {
  const data = ledger({
    accounts: [
      account({ id: 'chk', kind: 'checking', openingBalance: 10000 }),
      account({ id: 'ira', kind: 'investment', taxTreatment: 'tax-deferred', openingBalance: 7000 }),
      account({ id: 'other', kind: 'investment', openingBalance: 1000 }),
      account({ id: 'eu', kind: 'savings', currency: 'EUR', openingBalance: 20000 }),
      account({ id: 'old', kind: 'checking', archived: true, openingBalance: 9000 }),
      account({ id: 'home', kind: 'asset', openingBalance: 100000 }),
      account({ id: 'card', kind: 'credit', openingBalance: -600 }),
    ],
    transactions: [
      tx({ date: today, amount: 500, type: 'transfer', toAccountId: 'ira' }),
      tx({ date: today, amount: 400 }), tx({ date: today, amount: -100 }),
      tx({ date: '2025-12-01', amount: 200 }), tx({ date: '2026-12-02', amount: 300 }),
      tx({ date: today, accountId: 'eu', amount: 1000 }),
    ],
  })
  const snapshot = retirementSnapshot(data, today)
  expect(snapshot).toMatchObject({ actual: 300, cash: 9000, debt: 600, excluded: 2,
    buckets: { taxable: 9000, deferred: 7500, free: 0, unknown: 1000 } })
  expect(retirementAccounts(data).accounts.map((a) => a.id)).not.toContain('eu')
  const draft = newPlan(snapshot, 2026)
  const next = { ...snapshot, buckets: { ...snapshot.buckets, free: 500 } }
  expect(resolvePlan(draft, next, 2026, true).assets).toBe(18000)
  draft.assumptions.manual = 1
  expect(resolvePlan(draft, next, 2026, true).assets).toBe(17500)
})

test('annual events, pension, health costs and tax schedule reach the same simulation exactly once', () => {
  const snapshot = retirementSnapshot(ledger(), today)
  const draft = newPlan(snapshot, 2026)
  draft.events = [{ name: 'Move', start: 60, end: 60, amount: -200000 }, { name: 'Work', start: 60, end: 61, amount: 100000 }]
  Object.assign(draft.assumptions, { age: 60, retire: 60, end: 61, manual: 1, deferred: 20000000, essential: 5000000,
    incPension: 2000000, incStart: 60, incBridge: 300000, incMedicalRate: 0, includeTax: 1, mean: 0, inflation: 0, volatility: 0 })
  const p = resolvePlan(draft, snapshot, 2026, true)
  const { beforeTax, result, flows } = project(p, draft)
  expect(beforeTax[0]).toMatchObject({ income: 2100000, cost: 500000, benefits: 2000000 })
  expect(beforeTax[1].cost).toBe(300000)
  expect(flows[0].cost).toBeGreaterThan(500000)
  expect(result.rows[0].median).toBe(17100000 - flows[0].cost)
  const overseas = resolvePlan(draft, snapshot, 2026, false)
  expect(project(overseas, draft).result.rows[0].median).toBe(16600000)
  expect(problem({ ...p, retire: 59 }, draft)).toBeTruthy()
  expect(earliestAge(p, draft)).toBe(60)
})

test('flags an early access gap even when pooled savings cover all spending', () => {
  const snapshot = retirementSnapshot(ledger(), today)
  const draft = newPlan(snapshot, 2026)
  Object.assign(draft.assumptions, { age: 58, retire: 58, end: 61, manual: 1, taxable: 10000, deferred: 50000,
    essential: 10000, mean: 0, inflation: 0, volatility: 0 })
  const plan = resolvePlan(draft, snapshot, 2026, true)
  expect(project(plan, draft)).toMatchObject({ bridge: 59, result: { success: 100 } })
  expect(project({ ...plan, includeTax: 1 }, draft).gap?.age).toBe(59)
  draft.events = [{ name: 'Side work', start: 59, end: 59, amount: 10000 }]
  expect(project(plan, draft).bridge).toBeNull()
})

test('historical windows use real benchmark returns, no wraparound and explicit custom inputs', () => {
  const snapshot = retirementSnapshot(ledger(), today)
  const draft = newPlan(snapshot, 2026)
  const p = { ...resolvePlan(draft, snapshot, 2026, true), assets: 100000, end: 45, inflation: 5 }
  const flows = [{ income: 0, cost: 0 }]
  const windows = replay(p, flows, [])
  expect(windows).toHaveLength(98)
  expect(windows[0].paths[0].end).toBe(128098)
  expect(windows.at(-1)?.start).toBe(2025)
  expect(readReturns('9%, -100\n4.2')).toEqual([9, -100, 4.2])
  expect(readReturns('-105')).toBeNull()
  expect(replay(p, flows, [5])[0].paths[0].end).toBe(100000)
  expect(replay({ ...p, end: 46 }, flows, [5])).toEqual([])
})

test('plans round-trip through backup validation and invalid event cents are rejected', () => {
  const data = ledger()
  const plan = newPlan(retirementSnapshot(data, today), 2026)
  plan.id = 'a'
  plan.events.push({ name: 'Sale', start: 60, end: 60, amount: 100000 })
  data.settings.retirementPlans = [plan]
  const restore = () => parseBackup(createBackup(data, emptyCold(), 0), today)
  expect(restore()).toMatchObject({ ok: true, data: { settings: { retirementPlans: [plan] } } })
  plan.events[0].amount = 0.5
  expect(restore().ok).toBe(false)
})
