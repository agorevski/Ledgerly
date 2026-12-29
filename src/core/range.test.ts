import { describe, expect, it } from 'vitest'
import { resolveRange, type RangeChoice } from './range'

const span = (choice: RangeChoice, today: string, first?: string, last?: string) => {
  const { start, end } = resolveRange(choice, today, first, last)
  return [start, end]
}

describe('resolveRange', () => {
  it.each<[RangeChoice['preset'], string, string, string]>([
    ['this-month', '2026-03-15', '2026-03-01', '2026-03-15'],
    ['last-3-months', '2026-03-15', '2026-01-01', '2026-03-15'],
    ['last-3-months', '2026-01-10', '2025-11-01', '2026-01-10'],
    ['last-12-months', '2026-01-10', '2025-02-01', '2026-01-10'],
    ['last-month', '2026-01-10', '2025-12-01', '2025-12-31'],
    ['last-month', '2024-03-31', '2024-02-01', '2024-02-29'],
    ['this-year', '2026-01-01', '2026-01-01', '2026-01-01'],
    ['last-year', '2026-01-01', '2025-01-01', '2025-12-31'],
  ])('%s on %s runs from %s to %s', (preset, today, start, end) => {
    expect(span({ preset } as RangeChoice, today)).toEqual([start, end])
  })

  it('makes all time cover today and every transaction, also future-dated ones', () => {
    expect(span({ preset: 'all' }, '2026-03-15', '2020-05-02', '2026-04-01')).toEqual(['2020-05-02', '2026-04-01'])
    expect(span({ preset: 'all' }, '2026-03-15')).toEqual(['2026-03-15', '2026-03-15'])
  })

  it('keeps a custom range as given', () => {
    const range = resolveRange({ preset: 'custom', start: '2026-02-03', end: '2026-02-10' }, '2026-03-15')
    expect(range).toMatchObject({ preset: 'custom', start: '2026-02-03', end: '2026-02-10' })
    expect(range.label).toContain('–')
  })
})
