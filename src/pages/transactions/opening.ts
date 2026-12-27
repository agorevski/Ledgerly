import { fmtDate } from '@/core/dates'
import type { OpeningChoice, OpeningPlan } from '@/data'

export type OpeningChoices = Partial<Record<string, OpeningChoice>>
export const openingChoice = (p: OpeningPlan, choices: OpeningChoices = {}): OpeningChoice | null => choices[p.account.id] ?? p.automatic
export const undecided = (plans: OpeningPlan[], choices: OpeningChoices) => plans.some((p) => !openingChoice(p, choices))

/** What happened, without amounts, so that it can be shown in a toast while amounts are hidden. */
export const openingResult = (plans: OpeningPlan[], choices: OpeningChoices = {}): string[] =>
  plans.map((p) => {
    const choice = openingChoice(p, choices)
    const { openingDate } = p.outcomes[choice ?? 'included']
    return choice === 'added'
      ? `The balance of ${p.account.name} changed to count the earlier ${p.entries === 1 ? 'entry' : 'entries'}.`
      : `${p.account.name} keeps its known balance for ${fmtDate(p.asOf)}, so its opening balance on ${fmtDate(openingDate)} was adjusted.`
  })

/** Toasts have no final full stop. */
export const sentences = (first: string, rest: string[]) => [first, ...rest.map((r) => r.replace(/\.$/, ''))].join('. ')
