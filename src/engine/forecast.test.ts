import { expect, test } from 'vitest'
import { addDays } from '@/core/dates'
import type { LedgerData, ScenarioItem } from '@/core/types'
import { byDay, byMonth, summary } from './aggregate'
import { budgetOverview } from './budgets'
import { account, budget, goal, ledger, rec, tx } from './fixtures'
import { forecast, whatIf } from './forecast'
import { goalStatus } from './goals'
import { insights, notifications } from './insights'
import { investmentReturn, portfolio } from './investments'
import { netWorth } from './ledger'

const today = '2026-06-30'
const accounts = (loan = 0, card = 0) => [
  account({ id: 'chk', kind: 'checking', openingBalance: 500000 }), account({ id: 'sav', kind: 'savings', openingBalance: 100000 }),
  account({ id: 'card', kind: 'credit', openingBalance: -card }), account({ id: 'loan', kind: 'loan', openingBalance: -loan }),
]
const everyTenDays = (accountId: string, amount: number) =>
  Array.from({ length: 18 }, (_, i) => tx({ date: addDays(today, -i * 10 - 1), amount, accountId }))
const last = (f: { points: { balance: number }[] }) => f.points[f.points.length - 1].balance
const item = (i: object) => ({ id: 'i', enabled: true, name: '', date: '2026-07-15', ...i }) as ScenarioItem

test('recurring items are not counted again as everyday spending', () => {
  const d = ledger({
    accounts: accounts(), budgets: [budget({})],
    recurring: [rec({ id: 'rent', name: 'Rent', startDate: '2026-01-05', nextDate: '2026-07-05', amount: 50000 }), rec({ id: 'pay', type: 'income', startDate: '2026-01-31', nextDate: '2026-07-31', amount: 90000 })],
    transactions: [
      ...everyTenDays('chk', 1000),
      ...['01', '02', '03', '04', '05', '06'].map((m, i) => tx({ date: `2026-${m}-05`, amount: 50000, payee: ' rent', recurringId: i % 2 ? 'rent' : undefined })),
      tx({ date: '2026-03-20', amount: 400000, payee: 'One-off sofa' }),
    ],
  })
  const f = forecast(d, today, { months: 2 })
  // The median ignores the sofa: 3 shops of 10.00 per 30 days, for the 61 days to Aug 30.
  expect(f.typical).toEqual({ monthly: 3044, onCards: 0, days: 150 })
  expect(f.end).toBe('2026-08-30')
  expect(last(f)).toBe(f.points[0].balance - Math.round((3000 * 61) / 30) - 2 * 50000 + 90000)
  expect(f.lowest).toEqual({ date: '2026-07-30', balance: f.points[0].balance - 3000 - 50000 })
  expect(f.months.reduce((s, m) => s + m.net, 0)).toBe(last(f) - f.points[0].balance)
  expect(f.months.map((m) => m.partial)).toEqual([false, true])
})

test('everyday spending covers exactly the last 30 days, today included', () => {
  const on = (n: number, amount: number) => tx({ date: addDays(today, n), amount })
  const d = ledger({ accounts: accounts(), transactions: [tx({ date: addDays(today, -35), amount: 1000, type: 'income' }), on(-30, 100000), on(-29, 1000), on(0, 1000), on(1, 100000)] })
  expect(forecast(d, today, { months: 1 }).typical).toEqual({ monthly: 2029, onCards: 0, days: 30 })
})

test('card purchases count once, and only payments above usual card spending reduce cash further', () => {
  const pay = (amount: number) => rec({ id: 'cardpay', type: 'transfer', toAccountId: 'card', startDate: '2026-07-10', amount })
  const run = (amount: number) => {
    const d = ledger({ accounts: accounts(0, 6000), recurring: [pay(amount)], transactions: everyTenDays('card', 1000) })
    const f = forecast(d, today, { months: 6 })
    return [f.points[0].balance - last(f), f.months.reduce((s, m) => s + m.debt, 0)]
  }
  const everyday = Math.round((3000 * 183) / 30)
  expect(run(3000)).toEqual([everyday, 0])
  // Owed today: 60.00 + 180.00 of purchases. Payments exceed purchases by about 69.56 a month until it is cleared.
  expect(run(10000)).toEqual([everyday + 24000, 24000])
})

