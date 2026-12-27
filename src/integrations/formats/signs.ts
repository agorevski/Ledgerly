import type { Cents } from '@/core/types'

/** signed: a minus is money out. inverted: a minus is money in, as in card files that list purchases as positive. */
export type AmountSign = 'signed' | 'inverted'
/** What is known about the account. `asset` is a bank account that holds the user's own money. */
export type AccountSide = 'credit' | 'asset'
export interface SignRow { /** As written in the file. */ amount: Cents; text: string; /** The cell that names the kind of row. */ type?: string; balance?: Cents }
export interface SignReading {
  sign: AmountSign
  /** False when the user has to be asked. */
  sure: boolean
  /** By how much the evidence for `sign` outweighs the rest. 1.5 or more contradicts another reading. */
  lead: number
}

export const DEBIT_WORD = /^(debit|dr|d|withdrawal|payment out|money out|out|charge)$/i
export const CREDIT_WORD = /^(credit|cr|c|deposit|refund|money in|in)$/i

/** Money back, on any kind of account. */
const BACK = /\brefund(ed|s)?\b|\breversal\b|\b(merchandise|purchase) return\b|\breturn(ed)? purchase\b|\bstatement credit\b|\bpayment received\b|\bpayment\b.*\bthank ?you\b|\bthank ?you\b.*\bpayment\b/i
/** Money that comes into bank accounts. A minus proves nothing: a company also pays salaries. */
const INCOME = /\bdeposit\b|\bdirect dep\b|\bpayroll\b|\bsalary\b|\binterest (paid|earned|payment|credit(ed)?)\b|\btransfer from\b/i
const SPENT = /\bpurchase\b|\bwithdrawal\b|\batm\b|\bcash advance\b|\b(interest|finance|service) charge\b|\bfee\b|\bdebit card\b|\bpos\b|\bcheck ?#? ?\d+\b|\bbill ?pay(ment)?\b|\btransfer to\b|\bpayment to\b|\bbalance transfer\b/i
/** On a card this is money in, on a bank account money out. */
const PAYMENT = /\b(payment|autopay|auto pay|thank ?you)\b/i

/** 1: the words say money in. -1: money out. 0: nothing certain. */
const directionOf = ({ text, type = '' }: SignRow, side?: AccountSide): { way: 1 | -1 | 0; income?: boolean; payment?: boolean } => {
  if (DEBIT_WORD.test(type) || /^(sale|purchase|fee)$/i.test(type)) return { way: -1 }
  if (CREDIT_WORD.test(type) || /^return$/i.test(type)) return { way: 1 }
  if (BACK.test(text)) return { way: 1 }
  const out = SPENT.test(text)
  const income = INCOME.test(text) && !/\bbalance transfer\b/i.test(text)
  if (out || income) return out && income ? { way: 0 } : { way: out ? -1 : 1, income }
  const payment = PAYMENT.test(text) || PAYMENT.test(type)
  return { way: payment && side === 'credit' ? 1 : 0, payment }
}

/** 1 when every printed balance moves with the amounts, -1 when every one moves against them. Files list either end first. */
const balanceMoves = (rows: SignRow[]): 1 | -1 | 0 => {
  if (rows.length < 3) return 0
  for (const way of [1, -1] as const) for (const newestFirst of [false, true]) {
    const fits = rows.every((r, i) => {
      if (!i) return true
      const before = rows[i - 1]
      if (r.balance === undefined || before.balance === undefined) return false
      return newestFirst ? r.balance + way * before.amount === before.balance : before.balance + way * r.amount === r.balance
    })
    if (fits) return way
  }
  return 0
}

/** Which way the amounts of a list of bank or card entries run, from wording, running balances and what most rows are. */
export const readSigns = (all: SignRow[], side?: AccountSide): SignReading => {
  const rows = all.filter((r) => r.amount)
  let signed = 0
  let inverted = 0
  const words = { signed: 0, inverted: 0, income: 0, ways: new Set<number>() }
  const rest = { plus: 0, minus: 0 }
  const payments = { plus: 0, minus: 0 }
  for (const r of rows) {
    const { way, income, payment } = directionOf(r, side)
    const fits = way * r.amount > 0
    if (way && !(income && !fits)) {
      words[fits ? 'signed' : 'inverted']++
      if (fits) words.ways.add(way)
      if (income) words.income++
    } else (payment ? payments : rest)[r.amount > 0 ? 'plus' : 'minus']++
  }
  // One odd row among many is a correction, not a rule.
  if (words.inverted * 5 <= words.signed) words.inverted = 0
  if (words.signed * 5 <= words.inverted) words.signed = 0
  const weigh = (n: number) => (n > 1 ? 2 : n / 2)
  signed += words.income > 1 || (words.signed > 1 && words.ways.size > 1) ? 3 : weigh(words.signed)
  inverted += weigh(words.inverted)

  // Rows that the words do not explain: in nearly every account most of them are spending.
  const left = rest.plus + rest.minus ? rest : payments
  const share = left.minus / (left.plus + left.minus || 1)
  if (share >= 0.5) signed += 2
  else if (share >= 0.3) { signed += side === 'credit' ? 1 : 1.5; if (side === 'credit') inverted++ }
  else if (left.plus) inverted += side === 'credit' ? 2 : side === 'asset' ? 0.5 : 1

  const moves = balanceMoves(rows)
  if (moves) {
    const positive = rows.filter((r) => r.balance! > 0).length * 2 >= rows.length
    // A positive balance on a card is what is owed, so it grows when money is spent.
    const owed = side === 'credit' && positive
    if (side || (moves === 1 && !positive)) { if ((moves === 1) !== owed) signed += 4; else inverted += 4 }
    else if (moves === 1 || share >= 0.5) signed += 2
    else inverted += 2
  }

  const sign = inverted > signed ? 'inverted' : 'signed'
  const [won, lost] = sign === 'signed' ? [signed, inverted] : [inverted, signed]
  // Reversing every amount needs more proof than reading them as written.
  const sure = !rows.length || (sign === 'signed' ? (won > 0 && !lost) || won - lost >= 1.5 : won >= 2.5 && won - lost >= 1.5)
  return { sign, sure, lead: won - lost }
}

const CARD = /\bcredit ?card\b|\bvisa\b|\bmaster ?card\b|\bcard ?member\b|\bamex\b/i
const BANK = /\b(checking|chequing|savings?|current account)\b/i
/** What a file name or the lines above a table say about the account. */
export const sideOf = (text: string): AccountSide | undefined => {
  const s = text.replace(/[_.]+/g, ' ')
  return CARD.test(s) === BANK.test(s) ? undefined : CARD.test(s) ? 'credit' : 'asset'
}
