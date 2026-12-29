import type { ActivityKind, ContributionSource } from '@/core/types'

export interface ActionContext { quantity?: boolean; negativeQuantity?: boolean; cash?: number; security?: string; symbol?: string; retirement?: boolean }
/** `cash`: an ordinary bank transaction inside an investment account. */
export interface ActionReading { kind: ActivityKind | 'cash'; review?: string }

/**
 * Which way cash moves for each kind, for sources that print amounts without a sign. A reinvestment buys shares with the
 * dividend paid in on its own row, so its cash goes out.
 */
export const CASH_SIGN: Partial<Record<ActivityKind, 1 | -1>> = {
  buy: -1, sell: 1, dividend: 1, interest: 1, reinvest: -1, 'transfer-in': 1, 'transfer-out': -1, contribution: 1, distribution: -1, fee: -1, 'return-of-capital': 1,
}

/** Names the user's own reading of an action in `mapping.actions`. */
export const actionKey = (text: string) => text.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\d]+/gu, ' ').trim().slice(0, 120)

export const UNCLEAR_DIRECTION = 'The file does not say whether this moved in or out.'
const IN = /\b(in|received|receive|receipt|from|deposit|incoming|credit|added)\b/
const OUT = /\b(out|paid|sent|delivered|deliver|to|withdrawal|outgoing|debit|removed|disbursement)\b/

const transfer = (s: string, c: ActionContext): ActionReading => {
  if (c.quantity) {
    if (c.negativeQuantity) return { kind: 'transfer-out' }
    return OUT.test(s) && !IN.test(s) ? { kind: 'transfer-out' } : IN.test(s) && !OUT.test(s) ? { kind: 'transfer-in' } : { kind: 'transfer-in', review: UNCLEAR_DIRECTION }
  }
  if (c.cash) return { kind: c.cash < 0 ? 'transfer-out' : 'transfer-in' }
  return OUT.test(s) ? { kind: 'transfer-out' } : IN.test(s) ? { kind: 'transfer-in' } : { kind: 'other', review: UNCLEAR_DIRECTION }
}
const SHORT = 'This opens or closes a short position, which needs checking.'

type Rule = [RegExp, ActivityKind | 'cash' | ((s: string, c: ActionContext) => ActionReading)]
/** First match wins. Words the brokerage puts first come before words that could be part of a fund name. */
const RULES: Rule[] = [
  [/\b(cancel|cancell?ed|correction|corrected|reversal|reversed|busted)\b/, () => ({ kind: 'other', review: 'This corrects an earlier entry. Check both together.' })],
  [/\b(direct deposit|debit card|bill ?pay(ment)?|check (paid|card)|checks? written|atm|visa purchase|point of sale|direct debit)\b|^check\b/, 'cash'],
  [/^(you )?sold (short|opening)|\bsell (short|to open)\b|\bshort sale\b/, () => ({ kind: 'sell', review: SHORT })],
  [/^(you )?bought (to cover|closing)|\bbuy to (cover|close)\b|\bcover short\b/, () => ({ kind: 'buy', review: SHORT })],
  [/^(you )?(bought|buy|purchased?)\b/, 'buy'],
  [/^(you )?(sold|sell|sale)\b/, 'sell'],
  [/\b(expired|expiration|assigned|assignment|exercised?)\b/, () => ({ kind: 'other', review: 'Option events need checking.' })],
  [/^exchange(d)? in\b/, 'buy'],
  [/^exchange(d)? out\b/, 'sell'],
  [/\b(spin ?offs?|spun off)\b/, 'spin-off'],
  [/\b(merger|acquisition|name change|exchanged (for|to|from)|tender)\b/, 'merger'],
  [/\b(stock|share|reverse|forward) split\b|^split\b|\bsplit$|\br s from\b/, 'split'],
  [/\breturn of (cap|capital|principal)\b|\brtrn of cap|\bliquidat(ing|ion)\b/, 'return-of-capital'],
  [/\breinvest/, (_, c) => ({ kind: !c.quantity && (c.cash ?? 0) > 0 ? 'dividend' : 'reinvest' })],
  [/\b(tax (withh\w*|paid)|taxes withheld|withholding|nra tax|foreign tax)\b/, () => ({ kind: 'other' })],
  [/\brollover\b|\bconversion\b/, (_, c) => ((c.cash ?? 0) < 0 || c.negativeQuantity ? { kind: 'distribution' } : { kind: 'contribution' })],
  [/\b(contributions?|contrib|deferrals?|(employer|company) match(ing)?)\b/, 'contribution'],
  [/^(ordinary |qualified |qual |non qualified |non qual |cash |special |stock )*(dividends?|div)\b|\bcap(ital)? gains?\b|\b(lt|st) cap\b/, (_, c) =>
    (c.quantity && !c.cash ? { kind: 'other', review: 'Shares arrived as a dividend. Check the quantity and cost.' } : { kind: 'dividend' })],
  [/\bcash in lieu\b/, () => ({ kind: 'other', review: 'Cash was paid instead of a fractional share.' })],
  [/^(bond |credit |margin |bank |money market )*(interest|int)\b/, 'interest'],
  [/\b(redemption|redeemed|maturity|matured|called)\b/, 'sell'],
  [/\b(distributions?|distr|rmd|required minimum)\b/, (_, c) =>
    (c.quantity && !c.cash && !c.negativeQuantity ? { kind: 'other', review: 'Shares were distributed. This may be a split or spin-off.' } : { kind: 'distribution' })],
  [/\bwithdraw(al|n|als)?\b/, (_, c) => ({ kind: c.retirement ? 'distribution' : 'transfer-out' })],
  [/\b(fees?|commissions?|service charge|adr mgmt)\b/, 'fee'],
  [/\b(transfer(red)?|trnsfr|xfer|journal(ed)?|jrnl?|wire(d)?|eft|ach|moneylink|electronic funds?|deposit(ed)?|funds? (received|paid)|shares? (in|out|received|delivered)|securities (received|delivered)|received|delivered)\b/, transfer],
  [/\bdividends?\b|\bdiv\b/, 'dividend'],
  [/\binterest\b/, 'interest'],
  [/\b(bought|purchased?|buy)\b/, 'buy'],
  [/\b(sold|sell|sale)\b/, 'sell'],
]

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const withoutNames = (text: string, { security, symbol }: ActionContext) => [security, symbol].reduce<string>((s, name) =>
  (name && name.length > 1 ? s.replace(new RegExp(`(?<![\\p{L}\\d])${escape(name)}(?![\\p{L}\\d])`, 'giu'), ' ') : s), text)

