import { expect, test } from 'vitest'
import { investmentCheckpoint, investmentsFrom, investmentWindow } from '../src/plaid.ts'

const NOW = Date.parse('2026-06-15T12:00:00Z')
const OLDEST = '2024-06-15'

test('the first week asks for everything, and trusts only what has arrived', () => {
  for (const seen of [undefined, { first: '2026-06-12', through: '2026-06-14' }]) {
    const w = investmentWindow(seen, ['a'], NOW)
    expect(w).toEqual({ from: OLDEST, to: '2026-06-16', full: true, settled: false, held: ['a'] })
    expect(investmentCheckpoint(seen, w, NOW, true)).toEqual({ first: seen?.first ?? '2026-06-15', through: '2026-06-15' })
    expect(investmentsFrom(w, true, ['2026-05-02', '2026-03-01'])).toBe('2026-03-01')
    expect(investmentsFrom(w, false, ['2026-03-01'])).toBeUndefined()
  }
})

test('after the first week the whole history is read once, then only recent weeks', () => {
  const seen = { first: '2026-06-01', through: '2026-06-10' }
  const once = investmentWindow(seen, ['a'], NOW)
  expect([once.from, once.full, once.settled]).toEqual([OLDEST, true, true])
  expect(investmentCheckpoint(seen, once, NOW, true)).toEqual({ first: '2026-06-01', through: '2026-06-15', full: ['a'] })
  expect(investmentCheckpoint(seen, once, NOW, false)).toEqual({ first: '2026-06-01', through: '2026-06-15' })
  expect(investmentsFrom(once, true, [])).toBe(OLDEST)

  const later = investmentWindow({ ...seen, full: ['a'] }, ['a'], NOW)
  expect([later.from, later.full]).toEqual(['2026-04-11', false])
  expect(investmentCheckpoint({ ...seen, full: ['a'] }, later, NOW, false)).toEqual({ first: '2026-06-01', through: '2026-06-15', full: ['a'] })
  expect(investmentsFrom(later, true, ['2026-05-01'])).toBeUndefined()
})

test('a new account needs its own history once', () => {
  const w = investmentWindow({ first: '2026-06-01', through: '2026-06-10', full: ['a'] }, ['a', 'b'], NOW)
  expect([w.from, w.full]).toEqual([OLDEST, true])
})
