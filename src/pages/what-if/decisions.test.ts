import { describe, expect, it } from 'vitest'
import { createSampleData } from '@/data/sample'
import { whatIf } from '@/engine'
import { createDecision, exampleItems, financing, KIND_ORDER, pruneItems, roomFor, type DecisionOf } from './decisions'

const today = '2026-12-27'
const data = createSampleData(today)

describe('simulator decisions', () => {
  it('starts every kind with values that change the projection', () => {
    for (const kind of KIND_ORDER) {
      const r = whatIf(data, [createDecision(kind, data, today)], today)
      expect([kind, r.change.endBalance !== 0 || r.goals.some((g) => g.monthsSooner)]).toEqual([kind, true])
    }
  })

  it('drops links to deleted rows and keeps the array otherwise', () => {
    const items = KIND_ORDER.map((k) => createDecision(k, data, today))
    expect(pruneItems(items, data)).toBe(items)
    const next = pruneItems(items, { recurring: [], goals: [], accounts: [] })
    expect(next.map((i) => i.kind)).not.toContain('extra-debt')
    expect(next.find((i) => i.kind === 'cancel-subscriptions')).toMatchObject({ recurringIds: [] })
    expect(next.find((i) => i.kind === 'save-more')).not.toHaveProperty('goalId')
  })

  it('shows the same car payment the projection uses', () => {
    const car = { ...(exampleItems(data, today)[1] as DecisionOf<'car'>), upkeep: 0 }
    const { payment } = financing(car.price - car.down, car.apr, car.termMonths)
    const r = whatIf(data, [car], today, { months: 6 })
    // Bought in month 3, so three payments fall inside six months.
    expect(r.change.endBalance).toBe(-car.down - 3 * payment)
  })

  it('makes room above large values', () => {
    expect(roomFor(100, 4000)).toBe(4000)
    expect(roomFor(-5000, 4000)).toBe(7000)
  })
})