test('loan payments stop when the loan is cleared and internal transfers change nothing', () => {
  const d = ledger({ accounts: accounts(25000), recurring: [
    rec({ id: 'l', type: 'transfer', toAccountId: 'loan', startDate: '2026-07-10', amount: 10000 }),
    rec({ id: 's', type: 'transfer', toAccountId: 'sav', startDate: '2026-07-10', amount: 7000 }),
  ] })
  const f = forecast(d, today, { months: 6 })
  expect(last(f)).toBe(600000 - 25000)
  expect(f.points[f.points.length - 1].savings).toBe(100000 + 6 * 7000)
  expect([f.savingsRate, f.debtAtEnd]).toEqual([null, 0])
  const extra = whatIf(d, [item({ kind: 'extra-debt', accountId: 'loan', monthly: 0, lumpSum: 99999 })], today, { months: 6 })
  expect(last(extra.scenario)).toBe(last(f))
  expect(extra.scenario.months[1].debt).toBe(0)
})

test('overdue items hit tomorrow, once', () => {
  const d = ledger({ accounts: accounts(), recurring: [rec({ id: 'late', startDate: '2026-06-20', amount: 4000, endDate: '2026-06-20' })] })
  expect(forecast(d, today).points.slice(0, 3).map((p) => p.balance)).toEqual([600000, 596000, 596000])
})

const household = (): LedgerData => ledger({
  accounts: accounts(), transactions: everyTenDays('chk', 1000), goals: [goal({ id: 'g' }), goal({ id: 'done', target: 0 })],
  recurring: [
    rec({ id: 'pay', type: 'income', startDate: '2026-07-01', amount: 60000 }), rec({ id: 'rent', startDate: '2026-07-01', amount: 47000 }),
    rec({ id: 'tv', startDate: '2026-07-20', amount: 1500, isSubscription: true }),
  ],
})

test('what-if with nothing enabled equals the forecast exactly', () => {
  const d = household()
  const w = whatIf(d, [{ ...item({ kind: 'purchase', price: 99999, installments: 0, apr: 0 }), enabled: false }], today)
  expect(w.scenario).toEqual(w.baseline)
  expect(w.baseline).toEqual(forecast(d, today))
  expect(w.goals).toEqual([{ goalId: 'g', name: 'Trip', before: goalStatus(d.goals[0], today).finish, after: '2027-04-30', monthsSooner: 0 }])
})

test('what-if decisions', () => {
  const d = household()
  const change = (i: object) => whatIf(d, [item(i)], today).change.endBalance
  expect(change({ kind: 'purchase', price: 12000, installments: 0, apr: 0 })).toBe(-12000)
  expect(change({ kind: 'purchase', price: 12000, installments: 6, apr: 0 })).toBe(-12000)
  // Payments from Aug 15 to Jun 15 = 11 of 24.
  expect(change({ kind: 'car', price: 34000, down: 10000, apr: 0, termMonths: 24, upkeep: 500 })).toBe(-10000 - 11 * 1500)
  expect(change({ kind: 'cancel-subscriptions', recurringIds: ['tv'], date: '2026-08-01' })).toBe(11 * 1500)
  expect(change({ kind: 'income-change', monthly: -100 })).toBe(-1200)
  expect(change({ kind: 'expense-change', monthly: 100 })).toBe(-1200)
  const save = whatIf(d, [item({ kind: 'save-more', monthly: 10000, goalId: 'g' })], today)
  expect([save.change.endBalance, save.goals[0].monthsSooner]).toEqual([0, 5])
  // Little is left over each month, so spending 300.00 more leaves nothing for the goal.
  expect(whatIf(d, [item({ kind: 'expense-change', monthly: 30000 })], today).goals[0].after).toBeNull()
})

test('a June purchase costs three months of savings regardless of the chart end', () => {
  const d = ledger({
    goals: [goal({})],
    recurring: [rec({ id: 'pay', type: 'income', startDate: '2026-01-01', amount: 10000 })],
  })
  const purchase = item({ kind: 'purchase', date: '2026-06-15', price: 30000, installments: 0, apr: 0 })
  for (const months of [3, 6, 12]) {
    const w = whatIf(d, [purchase], '2025-12-31', { months })
    expect(w.change.endBalance).toBe(months < 6 ? 0 : -30000)
    expect(w.goals[0]).toMatchObject({ before: '2026-10-31', after: '2027-01-31', monthsSooner: -3 })
  }
})

