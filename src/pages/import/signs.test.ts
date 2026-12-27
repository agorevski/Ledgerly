import { expect, test } from 'vitest'
import type { AccountKind } from '@/core/types'
import type { ReadOptions } from '@/integrations/formats'
import { inspectFile, readImport } from '@/integrations/formats/read'
import type { ImportPlan } from '@/integrations/pipeline'
import { signDoubt, signExamples } from './signs'

const BUYS = ['WHOLE FOODS,54.20', 'SHELL OIL,38.70', 'NETFLIX,15.49']
const doubt = async (rows: string[], kind: AccountKind, change: ReadOptions = {}, saved = false) => {
  const file = { name: 'export.csv', bytes: new TextEncoder().encode(`Date,Description,Amount\n${rows.map((r) => `2026-01-10,${r}`).join('\n')}\n`) }
  const first = await inspectFile(file)
  const mapping = { ...first.mapping!, ...change.mapping, unsure: [] }
  const batch = await readImport(file, { mapping })
  const plan = { batch, accounts: [{ key: batch.accounts[0].externalId, state: 'chosen', accountId: 'a' }] } as unknown as ImportPlan
  return signDoubt({ ...first, mapping, ...(saved ? { template: { id: 't', name: 'Saved' } } : {}) }, plan, [{ id: 'a', name: 'Mine', kind }])
}
const as = (sign: 'signed' | 'inverted') => ({ mapping: { sign } }) as unknown as ReadOptions

test('a card whose purchases would become income is asked about, whatever was assumed before', async () => {
  expect(await doubt(BUYS, 'credit', as('signed'))).toMatchObject({ account: 'Mine', kind: 'credit', examples: [{ text: 'WHOLE FOODS', amount: 5420 }, {}, {}] })
  expect(await doubt(BUYS, 'credit', as('signed'), true)).not.toBeNull()
  expect(await doubt([...BUYS, 'AMZN MKTP,-20.00', 'WEB PMT,-90.00'], 'credit')).not.toBeNull()
  expect(await doubt([...BUYS, 'AMZN MKTP,-20.00', 'WEB PMT,-90.00'], 'checking')).toBeNull()
  expect(await doubt([...BUYS, 'ONLINE PAYMENT,-200.00'], 'credit', as('inverted'))).toBeNull()
  expect(await doubt([...BUYS, 'ONLINE PAYMENT,-200.00', 'REFUND,-9.00'], 'credit')).toBeNull()
})
test('reversed amounts that do not fit a bank account are asked about', async () => {
  expect(await doubt(['CAFE,-4.50', 'SHOP,-9.00', 'J DOE,20.00'], 'checking', as('inverted'))).not.toBeNull()
  expect(await doubt(BUYS, 'savings', as('inverted'), true)).not.toBeNull()
})
test('files that fit their account are not', async () => {
  expect(await doubt(['CAFE,-4.50', 'SHOP,-9.00', 'PAYMENT THANK YOU,20.00'], 'credit')).toBeNull()
  expect(await doubt(['CAFE,-4.50', 'SHOP,-9.00', 'ACME PAYROLL,2000.00'], 'checking')).toBeNull()
  expect(await doubt(BUYS, 'credit', as('inverted'), true)).toBeNull()
  expect(await doubt(BUYS, 'investment', as('signed'))).toBeNull()
})
test('the examples show both kinds of rows, and a payment before other rows', () => {
  const rows = [['A', 1], ['A', 2], ['B', 3], ['C', 4], ['X', -1], ['Payment', -2], ['Y', -3]].map(([text, amount]) => ({ text: text as string, amount: amount as number }))
  expect(signExamples(rows).map((r) => r.text)).toEqual(['A', 'B', 'X', 'Payment'])
})
