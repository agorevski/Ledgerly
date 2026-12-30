import type { Plan, YearFlow } from './fire'

export const incomeDefaults = {
  incCouple: 0, incPartnerAge: 45, incPartnerWages: 0, incPartnerRetire: 65,
  incSocial: 0, incClaim: 67, incPartnerSocial: 0, incPartnerClaim: 67,
  incPension: 0, incStart: 65, incCola: 0, incSurvivor: 50, incLump: 0, incTakeLump: 0,
  incDeath: 0, incPartnerDies: 0, incInsurance: 0, incPremium: 0, incTerm: 80,
  incBridge: 0, incSubsidy: 0, incMedicare: 0, incMedicalRate: 4,
  incCare: 0, incCareStart: 85, incCareYears: 3,
}

// Whole-year US retirement factors for a full retirement age of 67.
function socialSecurity(full: number, age: number) {
  const early = Math.max(0, 67 - age)
  return Math.round(full * (1 - Math.min(early, 3) / 15 - Math.max(0, early - 3) / 20 + Math.max(0, age - 67) * .08))
}

interface IncomeYear extends YearFlow {
  social: number
  ordinary: number
  benefits: number
  pension: number
  insurance: number
  medical: number
  survivor: boolean
}

export function incomePlan(p: Plan): IncomeYear[] {
  const couple = !!p.incCouple
  const death = couple && p.incDeath >= p.age && p.incDeath ? p.incDeath - p.age : Infinity
  const primaryDies = !p.incPartnerDies
  const medicalGrowth = (100 + p.incMedicalRate) / (100 + p.inflation)
  const medical = (age: number) => age >= 65 ? p.incMedicare : Math.max(0, p.incBridge - p.incSubsidy)
  const own = socialSecurity(p.incSocial, p.incClaim)
  const partner = socialSecurity(p.incPartnerSocial, p.incPartnerClaim)
  const survivorBenefit = primaryDies
    ? socialSecurity(p.incSocial, Math.min(p.incClaim, Math.max(67, p.age + death)))
    : socialSecurity(p.incPartnerSocial, Math.min(p.incPartnerClaim, Math.max(67, p.incPartnerAge + death)))

  return Array.from({ length: p.end - p.age + 1 }, (_, i) => {
    const age = p.age + i
    const other = p.incPartnerAge + i
    const survivor = i >= death
    const alive = !survivor || !primaryDies
    const partnerAlive = couple && (!survivor || primaryDies)
    const wages = (alive && age < p.retire ? p.wages : 0)
      + (partnerAlive && other < p.incPartnerRetire ? p.incPartnerWages : 0)
    const individual = (alive && age >= p.incClaim ? own : 0)
      + (partnerAlive && other >= p.incPartnerClaim ? partner : 0)
    const social = survivor && (alive ? age : other) >= 60 ? Math.max(individual, survivorBenefit) : individual

    const years = age - p.incStart
    const pension = !p.incTakeLump && years >= 0
      ? Math.round(p.incPension * (alive ? 1 : p.incSurvivor / 100)
        * ((100 + p.incCola) / (100 + p.inflation)) ** Math.min(i, years))
      : 0
    const ordinary = pension + (alive && p.incTakeLump && years === 0 ? p.incLump : 0)
    const benefits = social + ordinary
    const care = alive && age >= p.incCareStart && age < p.incCareStart + p.incCareYears ? p.incCare : 0
    const health = (alive ? medical(age) : 0) + (partnerAlive ? medical(other) : 0)
    const costOfCare = Math.round((health + care) * medicalGrowth ** i)
    const insured = couple && age <= p.incTerm
    const insurance = insured && i === death ? p.incInsurance : 0
    const cost = costOfCare + (insured && !survivor ? p.incPremium : 0)
    return { income: wages + benefits + insurance, cost, social, ordinary, benefits, pension, insurance, medical: costOfCare, survivor }
  })
}

export function claimingOptions(plan: Plan) {
  const ages = (age: number, selected: number, amount: number) =>
    !amount || selected < age ? [selected] : [62, 63, 64, 65, 66, 67, 68, 69, 70].filter(a => a >= age)
  const primary = ages(plan.age, plan.incClaim, plan.incSocial)
  const partner = ages(plan.incPartnerAge, plan.incPartnerClaim, plan.incCouple && plan.incPartnerSocial)
  return primary.flatMap(incClaim => partner.map(incPartnerClaim => {
    const flows = incomePlan({ ...plan, incClaim, incPartnerClaim })
    return { incClaim, incPartnerClaim, total: flows.reduce((sum, y) => sum + y.social, 0) }
  })).sort((a, b) => b.total - a.total)
}

export function pensionComparison(plan: Plan) {
  let total = 0
  let breakEven: number | undefined
  for (const [i, y] of incomePlan({ ...plan, incTakeLump: 0 }).entries()) {
    total += y.pension
    if (plan.incLump && total >= plan.incLump) breakEven ??= plan.age + i
  }
  return { total, breakEven }
}

/** Straight-line bridge check, not the market or tax simulation. Unknown balances stay unallocated. */
export function incomeCoverage(p: Plan) {
  let accessible = p.taxable
  let retirement = p.deferred + p.free
  let survivorNeed = 0
  const rows = incomePlan(p).map((y, i) => {
    const age = p.age + i
    const need = p.essential + y.cost
    const guaranteed = y.social + y.pension
    if (y.survivor) survivorNeed += Math.max(0, need - y.income + y.insurance)
    const gap = Math.max(0, need - y.income)
    const liquid = Math.min(accessible, gap)
    accessible += Math.max(0, y.income - need) - liquid
    const draw = age >= 60 ? Math.min(retirement, gap - liquid) : 0
    retirement -= draw
    return { ...y, age, need, guaranteed, liquid, draw, short: gap - liquid - draw }
  })
  return { rows, survivorNeed, uninsured: Math.max(0, survivorNeed - (p.incDeath <= p.incTerm ? p.incInsurance : 0)) }
}
