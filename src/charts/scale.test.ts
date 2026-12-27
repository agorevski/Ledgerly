import { describe, expect, it } from 'vitest'
import { axisMoneyLabels, heatLevels, monotoneSegments, niceScale, placeLabels, sliceAngles, timeTicks, type Pt } from './scale'

describe('niceScale', () => {
  it.each([[9135000, 14708653], [-52000, 31000], [-9000, -8000], [1, 3], [123456789, 123456999]])('covers %d..%d with even ticks', (lo, hi) => {
    const s = niceScale(lo, hi)
    expect(s.min).toBeLessThanOrEqual(lo)
    expect(s.max).toBeGreaterThanOrEqual(hi)
    expect(s.ticks.length).toBeGreaterThan(2)
    expect(s.ticks.length).toBeLessThan(8)
    if (s.min <= 0 && s.max >= 0) expect(s.ticks).toContain(0)
  })
  it('handles zero, constant and invalid input', () => {
    expect(niceScale(0, 0).ticks).toEqual([0])
    expect(niceScale(Infinity, -Infinity).ticks).toEqual([0])
    const c = niceScale(-5000, -5000)
    expect(c.min).toBeLessThan(-5000)
    expect(c.max).toBeGreaterThan(-5000)
  })
  it('starts at zero only when that does not flatten the data', () => {
    expect(niceScale(200, 500).min).toBe(0)
    expect(niceScale(900, 1000).min).toBeGreaterThan(0)
  })
})

it('axis labels stay distinct and exact', () => {
  expect(axisMoneyLabels([0, 250000, 500000])).toEqual(['$0', '$2.5k', '$5k'])
  expect(axisMoneyLabels([122000000, 122500000])).toEqual(['$1,220,000', '$1,225,000'])
  expect(axisMoneyLabels([0, 25])).toEqual(['$0.00', '$0.25'])
})

it('smoothing never leaves the range of the two neighbouring points', () => {
  const p: Pt[] = [0, 0, 100, 99, 5, 5, 5, -80, 200, 0].map((y, i) => [i * i + i, y])
  monotoneSegments(p).forEach((s, i) => {
    const lo = Math.min(p[i][1], p[i + 1][1]) - 1e-9
    const hi = Math.max(p[i][1], p[i + 1][1]) + 1e-9
    for (const c of s) {
      expect(c[1]).toBeGreaterThanOrEqual(lo)
      expect(c[1]).toBeLessThanOrEqual(hi)
    }
  })
})

describe('timeTicks', () => {
  it('uses days for short ranges', () => {
    const t = timeTicks(['2026-12-01', '2026-12-31'], 6)
    expect(t.map((x) => x.label)).toEqual(['Dec 1', 'Dec 7', 'Dec 13', 'Dec 19', 'Dec 25', 'Dec 31'])
  })
  it('labels month-end data at its own points', () => {
    const t = timeTicks(['2026-09-30', '2026-10-31', '2026-11-30', '2026-12-24'], 8)
    expect(t).toEqual([
      { date: '2026-09-30', label: 'Sep' }, { date: '2026-10-31', label: 'Oct' },
      { date: '2026-11-30', label: 'Nov' }, { date: '2026-12-24', label: 'Dec' },
    ])
  })
  it('marks years in long ranges and respects the maximum', () => {
    const t = timeTicks(['2023-02-10', '2023-02-11', '2026-12-24'], 5)
    expect(t.map((x) => x.label)).toEqual(['2024', '2025', '2026'])
    expect(timeTicks(['2026-12-24'], 5)).toHaveLength(1)
  })
})

it('placeLabels clamps to the edges and drops collisions', () => {
  expect(placeLabels([{ x: 0, w: 40 }, { x: 45, w: 40 }, { x: 100, w: 40 }], 0, 100)).toEqual([20, null, 80])
})

it('sliceAngles fills the circle and keeps tiny slices visible', () => {
  const a = sliceAngles([100000, 1, 1, 30], 0.05)
  expect(a.reduce((x, y) => x + y)).toBeCloseTo(Math.PI * 2)
  expect(Math.min(...a)).toBeGreaterThanOrEqual(0.05 - 1e-9)
})

it('heatLevels ranks around outliers', () => {
  const level = heatLevels([1, 2, 3, 4, 100000])
  expect([0, 1, 2, 3, 4, 100000].map(level)).toEqual([0, 1, 2, 3, 4, 4])
  expect(heatLevels([5, 5])(5)).toBe(2)
})
