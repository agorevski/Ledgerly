import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { balanceAt } from '@/engine'
import { importPdf } from '../pdf'
import * as F from '../pdf/fixtures'
import type { ReaderDeps } from '../pdf/read'
import { act, batch, now, put, save, start } from './fixtures'
import { planImport } from './store'
import type { Decision } from './types'

const deps: ReaderDeps = {
  pdfjs: () => import('pdfjs-dist/legacy/build/pdf.mjs') as never,
  recogniser: () => Promise.reject(new Error('no OCR in unit tests')),
}
/** A new account from a statement, with every row the user is asked about accepted. */
const importNew = async (sheets: F.Sheet[]) => {
  const { batch: read } = await importPdf(F.makePdf(sheets), {}, deps)
  const choices = Object.fromEntries(read.accounts.map((a) => [a.externalId, { create: { name: a.name, kind: a.kind ?? ('investment' as const) } }]))
  const source = { connectionId: 'manual', kind: 'file' as const, fileName: 'statement.pdf' }
  const plan = await planImport(read, source, choices, { today: '2026-06-30' })
  const report = await save(plan, { items: Object.fromEntries(plan.items.filter((i) => i.action === 'review').map((i) => [i.key, { do: 'import' } as Decision])) })
  return report.accounts[0]
}

beforeEach(() => start())

describe('a new account from a statement ends on the printed closing balance', () => {
  test.each([
    ['bank', F.checking(), '2025-01-31', undefined],
    ['401(k)', F.retirement, '2025-03-31', 4_200_000],
    ['plan with details', F.planDetail(), '2025-03-31', 1_100_000],
    ['brokerage', F.brokerage, '2025-03-31', 2_525_075],
  ] as const)('%s', async (_, sheets, day, closing) => {
    const { batch: read } = await importPdf(F.makePdf(sheets as F.Sheet[]), {}, deps)
    const printed = read.balances.find((b) => b.role === 'closing')!
    if (closing) expect(printed.balance).toBe(closing)
    const account = await importNew(sheets as F.Sheet[])
    expect(balanceAt(now(), account.accountId, printed.date ?? day)).toBe(printed.balance)
  })
})

test('an opening balance alone does not become cash next to the shares it includes', async () => {
  const b = batch({
    accounts: [{ externalId: 'n', name: 'New', kind: 'investment' }],
    balances: [{ account: 'n', date: '2026-02-28', balance: 100_000, role: 'opening', original: {} }],
    activities: [act('2026-03-05', 'dividend', { account: 'n', security: { symbol: 'VTI', name: 'VTI' }, cash: 500 })],
    holdings: [{ account: 'n', date: '2026-03-31', security: { symbol: 'VTI', name: 'VTI' }, quantity: '10', price: '100', value: 100_000, original: {} }],
  })
  const { accounts: [a] } = await put(b, { n: { create: { kind: 'investment' } } })
  expect(a.startKnown).toBe(false)
  expect(balanceAt(now(), a.accountId, '2026-03-31')).toBe(100_500)
})
