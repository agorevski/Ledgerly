import type { Plan, YearFlow } from './fire'

export const taxDefaults = {
  taxOrder: 0, taxJoint: 0, taxState: 0, taxGain: 0, taxBasis: 0,
  taxConvert: 0, taxThrough: 64, taxHarvest: 0, taxRule55: 0, taxSepp: 0,
  taxAcaLimit: 0, taxIrmaa: 0, taxWageRate: 0, taxCompareMax: 5000000,
}

export const drawOrders = ['Taxable → deferred → Roth', 'Deferred → taxable → Roth', 'Roth → taxable → deferred']

// IRS Publication 590-B, Table III, ages 72–120+.
const divisors = [
  27.4, 26.5, 25.5, 24.6, 23.7, 22.9, 22, 21.1, 20.2, 19.4, 18.5, 17.7, 16.8, 16, 15.2, 14.4,
  13.7, 12.9, 12.2, 11.5, 10.8, 10.1, 9.5, 8.9, 8.4, 7.8, 7.3, 6.8, 6.4, 6, 5.6, 5.2, 4.9,
  4.6, 4.3, 4.1, 3.9, 3.7, 3.5, 3.4, 3.3, 3.1, 3, 2.9, 2.8, 2.7, 2.5, 2.3, 2,
]
const positive = (n: number) => Math.max(0, n)
const { min, round } = Math

// 2026 IRS Rev. Proc. 2025-32. Ordinary taxable income stacks below long-term gains.
function federal(ordinary: number, gains: number, joint: boolean) {
  const deduction = joint ? 3220000 : 1610000
  const base = positive(ordinary - deduction)
  const limits = joint ? [24800, 100800, 211400, 403550, 512450, 768700] : [12400, 50400, 105700, 201775, 256225, 640600]
  const increases = [.02, .10, .02, .08, .03, .02]
  const incomeTax = limits.reduce((sum, limit, i) => sum + positive(base - limit * 100) * increases[i], base * .1)
  const top = positive(ordinary + gains - deduction)
  const over = (limit: number) => positive(top - Math.max(base, limit))
  return round(incomeTax + over(joint ? 9890000 : 4945000) * .15 + over(joint ? 61370000 : 54550000) * .05)
}

function taxableSocial(social: number, income: number, joint: boolean) {
  const provisional = income + social / 2
  const lower = joint ? 3200000 : 2500000
  const upper = joint ? 4400000 : 3400000
  const first = min(social, upper - lower, positive(provisional - lower)) / 2
  return round(min(social * .85, first + positive(provisional - upper) * .85))
}

// CMS 2026 monthly Part B + Part D adjustments, annualized per beneficiary.
function surcharge(magi: number, joint: boolean) {
  const limit = joint ? 2 : 1
  if (magi >= (joint ? 75000000 : 50000000)) return 57800 * 12
  const tier = [109000, 137000, 171000, 205000].filter(n => magi > n * 100 * limit).length
  return [0, 9570, 24040, 38500, 52960][tier] * 12
}

type Flow = YearFlow & { social?: number; ordinary?: number }

