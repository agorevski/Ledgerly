import type { SourceBatch } from '@/integrations/core'
import type { Inspection } from '@/integrations/formats'
import type { AccountChoice } from './types'

/** Files that do not say which account they belong to get a made-up id that a file from another account would share. */
export const isUnnamed = (account: { externalId: string; mask?: string }, inspection?: Pick<Inspection, 'issues'>): boolean =>
  !account.mask && (/^qif:untitled$|:unnumbered(:\d+)?$|(^|:)line-\d+$/.test(account.externalId) || !!inspection?.issues.some((i) => i.code === 'account'))

/**
 * Files rows of an unnamed account under the account the user picked, so that the next unnamed file is asked about again
 * and never compared with another account's rows.
 */
export const nameAccounts = (batch: SourceBatch, choices: Record<string, AccountChoice>, unnamed: ReadonlySet<string>, nameOf: (accountId: string) => string | undefined): { batch: SourceBatch; choices: Record<string, AccountChoice> } => {
  const ids = new Map<string, string>()
  for (const key of unnamed) {
    const c = choices[key]
    const id = c && ('use' in c ? c.use : 'create' in c ? c.create.id : undefined)
    if (id) ids.set(key, `account:${id}`)
  }
  if (!ids.size) return { batch, choices }
  const only = batch.accounts.length === 1 ? batch.accounts[0].externalId : undefined
  const move = <T extends { account?: string }>(list: T[]) => list.map((r) => { const to = ids.get(r.account ?? only ?? ''); return to ? { ...r, account: to } : r })
  const seen = new Set<string>()
  return {
    batch: {
      ...batch, transactions: move(batch.transactions), holdings: move(batch.holdings), activities: move(batch.activities), balances: move(batch.balances), retirement: move(batch.retirement),
      ...(batch.removedAccounts ? { removedAccounts: batch.removedAccounts.map((a) => ids.get(a ?? only ?? '') ?? a) } : {}),
      accounts: batch.accounts.map((a) => { const to = ids.get(a.externalId); return to ? { ...a, externalId: to, name: nameOf(to.slice('account:'.length)) ?? a.name } : a }).filter((a) => !seen.has(a.externalId) && seen.add(a.externalId)),
    },
    choices: Object.fromEntries(Object.entries(choices).map(([k, c]) => [ids.get(k) ?? k, c])),
  }
}
