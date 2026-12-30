import type { Plan } from './plan'

/** Ages are indexed by the primary's age, even if the partner survives them. */
export function householdTimeline(p: Plan, length = p.end - p.age + 1) {
  const couple = !!p.incCouple
  const death = couple && p.incDeath >= p.age && p.incDeath ? p.incDeath - p.age : Infinity
  const primaryDies = !p.incPartnerDies
  const medicalGrowth = (100 + (p.incMedicalRate ?? p.inflation)) / (100 + p.inflation)
  const years = Array.from({ length }, (_, i) => {
    const age = p.age + i
    const other = p.incPartnerAge + i
    const survivor = i >= death
    const alive = !survivor || !primaryDies
    const partnerAlive = couple && (!survivor || primaryDies)
    const retired = age >= p.retire
    const wages = (alive && !retired ? p.wages : 0)
      + (partnerAlive && other < p.incPartnerRetire ? p.incPartnerWages : 0)
    const medicare = Number(alive && age >= 65) + Number(partnerAlive && other >= 65)
    const bridge = Number(alive && age < 65) + Number(partnerAlive && other < 65)
    return { age, other, survivor, alive, partnerAlive, retired, wages, medicare, bridge, medicalFactor: medicalGrowth ** i }
  })
  return { years, death, primaryDies }
}