/** Deterministic start-of-year cash flows, followed by the plan's mean real return. */
export function taxPlan(plan: Plan, flows: Flow[]) {
  const p: Plan = { ...taxDefaults, ...plan }
  const wageRate = min(75, positive(p.taxWageRate))
  const birth = p.year - p.age
  const rmdAge = birth >= 1960 ? 75 : birth >= 1951 ? 73 : birth >= 1949 ? 72 : 71
  const inflation = 1 + p.inflation / 100
  const growth = (1 + p.mean / 100) / inflation
  let { taxable, deferred, free } = p
  let basis = round(taxable * (1 - p.taxGain / 100))
  let accessible = min(free, p.taxBasis)
  let eligible = p.retire >= 55 && p.retire < 60 ? min(deferred, p.taxRule55) : 0
  let loss = 0
  const ladder: number[] = []
  const history: { magi: number; joint: boolean }[] = []
  const rows = flows.map((flow, i) => {
    const age = p.age + i
    const retired = age >= p.retire
    const survivor = p.incCouple && p.incDeath >= p.age && age >= p.incDeath
    const joint = !!p.taxJoint && !(survivor && age > p.incDeath)
    const alive = !survivor || !!p.incPartnerDies
    const partner = p.incCouple && (!survivor || !p.incPartnerDies)
    const other = p.incPartnerAge + i
    const wages = (alive && !retired ? p.wages : 0) + (partner && other < p.incPartnerRetire ? p.incPartnerWages : 0)
    const gross = round(wages / (1 - wageRate / 100))
    const social = flow.social ?? 0
    const pension = flow.ordinary ?? positive((flow.benefits ?? 0) - social)
    const medicare = Number(alive && age >= 65) + Number(!!partner && other >= 65)
    const bridge = Number(alive && age < 65) + Number(!!partner && other < 65)
    const lookback = history[i - 2]
    const irmaa = p.taxIrmaa && medicare ? lookback ? medicare * surcharge(lookback.magi, lookback.joint) : null : 0
    const subsidy = min(p.incBridge ?? 0, p.incSubsidy ?? 0)
    const credit = round(bridge * subsidy * ((100 + (p.incMedicalRate ?? p.inflation)) / (100 + p.inflation)) ** i)
    const rmd = age >= rmdAge ? round(deferred / divisors[Math.max(0, age - 72)]) : 0
    const seppDue = retired && p.retire < 60 && age < Math.max(60, p.retire + 5)
      ? round(p.taxSepp / inflation ** (age - p.retire)) : 0
    const sepp = min(deferred, seppDue)
    const mandatory = Math.max(rmd, sepp)
    const matured = round((ladder[i - 5] ?? 0) / inflation ** 5)
    accessible = min(free, accessible + matured)
    const available = age >= 60 ? free : accessible
    const unlocked = age >= 60 ? deferred - mandatory : retired ? min(eligible, deferred - mandatory) : 0
    const need = p.essential + p.flex + flow.cost - flow.income - mandatory

    function bill(distribution: number, realized: number) {
      const gains = positive(realized - loss)
      const deduction = min(300000, positive(loss - realized), gross + pension + distribution)
      const ordinary = gross + pension + distribution - deduction
      const taxableSS = taxableSocial(social, ordinary + gains, joint)
      const magi = ordinary + gains + taxableSS
      const acaMagi = ordinary + gains + social
      const aca = p.taxAcaLimit && acaMagi > p.taxAcaLimit ? credit : 0
      const state = round((magi - gross) * p.taxState / 100)
      const niit = round(min(gains, positive(magi - (joint ? 25000000 : 20000000))) * .038)
      const us = federal(ordinary + taxableSS, gains, joint) - federal(gross, 0, joint) + niit
      return { us, state, magi, acaMagi, aca, tax: us + state + aca + (irmaa ?? 0), carry: positive(loss - realized - deduction) }
    }

    function draw(target: number, optional: boolean) {
      let left = positive(target)
      const take = (limit: number) => {
        const amount = min(left, limit)
        left -= amount
        return amount
      }
      const early = p.taxOrder === 1 ? take(unlocked) : 0
      const rothFirst = p.taxOrder === 2 ? take(available) : 0
      const sale = take(taxable)
      const extra = p.taxOrder === 1 ? early : take(unlocked)
      const roth = p.taxOrder === 2 ? rothFirst : take(available)
      const distribution = mandatory + extra
      const conversion = optional && retired && age <= p.taxThrough ? min(p.taxConvert, deferred - distribution) : 0
      const soldBasis = taxable ? round(basis * (sale / taxable)) : 0
      const gain = sale - soldBasis
      const embedded = taxable - basis - gain
      const harvest = optional && retired ? Math.sign(embedded) * min(Math.abs(embedded), p.taxHarvest) : 0
      const taxes = bill(distribution + conversion, gain + harvest)
      const surplus = sale + extra + roth - need - taxes.tax
      return { ...taxes, sale, soldBasis, gain, harvest, distribution, roth, conversion, surplus }
    }

    // An ACA cliff breaks monotonicity. Find the first sufficient draw without
    // the cliff before grossing up again with a fixed subsidy loss if triggered.
    const maximum = taxable + unlocked + available
    function fund(optional: boolean, lost = 0): ReturnType<typeof draw> {
      let low = 0
      let high = maximum
      while (low < high) {
        const mid = low + Math.floor((high - low) / 2)
        if (mid === high || mid + 1 === mid) break
        const quote = draw(mid, optional)
        if (quote.surplus + quote.aca < lost) low = mid + 1
        else high = mid
      }
      const funded = draw(high, optional)
      return !lost && funded.aca ? fund(optional, funded.aca) : funded
    }
    const proposed = fund(true)
    const result = proposed.surplus < 0 && (proposed.conversion || proposed.harvest) ? fund(false) : proposed
    const { sale, soldBasis, harvest, conversion, roth, distribution, surplus } = result
    const saved = positive(surplus)
    const gap = min(positive(-surplus), deferred - mandatory - unlocked + free - available)
    const shortfall = positive(-surplus - gap)
    const remainingBasis = basis - soldBasis + harvest + saved
    const remaining = taxable - sale + saved
    const pretax = deferred - distribution - conversion
    const after = free - roth + conversion
    const liquidation = bill(deferred, taxable - basis)
    const net = remaining + pretax + after - (liquidation.tax - result.tax)
    history.push({ magi: result.magi, joint })
    ladder.push(conversion)
    loss = round(result.carry / inflation)
    basis = round(remainingBasis / inflation)
    accessible = round(positive(accessible - roth) / inflation)
    eligible = round(min(pretax, positive(eligible - (distribution - mandatory))) * growth)
    taxable = round(remaining * growth)
    deferred = round(pretax * growth)
    free = round(after * growth)
    return { ...result, age, irmaa, rmd, sepp, missedSepp: seppDue - sepp, matured, available, gap, shortfall, net, pretax, remaining, after }
  })
  return { rows, rmdAge, total: rows.reduce((n, row) => n + row.tax, 0), net: rows.at(-1)?.net }
}

export function compareTax(plan: Plan, flows: Flow[]) {
  const selected = plan.taxConvert ?? 0
  const cap = positive(plan.taxCompareMax ?? taxDefaults.taxCompareMax)
  const amounts = new Set([selected, 0, round(cap / 2), cap])
  const scenarios = [...amounts].flatMap(taxConvert => drawOrders.map((_, taxOrder) => {
    const patch = { taxConvert, taxOrder }
    const result = taxPlan({ ...plan, ...patch }, flows)
    const miss = result.rows.find(r => r.gap || r.shortfall || r.missedSepp)
    const converted = result.rows.reduce((sum, r) => sum + r.conversion, 0)
    const premiums = result.rows.reduce((sum, r) => sum + r.aca + (r.irmaa ?? 0), 0)
    const funded = !miss && result.net !== undefined && result.net >= 0
    const current = taxConvert === selected && taxOrder === (plan.taxOrder ?? 0)
    return { ...result, patch, current, miss, converted, premiums, funded }
  }))
  return scenarios.sort((a, b) => Number(b.funded) - Number(a.funded)
    || (a.funded ? (b.net ?? 0) - (a.net ?? 0) : 0) || Number(b.current) - Number(a.current))
}
