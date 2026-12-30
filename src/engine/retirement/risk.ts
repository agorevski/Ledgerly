import type { LedgerData, TaxTreatment } from '@/core/types'
import { exposure, NOT_APPLICABLE } from '../exposure'
import type { Plan, YearFlow } from './plan'
import { positions, type Position } from '../investments'

export const riskDefaults = {
  riskStocks: 60, riskBonds: 35,
  riskStockDrop: 40, riskBondDrop: 10, riskPropertyDrop: 25, riskCryptoDrop: 70,
  riskLimit: 10, riskYears: 5, riskGainTax: 20, riskReserveYears: 2,
  riskNominalYield: 4, riskRealYield: 1.5,
}

const classes = ['Stocks', 'Bonds', 'Cash'] as const
type Bucket = typeof classes[number]
const bucket = (key: string) => {
  switch (key) {
    case 'us-stock': case 'intl-stock': return 'Stocks'
    case 'bond': return 'Bonds'
    case 'cash': return 'Cash'
    case 'crypto': return 'Crypto'
    case 'real-estate': return 'Property'
    default: return 'Other'
  }
}

export function riskSnapshot(data: LedgerData, today: string) {
  const { total, debts, breakdowns } = exposure(data, today, { scope: 'investments' })
  const accounts = new Map(data.accounts.filter(a => a.kind === 'investment').map(a => [a.id, a]))
  const held = positions(data, today).filter(p => accounts.has(p.holding.accountId) && p.shares > 0)
    .sort((a, b) => b.value - a.value)
  const byHolding = new Map(held.map(p => [p.holding.id, p.holding.accountId]))
  const empty = () => ({ Stocks: 0, Bonds: 0, Cash: 0, Crypto: 0, Property: 0, Other: 0 })
  const amounts = empty()
  const locations = [...accounts.values()].map(account => ({ account, amounts: empty() }))
  const byAccount = new Map(locations.map(l => [l.account.id, l.amounts]))
  for (const slice of breakdowns.assetClass.slices) {
    const key = bucket(slice.key)
    amounts[key] += slice.value
    for (const source of slice.sources) {
      const row = byAccount.get(byHolding.get(source.id) ?? source.id)
      if (row) row[key] += source.value
    }
  }
  const companies = breakdowns.company.slices.filter(s => !s.unknown && s.key !== NOT_APPLICABLE)
  const unlisted = breakdowns.company.slices.find(s => s.unknown)?.value ?? 0
  const unpriced = held.filter(p => !p.price || p.estimated)
  return { total, debts, amounts, locations, held, accounts, companies, unlisted, unpriced }
}

type Snapshot = ReturnType<typeof riskSnapshot>
type Settings = typeof riskDefaults & Pick<Plan, 'essential' | 'flex' | 'legacy'>
const percent = (n: number) => Math.max(0, Math.min(100, n))

export function reserveLadder(plan: Settings & Pick<Plan, 'age' | 'retire' | 'year' | 'end' | 'inflation'>, flows: YearFlow[]) {
  const start = Math.max(0, plan.retire - plan.age)
  const length = Math.min(30, Math.max(0, Math.round(plan.riskReserveYears)), plan.end - plan.age + 1 - start)
  if (length <= 0 || flows.length < start + length || plan.riskNominalYield <= -100 || plan.riskRealYield <= -100) return null
  const rows = flows.slice(start, start + length).map((flow, i) => {
    // Spending comes before returns, so a liability due now needs cash, not a year of discounting.
    const years = start + i
    const gap = Math.max(0, plan.essential + flow.cost - flow.income)
    const nominal = gap * (1 + plan.inflation / 100) ** years
    return {
      year: plan.year + years, gap, nominal: Math.round(nominal),
      treasury: Math.round(nominal / (1 + plan.riskNominalYield / 100) ** years),
      tips: Math.round(gap / (1 + plan.riskRealYield / 100) ** years),
    }
  })
  return {
    rows, treasury: rows.reduce((sum, row) => sum + row.treasury, 0),
    tips: rows.reduce((sum, row) => sum + row.tips, 0),
  }
}

