import { expect, test } from 'vitest'
import { parseCsv } from './csv'
import { detectDateOrder, parseDate } from './dates'

test('dates', () => {
  for (const [s, order, out] of [
    ['01/02/2026', 'mdy', '2026-01-02'], ['01/02/2026', 'dmy', '2026-02-01'], ['2026-01-02T10:00:00Z', 'mdy', '2026-01-02'], ['1/2/26 14:05', 'mdy', '2026-01-02'],
    ["1/ 2'26", 'mdy', '2026-01-02'], ['20260102', 'ymd', '2026-01-02'], ['12 Jan 2026', 'mdy', '2026-01-12'], ['Jan 12, 2026', 'dmy', '2026-01-12'],
    ['02/29/2024', 'mdy', '2024-02-29'], ['02/29/2026', 'mdy', null], ['13/13/2026', 'mdy', null], ['soon', 'mdy', null],
  ] as const) expect(parseDate(s, order), s).toBe(out)
})

test('date order', () => {
  expect(detectDateOrder(['01/02/2026', '13/02/2026'])).toEqual({ order: 'dmy', ambiguous: false })
  expect(detectDateOrder(['01/02/2026', '02/13/2026'])).toEqual({ order: 'mdy', ambiguous: false })
  expect(detectDateOrder(['01/02/2026'], 'dmy')).toEqual({ order: 'dmy', ambiguous: true })
  expect(detectDateOrder(['03/03/2026']).ambiguous).toBe(false)
  expect(detectDateOrder(['2026-01-02'])).toEqual({ order: 'ymd', ambiguous: false })
  expect(detectDateOrder(['13/01/2026', '01/13/2026']).ambiguous).toBe(true)
})

test('CSV quotes, embedded newlines, BOM and line numbers', () => {
  const t = parseCsv('\uFEFFDate,Note\r\n1,"a ""b"", c\r\nnext"\r\n\r\n2,z')
  expect(t.rows).toEqual([['Date', 'Note'], ['1', 'a "b", c\r\nnext'], ['2', 'z']])
  expect(t.lines).toEqual([1, 2, 5])
})
