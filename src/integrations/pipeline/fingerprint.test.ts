import { expect, test } from 'vitest'
import { activityBody, bodyCore, bodyDate, bodyOf, bodyWords, fingerprintOf, transactionBody } from './fingerprint'

// Stored source records keep these forms, so they must not change.
test('fingerprints keep their stored form and are read back by part', () => {
  const tx = transactionBody('2026-03-04', -1250, 'Corner  Shop #12')
  expect(fingerprintOf('src', tx)).toBe('src|2026-03-04|t|-1250|corner shop #12')
  expect([bodyDate(tx), bodyCore(tx), bodyWords(tx)]).toEqual(['2026-03-04', '-1250', 'corner shop #12'])
  const buy = activityBody({ date: '2026-03-05', kind: 'buy', security: { symbol: 'a|b', name: 'A' }, quantity: '-2.50', cash: -500, description: 'Bought', original: null })
  expect(bodyOf(fingerprintOf('src', buy))).toBe('2026-03-05|a|A B|2.5|buy|-500|bought')
  expect([bodyCore(buy), bodyWords(buy)]).toEqual(['A B|2.5', 'buy bought'])
})
