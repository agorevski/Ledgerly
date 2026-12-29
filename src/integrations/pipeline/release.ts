import { applyImport, heldRows, planReview } from './store'

/**
 * Brings in rows that waited only because their account was not linked. Returns how many still wait. Starting balances are
 * settled as in any unattended synchronisation: with the balance the institution stated, when one reading agrees with it.
 */
export const releaseHeld = async (sourceIds: string[]): Promise<number> => {
  const mine = async () => (await heldRows()).filter((r) => r.sourceAccountId && sourceIds.includes(r.sourceAccountId))
  const waiting = await mine()
  if (!waiting.length) return 0
  for (const plan of await planReview(waiting.map((r) => r.id))) {
    let current = plan
    let openings: Record<string, 'added' | 'included'> = {}
    for (let i = 0; i < 4; i++) {
      const result = await applyImport(current, { openings })
      if (result.status === 'applied') break
      if (result.status === 'changed') { current = result.plan; openings = {}; continue }
      if (result.missing.accounts.length || result.missing.items.length) break
      openings = Object.fromEntries(result.openings.map((o) => [o.account.id, o.recommended ?? (o.doubt === 'zero' ? 'added' : 'included')]))
    }
  }
  return (await mine()).length
}
