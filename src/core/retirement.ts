// Keep domains separate here, but store their keys flat so older plans need no migration.
const range = (min: number, max: number, whole = false) => ({ min, max, whole })
const integer = (min: number, max: number) => range(min, max, true)
const cents = integer(0, Number.MAX_SAFE_INTEGER)
const flag = integer(0, 1)
const adult = integer(18, 120)
const claim = integer(62, 70)
const percent = range(0, 100)

const lifetime = {
  age: integer(18, 119), retire: adult, end: adult, target: integer(1, 100),
  manual: flag, taxable: cents, deferred: cents, free: cents, unknown: cents,
  mean: range(-25, 30), volatility: range(0, 60), inflation: range(-5, 25),
}
const spending = {
  essential: cents, flex: cents, legacy: cents, wages: cents,
  policy: integer(0, 4), rate: percent, floor: integer(0, 100), ceiling: integer(100, 500),
}
const income = {
  incCouple: flag, incPartnerAge: adult, incPartnerRetire: adult, incPartnerWages: cents,
  incSocial: cents, incClaim: claim, incPartnerSocial: cents, incPartnerClaim: claim,
  incPension: cents, incStart: adult, incCola: range(0, 20), incSurvivor: integer(0, 100),
  incLump: cents, incTakeLump: flag,
  incDeath: integer(0, 120), incPartnerDies: flag, incInsurance: cents, incPremium: cents, incTerm: integer(0, 120),
  incBridge: cents, incSubsidy: cents, incMedicare: cents, incMedicalRate: range(0, 20),
  incCare: cents, incCareStart: adult, incCareYears: integer(0, 100),
}
const risk = {
  riskStocks: percent, riskBonds: percent,
  riskStockDrop: percent, riskBondDrop: percent, riskPropertyDrop: percent, riskCryptoDrop: percent,
  riskLimit: percent, riskYears: integer(1, 30), riskGainTax: percent, riskReserveYears: integer(0, 30),
  riskNominalYield: range(-5, 100), riskRealYield: range(-5, 100),
}
const tax = {
  includeTax: flag, taxOrder: integer(0, 2), taxJoint: flag, taxState: range(0, 20), taxGain: range(-500, 100),
  taxBasis: cents, taxConvert: cents, taxThrough: adult, taxHarvest: cents, taxRule55: cents, taxSepp: cents,
  taxAcaLimit: cents, taxIrmaa: flag, taxWageRate: range(0, 75), taxCompareMax: cents,
}

const rules = { ...lifetime, ...spending, ...income, ...risk, ...tax }
export type RetirementAssumptions = Record<keyof typeof rules, number>
export function assumptionField(key: keyof RetirementAssumptions) {
  const rule = rules[key]
  return { ...rule, money: rule === cents }
}
const isRetirementKey = (key: string): key is keyof RetirementAssumptions => Object.hasOwn(rules, key)

/** Check only supplied assumptions on restore; check again after resolving defaults and live balances. */
export function retirementProblem(a: Partial<RetirementAssumptions>): string | null {
  for (const key of Object.keys(a)) {
    if (!isRetirementKey(key)) return `Unknown retirement assumption: ${key}.`
    const n = a[key]
    const rule = rules[key]
    if (rule === cents) {
      if (n === undefined || !Number.isSafeInteger(n) || n < 0) return `${key} must be a nonnegative whole number of cents.`
    } else if (n === undefined || !Number.isFinite(n) || n < rule.min || n > rule.max || (rule.whole && !Number.isInteger(n))) {
      return `${key} must be a ${rule.whole ? 'whole ' : ''}number from ${rule.min} to ${rule.max}.`
    }
  }
  const { age, retire, end, riskStocks, riskBonds } = a
  if ((age !== undefined && retire !== undefined && age > retire) ||
      (age !== undefined && end !== undefined && age > end) ||
      (retire !== undefined && end !== undefined && retire > end))
    return 'Set ages in order: current age, retirement, then final age.'
  if (riskStocks !== undefined && riskBonds !== undefined && riskStocks + riskBonds > 100)
    return 'Stock and bond allocations cannot exceed 100% combined.'
  if (a.incCouple && a.incDeath && age !== undefined && a.incDeath < age)
    return 'Set the first death at or after your current age, or enter 0 to turn it off.'
  return null
}
