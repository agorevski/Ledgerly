import { describe, expect, test } from 'vitest'
import { addDays, addMonths, diffDays, monthEnd, monthOf, parts } from '@/core/dates'
import type { Account, ISODate, LedgerData, Recurring } from '@/core/types'
import { validateLedger } from './export'
import { createSampleData } from './sample'

const cash = (d: LedgerData, id: string, day: ISODate) =>
  d.transactions.reduce((s, t) => {
    if (t.date > day) return s
    if (t.accountId === id) s += t.type === 'income' ? t.amount : -t.amount
    return t.toAccountId === id ? s + t.amount : s
  }, d.accounts.find((a) => a.id === id)!.openingBalance)

const value = (d: LedgerData, a: Account, day: ISODate) => {
  if (a.kind === 'asset') return a.valuations!.filter((v) => v.date <= day).at(-1)!.value
  let total = cash(d, a.id, day)
  for (const h of d.holdings.filter((x) => x.accountId === a.id)) {
    const price = h.prices.filter((p) => p.date <= day).at(-1)!.price
    for (const t of d.trades.filter((x) => x.holdingId === h.id && x.date <= day)) {
      const sign = t.kind === 'buy' ? 1 : -1
      total += sign * (t.shares * price - Math.round(t.shares * t.price)) - t.fee
    }
  }
  return total
}
const netWorth = (d: LedgerData, day: ISODate) => d.accounts.reduce((s, a) => s + value(d, a, day), 0)

const step = (r: Recurring, from: ISODate): ISODate => {
  const day = parts(r.startDate).d
  switch (r.frequency) {
    case 'weekly': return addDays(from, 7)
    case 'biweekly': return addDays(from, 14)
    case 'semimonthly': return parts(from).d === day ? `${monthOf(from)}-${r.secondDay}` : addMonths(from, 1, day)
    case 'monthly': return addMonths(from, 1, day)
    case 'quarterly': return addMonths(from, 3, day)
    case 'yearly': return addMonths(from, 12, day)
  }
}
const spentThisMonth = (d: LedgerData, today: ISODate, categoryId: string) =>
  d.transactions.filter((t) => t.type === 'expense' && monthOf(t.date) === monthOf(today))
    .flatMap((t) => t.splits ?? [{ categoryId: t.categoryId, amount: t.amount }])
    .reduce((s, p) => (p.categoryId === categoryId ? s + p.amount : s), 0)

const DAYS = ['2026-12-27', '2026-12-01', '2027-01-02', '2024-02-29', '2026-07-15', '2026-10-31', '2027-03-03']

describe.each(DAYS)('sample ending %s', (today) => {
  const d = createSampleData(today)

  test('is a valid ledger with nothing in the future', () => {
    expect(validateLedger(d)).toEqual({ errors: [], warnings: [] })
    const posted = [...d.transactions, ...d.trades, ...d.holdings.flatMap((h) => h.prices), ...d.goals.flatMap((g) => g.contributions), ...d.accounts.flatMap((a) => a.valuations ?? [])]
    expect(posted.filter((x) => x.date > today)).toEqual([])
    expect(d.transactions.length).toBeGreaterThan(2500)
    expect(d.transactions.length).toBeLessThan(3000)
    for (const h of d.holdings) expect(h.prices.map((p) => p.date)).toEqual([...new Set(h.prices.map((p) => p.date))].sort())
  })

  test('recurring series continue from what was posted, with one overdue bill', () => {
    for (const r of d.recurring) {
      const dates = d.transactions.filter((t) => t.recurringId === r.id).map((t) => t.date)
      let expected = r.startDate
      for (const date of dates) {
        expect(date, r.id).toBe(expected)
        expected = step(r, expected)
      }
      expect(r.nextDate, r.id).toBe(expected)
    }
    const late = d.recurring.filter((r) => r.nextDate <= today)
    expect(late.map((r) => [r.id, r.autopay])).toEqual([['r-water', false]])
    expect(diffDays(late[0].nextDate, today)).toBeLessThan(7)
  })

  test('balances stay believable every day', () => {
    for (let day = d.accounts[0].openingDate; day <= today; day = addDays(day, 1)) {
      expect(cash(d, 'checking', day), day).toBeGreaterThan(100000)
      expect(cash(d, 'wallet', day), day).toBeGreaterThanOrEqual(0)
      for (const card of ['card-everyday', 'card-travel']) {
        expect(cash(d, card, day), day).toBeGreaterThan(-450000)
        expect(cash(d, card, day), day).toBeLessThanOrEqual(0)
      }
    }
    for (const id of ['brokerage', 'roth']) {
      const trades = d.trades.filter((t) => d.holdings.find((h) => h.id === t.holdingId)!.accountId === id)
      for (const { date } of trades) {
        const net = trades.filter((t) => t.date <= date).reduce((s, t) => s + (t.kind === 'buy' ? -1 : 1) * Math.round(t.shares * t.price), 0)
        expect(cash(d, id, date) + net, `${id} ${date}`).toBeGreaterThanOrEqual(0)
      }
    }
    const saved = d.goals.reduce((s, g) => s + g.startingAmount + g.contributions.reduce((x, c) => x + c.amount, 0), 0)
    expect(saved).toBeLessThanOrEqual(cash(d, 'savings', today))
  })

  test('net worth, income and savings rate are in range', () => {
    const now = netWorth(d, today)
    expect(now).toBeGreaterThan(13500000)
    expect(now).toBeLessThan(15300000)
    let last = netWorth(d, d.accounts[0].openingDate)
    for (let i = -24; i < 0; i++) {
      const next = netWorth(d, monthEnd(monthOf(addMonths(today, i))))
      expect(next - last, String(i)).toBeGreaterThan(0)
      last = next
    }
    const full = d.transactions.filter((t) => t.date < `${monthOf(today)}-01`)
    const total = (type: string) => full.reduce((s, t) => (t.type === type ? s + t.amount : s), 0) / 24
    expect(total('income')).toBeGreaterThan(800000)
    expect(total('income')).toBeLessThan(950000)
    expect(total('expense')).toBeGreaterThan(450000)
    expect(total('expense')).toBeLessThan(600000)
    expect(1 - total('expense') / total('income')).toBeGreaterThan(0.37)
    expect(1 - total('expense') / total('income')).toBeLessThan(0.46)
  })
})

test.each(['2026-12-15', '2026-12-27', '2026-02-20', '2024-02-29', '2026-07-31'])('budget statuses on %s', (today) => {
  const d = createSampleData(today)
  const used = d.budgets.filter((b) => b.period === 'monthly').map((b) => [b.categoryId, spentThisMonth(d, today, b.categoryId) / b.amount] as const)
  expect(used.filter(([, r]) => r > 1).map(([c]) => c)).toEqual(['dining', 'shopping'])
  expect(used.filter(([, r]) => r > 0.88 && r <= 1).map(([c]) => c)).toEqual(['entertainment'])
})

test('is deterministic and includes the promised variety', () => {
  const d = createSampleData('2026-12-27')
  expect(createSampleData('2026-12-27')).toEqual(d)
  const some = (f: (t: LedgerData['transactions'][number]) => unknown) => d.transactions.filter(f).length
  expect(some((t) => t.splits)).toBeGreaterThan(5)
  expect(some((t) => t.type === 'expense' && t.amount < 0)).toBe(3)
  expect(some((t) => t.status === 'pending')).toBeGreaterThan(0)
  const prices = d.transactions.filter((t) => t.recurringId === 'r-streamly').map((t) => t.amount)
  expect([...new Set(prices)]).toEqual([1499, 1799])
})