export function rebalance({ amounts, locations, debts, unpriced }: Snapshot, plan: Settings) {
  const base = amounts.Stocks + amounts.Bonds + amounts.Cash
  if (!base || debts || unpriced.length || plan.riskStocks < 0 || plan.riskBonds < 0 || plan.riskStocks + plan.riskBonds > 100) return null
  const stocks = Math.round(base * plan.riskStocks / 100)
  const invested = Math.round(base * (plan.riskStocks + plan.riskBonds) / 100)
  const targets = { Stocks: stocks, Bonds: invested - stocks, Cash: base - invested }
  const trades: { account: string; from: Bucket; to: Bucket; value: number }[] = []
  const gap = { ...targets }
  const available = locations.map(row => ({ account: row.account, amounts: { ...row.amounts } }))
  for (const key of classes) gap[key] -= amounts[key]
  // Each exchange stays within one account. Prefer sheltering interest and avoid taxable sales where possible.
  for (const to of ['Bonds', 'Stocks', 'Cash'] as const) {
    const priority = to === 'Bonds' ? ['tax-deferred', 'tax-free', 'taxable'] : ['tax-free', 'tax-deferred', 'taxable']
    const rank = (tax?: TaxTreatment) => tax ? priority.indexOf(tax) : 3
    const order = [...available].sort((a, b) => rank(a.account.taxTreatment) - rank(b.account.taxTreatment))
    for (const from of ['Cash', 'Bonds', 'Stocks'] as const) {
      for (const row of order) {
        const value = Math.min(gap[to], -gap[from], row.amounts[from])
        if (value <= 0) continue
        trades.push({ account: row.account.id, from, to, value })
        row.amounts[from] -= value
        gap[to] -= value
        gap[from] += value
      }
    }
  }
  return { base, trades, rows: classes.map(key => ({ key, actual: amounts[key], target: targets[key] })) }
}

export function stressPortfolio({ amounts, total, unpriced }: Snapshot, plan: Settings) {
  const loss = (amounts.Stocks * percent(plan.riskStockDrop) + amounts.Bonds * percent(plan.riskBondDrop)
    + amounts.Property * percent(plan.riskPropertyDrop) + amounts.Crypto * percent(plan.riskCryptoDrop)) / 100
  const exposed = total - amounts.Other - amounts.Cash
  const strategies = [
    { label: 'Current mix', goal: amounts.Cash },
    { label: 'Spending buffer', goal: (plan.essential + plan.flex) * plan.riskReserveYears },
    { label: 'Essentials + legacy reserve', goal: plan.essential * plan.riskReserveYears + plan.legacy },
  ].map(({ label, goal }) => {
    const shift = Math.min(exposed, Math.max(0, goal - amounts.Cash))
    const reserve = amounts.Cash + shift
    return { label, reserve, shortfall: Math.max(0, goal - reserve), loss: exposed ? Math.round(loss * (exposed - shift) / exposed) : 0 }
  })
  return { strategies, complete: total > 0 && !amounts.Other && !unpriced.length }
}

export function diversify(position: Position, treatment: TaxTreatment | undefined, total: number, plan: Settings) {
  const years = Math.max(1, Math.min(30, Math.round(plan.riskYears)))
  const sale = Math.max(0, position.value - Math.floor(total * percent(plan.riskLimit) / 100))
  if (!sale || !position.price || position.estimated) return []
  const gain = position.basis === 'known' ? Math.round(position.unrealised * sale / position.value) : null
  const tax = !treatment ? null : treatment !== 'taxable' ? 0
    : gain === null ? null : Math.round(Math.max(0, gain) * percent(plan.riskGainTax) / 100)
  return Array.from({ length: years }, (_, i) => {
    const before = Math.round(sale * i / years)
    const after = Math.round(sale * (i + 1) / years)
    const part = (amount: number) => Math.round(amount * (after / sale)) - Math.round(amount * (before / sale))
    return {
      year: i + 1, sell: after - before, remaining: position.value - after,
      gain: gain === null ? null : part(gain), tax: tax === null ? null : part(tax),
    }

  })
}

export function compareSales(position: Position, treatment: TaxTreatment | undefined, total: number, plan: Settings) {
  const drop = {
    Stocks: plan.riskStockDrop, Bonds: plan.riskBondDrop, Property: plan.riskPropertyDrop,
    Crypto: plan.riskCryptoDrop, Cash: 0, Other: null,
  }[bucket(position.holding.assetClass)]
  return [1, 3, 5].flatMap(years => {
    const sales = diversify(position, treatment, total, { ...plan, riskYears: years })
    if (!sales.length) return []
    const first = sales[0]
    return [{
      years, first, downside: drop === null ? null : Math.round(first.remaining * percent(drop) / 100),
      tax: first.tax === null ? null : sales.reduce((sum, sale) => sum + sale.tax!, 0),
    }]
  })
}
