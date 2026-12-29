import { expect, test } from 'vitest'
import { sortRows, tableCsv } from './table'

test('CSV keeps the shown order, writes plain numbers and defuses formulas', () => {
  const columns = [
    { key: 'n', label: 'Name', value: (r: { n: string; v: number | null }) => r.n },
    { key: 'v', label: 'Amount', kind: 'money' as const, value: (r: { n: string; v: number | null }) => r.v },
  ]
  const rows = sortRows([{ n: '=SUM(A1)', v: -1205 }, { n: 'B', v: null }, { n: 'C', v: 300 }], columns, { key: 'v', dir: -1 })
  expect(tableCsv(columns, rows, ['Total', -905])).toBe('\uFEFF"Name","Amount"\r\n"C",3.00\r\n"\'=SUM(A1)",-12.05\r\n"B",\r\n"Total",-9.05\r\n')
})