export const readCapitalGain = (text: string, context: ActionContext = {}): 'short' | 'long' | 'unspecified' | undefined => {
  const s = actionKey(withoutNames(text, context))
  if (!/\bcap(ital)? gains?\b|\b(lt|st) cap\b/.test(s)) return undefined
  return /\b(long( term)?|lt)\b/.test(s) ? 'long' : /\b(short( term)?|st)\b/.test(s) ? 'short' : 'unspecified'
}

/** Undefined when nothing recognisable is said. The caller then keeps the row as 'other' and asks. */
export const readAction = (text: string, context: ActionContext = {}): ActionReading | undefined => {
  // "YOU BOUGHT MERGER FUND" is a purchase, so the security's own name is taken out first.
  const s = actionKey(withoutNames(text, context))
  if (!s) return undefined
  const lead = s.split(' ').slice(0, 5).join(' ')
  for (const part of lead === s ? [s] : [lead, s])
    for (const [test, result] of RULES) if (test.test(part)) return typeof result === 'function' ? result(part, context) : { kind: result }
  return undefined
}

export const readContributionSource = (text: string): ContributionSource | undefined => {
  const s = text.toLowerCase().replace(/[^a-z]+/g, ' ')
  if (/\bmatch(ing)?\b/.test(s)) return 'employer-match'
  if (/\brollover\b/.test(s)) return 'rollover'
  if (/\broth\b/.test(s)) return 'employee-roth'
  if (/\b(after tax|aftertax)\b/.test(s)) return 'after-tax'
  if (/\b(profit sharing|non ?elective|safe harbor|employer|company)\b/.test(s)) return 'employer-other'
  // "Employee contributions" alone can be pre-tax or Roth, so it is left unknown.
  if (/\b(pre ?tax|before tax|traditional|deferral|elective)\b/.test(s)) return 'employee-traditional'
  return undefined
}

/** New shares per old share, from wording such as "4 for 1" or "1:10". Undefined when the direction is unclear. */
export const readSplit = (text: string): { from: string; to: string } | undefined => {
  const s = text.toLowerCase()
  const m = /(\d+(?:\.\d+)?)\s*(?:-?\s*for\s*-?|:)\s*(\d+(?:\.\d+)?)(?![\d/])/.exec(s)
  if (!m || !Number(m[1]) || !Number(m[2])) return undefined
  const [a, b] = [m[1], m[2]]
  if (Number(a) === Number(b)) return undefined
  const larger = Number(a) > Number(b)
  if (/reverse|r\/s/.test(s)) return larger ? { from: a, to: b } : { from: b, to: a }
  return larger ? { from: b, to: a } : undefined
}
