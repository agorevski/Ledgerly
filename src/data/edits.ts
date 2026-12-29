import { newId, put, type Change } from '@/core/ledger'
import { useLedger } from '@/core/store'
import { recategorise } from '@/engine'
import { learnedRule } from '@/integrations/pipeline/classify'

/** Changes the category of rows and, when asked, remembers it for the same payees. This is an ordinary edit, so it can be undone. */
export const correctCategory = async (ids: string[], categoryId: string, remember = true): Promise<void> => {
  const { transactions, rules, categories, commit } = useLedger.getState()
  const category = categories.find((c) => c.id === categoryId)
  if (!category) throw new Error('This category no longer exists.')
  const wanted = new Set(ids)
  const changes: Change[] = []
  const learned = [...rules]
  for (const t of transactions) {
    if (!wanted.has(t.id) || t.type === 'transfer' || t.splits?.length) continue
    changes.push(put('transactions', recategorise(t, t.accountId, category)))
    if (!remember) continue
    const rule = learnedRule(t, categoryId, learned, newId)
    const at = learned.findIndex((r) => r.id === rule.id)
    if (at < 0) learned.push(rule)
    else learned[at] = rule
  }
  for (const r of learned) if (!rules.includes(r)) changes.push(put('rules', r))
  await commit('Change category', changes)
}
