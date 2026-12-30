import { expect, test } from 'vitest'
import { budgetOverview, budgetPace } from './budgets'
import { amortize, loanPayment, simulatePayoff, type Debt } from './debt'
import { budget, goal, ledger, rec, tx } from './fixtures'
import { goalStatus } from './goals'
import { advance, autopayDue, isFinished, monthlyEquivalent, occurrenceDates, occurrences, overdue, postOccurrence, skipNext } from './recurring'

test('monthly series on the 31st clamp without drifting', () => {
  const r = rec({ id: 'r', startDate: '2026-01-31' })
  expect(occurrenceDates(r, '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
  expect(advance(advance(r)).nextDate).toBe('2026-03-31')
  expect(occurrenceDates(rec({ id: 'y', startDate: '2024-02-29', frequency: 'yearly' }), '2025-01-01', '2028-12-31'))
    .toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'])
})

test('semimonthly, biweekly, quarterly, end date and pause', () => {
  const semi = rec({ id: 's', startDate: '2026-01-15', secondDay: 31, frequency: 'semimonthly' })
  expect(occurrenceDates(semi, '2026-01-01', '2026-03-15')).toEqual(['2026-01-15', '2026-01-31', '2026-02-15', '2026-02-28', '2026-03-15'])
  // The second day may come before the start day in the month.
  expect(occurrenceDates({ ...semi, startDate: '2026-01-20', nextDate: '2026-01-20', secondDay: 5 }, '2026-01-01', '2026-02-28')).toEqual(['2026-01-20', '2026-02-05', '2026-02-20'])
  expect(occurrenceDates(rec({ id: 'b', startDate: '2026-01-02', frequency: 'biweekly' }), '2026-01-10', '2026-02-13')).toEqual(['2026-01-16', '2026-01-30', '2026-02-13'])
  const q = rec({ id: 'q', startDate: '2025-11-30', frequency: 'quarterly', endDate: '2026-05-30' })
  expect(occurrenceDates(q, '2025-01-01', '2027-01-01')).toEqual(['2025-11-30', '2026-02-28', '2026-05-30'])
  expect(isFinished(q)).toBe(false)
  expect(isFinished(advance(q, '2026-05-30'))).toBe(true)
  expect(occurrenceDates({ ...q, paused: true }, '2025-01-01', '2027-01-01')).toEqual([])
  expect(monthlyEquivalent({ amount: 1200, frequency: 'weekly' })).toBe(5200)
})

test('autopay posts each missed occurrence once', () => {
  const d = ledger({ recurring: [rec({ id: 'a', startDate: '2026-01-31', autopay: true }), rec({ id: 'm', startDate: '2026-01-31' })] })
  const first = autopayDue(d, '2026-03-01')
  expect(first.transactions.map((t) => t.date)).toEqual(['2026-01-31', '2026-02-28'])
  expect(first.recurring.map((r) => [r.id, r.nextDate])).toEqual([['a', '2026-03-31']])
  // Even if only the transactions were saved, nothing is posted again.
  expect(autopayDue({ ...d, transactions: first.transactions }, '2026-03-01').transactions).toEqual([])
  expect(overdue({ ...d, transactions: first.transactions }, '2026-03-01').map((o) => o.recurring.id)).toEqual(['m', 'm'])
})

test('autopay finishes a series when the final installment was prepaid', () => {
  const r = rec({ id: 'r', startDate: '2026-01-01', endDate: '2026-02-01', autopay: true })
  const d = ledger({ recurring: [r] })
  const prepaid = postOccurrence(d, r, '2026-02-01', { date: '2025-12-30' })!
  const result = autopayDue({ ...d, transactions: [prepaid.transaction] }, '2026-01-01')
  expect(result.transactions.map((t) => t.date)).toEqual(['2026-01-01'])
  expect(isFinished(result.recurring[0])).toBe(true)
})

test('paying a later occurrence first, or on another date, keeps the others outstanding', () => {
  const r = rec({ id: 'w', startDate: '2026-01-01', frequency: 'weekly' })
  const d = ledger({ recurring: [r] })
  const late = postOccurrence(d, r, '2026-01-08', { date: '2026-01-15' })!
  expect(late.recurring.nextDate).toBe('2026-01-01')
  const d2 = { ...d, transactions: [late.transaction] }
  expect(occurrences(d2, '2026-01-01', '2026-01-15').map((o) => o.date)).toEqual(['2026-01-01', '2026-01-15'])
  expect(postOccurrence(d2, r, '2026-01-08')).toBeNull()
  expect(postOccurrence(d2, r, '2026-01-01')!.recurring.nextDate).toBe('2026-01-15')
  expect(skipNext(d2, r).nextDate).toBe('2026-01-15')
})

test('budget figures for a month in progress', () => {
  const b = budget({ id: 'b' })
  const d = ledger({ budgets: [b], transactions: [
    tx({ date: '2026-03-31', amount: 700, categoryId: 'food' }),
    tx({ date: '2026-04-02', amount: 5000, categoryId: 'food' }), tx({ date: '2026-04-03', amount: -1000, categoryId: 'food' }),
    tx({ date: '2026-04-04', amount: 900, categoryId: 'home' }), tx({ date: '2026-04-20', amount: 9999, categoryId: 'food' }),
  ] })
  const { budgets: [s], total } = budgetOverview(d, '2026-04', '2026-04-15')
  expect(s).toMatchObject({ limit: 10000, spent: 4000, left: 6000, elapsed: 0.5, daysLeft: 16, safeDaily: 375, state: 'on-track' })
  expect(total).toMatchObject({ limit: 10000, spent: 4000, unbudgeted: 900 })
  const pace = budgetPace(d, '2026-04', '2026-04-15')
  expect(pace[14]).toMatchObject({ actual: 4000, ideal: 5000, lastMonth: 0 })
  expect(pace[15].actual).toBeNull()
  // March has a 31st; April's last day includes it.
  expect(pace[29].lastMonth).toBe(700)
})

test('rollover carries under- and overspending', () => {
  const spend = [tx({ date: '2026-01-10', amount: 4000, categoryId: 'food' }), tx({ date: '2026-02-10', amount: 19000, categoryId: 'food' })]
  const at = (month: string, rollover: boolean) => budgetOverview(ledger({ budgets: [budget({ rollover })], transactions: spend }), month, '2026-03-31').budgets[0]
  expect(at('2026-02', true)).toMatchObject({ carried: 6000, limit: 16000, left: -3000, state: 'over', safeDaily: 0, elapsed: 1 })
  expect(at('2026-03', true)).toMatchObject({ carried: -3000, limit: 7000 })
  expect(at('2026-03', false)).toMatchObject({ carried: 0, limit: 10000 })
  expect(budgetOverview(ledger({ budgets: [budget({})] }), '2025-12', '2026-03-31').budgets).toEqual([])
})

test('weekly and yearly budgets', () => {
  const d = ledger({
    budgets: [budget({ amount: 7000, period: 'weekly' }), budget({ amount: 120000, period: 'yearly', categoryId: 'home', startMonth: '2025-07', rollover: true })],
    transactions: [tx({ date: '2025-08-01', amount: 100000, categoryId: 'home' }), tx({ date: '2026-07-05', amount: 50000, categoryId: 'home' }), tx({ date: '2026-07-07', amount: 2000, categoryId: 'food' })],
  })
  const { budgets: [w, y], total } = budgetOverview(d, '2026-07', '2026-07-08')
  expect(w).toMatchObject({ limit: 31000, spent: 2000, week: { start: '2026-07-05', end: '2026-07-11', limit: 7000, left: 5000 } })
  expect(y).toMatchObject({ start: '2026-07-01', end: '2027-06-30', carried: 20000, limit: 140000, spent: 50000 })
  expect(total).toMatchObject({ limit: 31000 + 11667, spent: 52000 })
})

test('goal finish and months ahead', () => {
  const g = goal({ startingAmount: 20000, contributions: [{ id: 'c', date: '2026-02-01', amount: 5000 }, { id: 'f', date: '2027-01-01', amount: 9999 }], targetDate: '2026-12-31' })
  expect(goalStatus(g, '2026-03-31')).toMatchObject({ saved: 25000, monthsLeft: 8, finish: '2026-11-30', monthsAhead: 1, requiredMonthly: 8334, state: 'ahead' })
  expect(goalStatus({ ...g, monthly: 0 }, '2026-03-31')).toMatchObject({ finish: null, state: 'no-plan' })
  expect(goalStatus({ ...g, target: 24000 }, '2026-03-31')).toMatchObject({ finish: '2026-02-01', state: 'done', progress: 1 })
})

test('amortisation', () => {
  expect(loanPayment(1000000, 6, 12)).toBe(86067)
  expect(loanPayment(1000, 0, 3)).toBe(334)
  // 1% a month: 1000.00 + 10.00 - 500.00 = 510.00; + 5.10 - 500.00 = 15.10; + 0.15 = 15.25
  const a = amortize(100000, 12, 50000)
  expect(a.rows.map((r) => [r.payment, r.interest, r.balance])).toEqual([[50000, 1000, 51000], [50000, 510, 1510], [1525, 15, 0]])
  expect(a.totalInterest).toBe(1525)
  expect(amortize(100000, 12, 1000)).toMatchObject({ paidOff: false, months: null, totalInterest: null, firstInterest: 1000 })
})

const debts: Debt[] = [
  { id: 'big', name: 'big', balance: 50000, apr: 24, minPayment: 5000 },
  { id: 'small', name: 'small', balance: 10000, apr: 0, minPayment: 5000 },
]
test('payoff order, rolling payments and lump sums', () => {
  const today = '2026-01-31'
  const min = simulatePayoff(debts, { strategy: 'minimum', extra: 99999, today })
  const snow = simulatePayoff(debts, { strategy: 'snowball', today })
  const lump = simulatePayoff(debts, { strategy: 'avalanche', lumpSum: 50000, today })
  expect(min.debts.map((d) => [d.id, d.months])).toEqual([['small', 2], ['big', 12]])
  // From month 3 the freed 50.00 goes to the big debt.
  expect(snow.series[3].balances.big).toBe(Math.round(snow.series[2].balances.big * 1.02) - 10000)
  expect(snow.months!).toBeLessThan(min.months!)
  expect(snow.debts[0]).toMatchObject({ id: 'small', date: '2026-03-31' })
  expect(lump).toMatchObject({ paidOff: true, months: 1, totalInterest: 0, totalPaid: 60000 })
})

test('payments below interest are never paid off unless freed money rescues them', () => {
  const stuck = [{ ...debts[0], minPayment: 900 }, debts[1]]
  const min = simulatePayoff(stuck, { strategy: 'minimum', today: '2026-01-01' })
  expect(min).toMatchObject({ paidOff: false, months: null, date: null, totalInterest: null })
  expect(min.debts).toMatchObject([{ id: 'small', months: 2 }, { id: 'big', paidOff: false, belowInterest: true, date: null }])
  expect(simulatePayoff(stuck, { strategy: 'snowball', today: '2026-01-01' }).paidOff).toBe(true)
  expect(simulatePayoff([], { strategy: 'snowball', today: '2026-01-01' })).toMatchObject({ paidOff: true, months: 0 })
})