test('car installments stop after the term but upkeep continues beyond the chart', () => {
  const car = item({ kind: 'car', price: 30000, down: 0, termMonths: 6, apr: 0, upkeep: 2000 })
  const w = whatIf(ledger({ goals: [goal({})] }), [car], today, { months: 3 })
  // July saves 100, then six months at 30, then nine at 80.
  expect(w.goals[0].after).toBe('2027-10-30')
})

test('extra payments after the chart stop at the remaining debt', () => {
  const d = ledger({ accounts: accounts(25000), goals: [goal({})] })
  const w = whatIf(d, [item({ kind: 'extra-debt', accountId: 'loan', monthly: 10000, lumpSum: 0 })], today, { months: 1 })
  expect(w.scenario.debtAtEnd).toBe(15000)
  expect(w.goals[0].monthsSooner).toBe(-3)
})

test('a cancelled subscription only offsets spending until its scheduled end', () => {
  const d = ledger({
    goals: [goal({})],
    recurring: [rec({ id: 'tv', startDate: '2026-07-20', endDate: '2026-10-20', amount: 5000, isSubscription: true })],
  })
  const w = whatIf(d, [
    item({ kind: 'cancel-subscriptions', recurringIds: ['tv'] }),
    item({ kind: 'expense-change', monthly: 5000 }),
  ], today, { months: 2 })
  expect(w.goals[0].monthsSooner).toBe(-6)
})

test('insights and notifications are specific, dismissible and private', () => {
  const d = ledger({
    accounts: accounts(), budgets: [budget({ id: 'b' })],
    recurring: [rec({ id: 'tv', name: 'TV', startDate: '2026-01-20', nextDate: '2026-06-20', isSubscription: true })],
    transactions: [
      ...['2026-03', '2026-04', '2026-05'].map((m) => tx({ date: `${m}-01`, amount: 2000, categoryId: 'food' })),
      tx({ date: '2026-06-10', amount: 15000, categoryId: 'food' }),
      tx({ date: '2026-04-20', amount: 1000, payee: 'TV', recurringId: 'tv' }), tx({ date: '2026-05-20', amount: 1200, payee: 'TV', recurringId: 'tv' }),
    ],
  })
  const list = insights(d, today)
  const ids = list.map((i) => i.id)
  expect(ids).toEqual(expect.arrayContaining(['budget-over:b:2026-06-01', 'spike:food:2026-06', 'price-rise:tv:2026-05-20']))
  expect(list.find((i) => i.id.startsWith('price'))!.body).toContain('$10.00 to $12.00')
  expect(notifications(d, today).map((x) => x.id)).toEqual(['overdue:tv:2026-06-20', 'budget-over:b:2026-06-01'])
  const hidden = { ...d, settings: { ...d.settings, privacy: true, dismissed: [ids[0]] } }
  expect(insights(hidden, today).map((i) => i.id)).toEqual(ids.slice(1))
  expect(JSON.stringify([insights(hidden, today), notifications(hidden, today)])).not.toContain('$')
})

test('empty data gives zeros, never NaN', () => {
  const d = ledger({ accounts: [], categories: [] })
  const w = whatIf(d, [], today)
  expect(w.scenario).toMatchObject({ lowest: { date: today, balance: 0 }, savingsRate: null, coverMonths: null, monthlyCashFlow: 0, firstNegative: null })
  expect([summary(d), byMonth(d), byDay(d)]).toEqual([{ income: 0, expenses: 0, net: 0, savingsRate: null }, [], []])
  expect([netWorth(d, today).net, portfolio(d, today).total, investmentReturn(d, '2026-01-01', today).ratio]).toEqual([0, 0, null])
  expect(budgetOverview(d, '2026-06', today).total).toMatchObject({ limit: 0, spent: 0, used: 0, safeDaily: 0, state: 'on-track' })
  expect([insights(d, today), notifications(d, today)]).toEqual([[], []])
  expect(JSON.stringify(w)).not.toContain('NaN')
})
