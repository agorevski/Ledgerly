import type { AccountKind, Category, Cents, LedgerData, Rule, TextTest, Transaction, TxClass } from '@/core/types'
import { merchantKey } from './text'

export type { RuleConditions, TextTest } from '@/core/types'
export type ImportRule = Rule

export interface Subject {
  payee: string
  description: string
  memo?: string
  /** Signed: negative is money out. */
  amount: Cents
  accountId?: string
  accountKind?: AccountKind
  category?: string
}

const testText = (t: TextTest, text: string) => {
  const value = t.value.trim().toLowerCase()
  if (!value) return false
  const s = text.toLowerCase()
  return t.op === 'contains' ? s.includes(value) : t.op === 'starts' ? s.trim().startsWith(value) : t.op === 'equals' ? s.trim() === value : merchantKey(text) === merchantKey(t.value)
}

export const ruleApplies = (rule: ImportRule, s: Subject): boolean => {
  const match = rule.match.trim().toLowerCase()
  const w = rule.when
  if (!match && !(w && Object.values(w).some((v) => v !== undefined))) return false
  // A learned rule names a whole payee; its text alone would also catch longer names.
  if (match && !w?.payee && !s.payee.toLowerCase().includes(match) && !s.description.toLowerCase().includes(match)) return false
  if (!w) return true
  const size = Math.abs(s.amount)
  return (!w.payee || testText(w.payee, s.payee)) && (!w.description || testText(w.description, `${s.description} ${s.memo ?? ''}`))
    && (w.amount?.min === undefined || size >= w.amount.min) && (w.amount?.max === undefined || size <= w.amount.max)
    && (!w.accountIds?.length || (!!s.accountId && w.accountIds.includes(s.accountId)))
    && (!w.direction || (w.direction === 'in' ? s.amount > 0 : s.amount < 0))
}

export const orderRules = (rules: Rule[]): ImportRule[] =>
  [...(rules as ImportRule[])].sort((a, b) =>
    Number(!!a.learned) - Number(!!b.learned) || (a.order ?? Infinity) - (b.order ?? Infinity) || b.match.length - a.match.length || (a.id < b.id ? -1 : 1))

/* Built-in recognition */

/** A file can put megabytes into one description, and some patterns take time that grows with the square of its length. */
export const forMatching = (s: string | undefined) => (s ?? '').slice(0, 500)

export interface Recognised { classification: TxClass; /** First one that exists is used. */ categoryIds: string[] }
type Test = [RegExp, TxClass, string[], ('in' | 'out')?]

export const TRANSFER_WORDS = /\b(transfer|xfer|trnsfr|tfr|internal trans|to (?:savings|checking)|from (?:savings|checking)|moneyline|moneylink|sweep)\b/i
export const PAYMENT_WORDS = /\b(payment[\s-]*(?:thank you|received|to|from)|thank you|autopay|auto[\s-]*pay|e-?pay(?:ment)?|online (?:pmt|payment|pymt)|(?:card|crd|cc|loan|mortgage|bill) ?(?:pmt|payment|pymt|pay)|pymt|pmt|payment)\b/i

/** Order matters: the more specific wording comes first. */
const TESTS: Test[] = [
  [/\b(direct dep(osit)?|payroll|salary|paycheck|dir dep|wages)\b/i, 'income', ['salary'], 'in'],
  [/\b(irs|usataxpymt|franchise tax|tax ?(payment|pymt|refund|ref|board|withheld|withholding)|property tax|dept of revenue|hmrc|estimated tax|state tax|federal tax)\b/i, 'tax', ['taxes']],
  [/\b(employer match|401 ?\(?k\)? contribution|ira contribution|roth contribution|contribution|payroll deferral)\b/i, 'contribution', []],
  [/\b(ira distribution|rmd|required minimum|retirement distribution|401 ?\(?k\)? distribution|distribution)\b/i, 'distribution', ['other-income'], 'in'],
  [/\b(dividends?|div|dividend reinvest\w*)\b/i, 'dividend', ['dividends'], 'in'],
  [/\b(mortgage|student (?:loan|ln)|auto (?:loan|ln)|car loan|loan (?:payment|pmt|pymt)|navient|nelnet|mohela|sallie mae)\b/i, 'loan-payment', [], 'out'],
  [/\b(interest|int(?:erest)? (?:paid|earned|payment|credit))\b/i, 'interest', ['interest-income'], 'in'],
  [/\b(interest charged?|finance charge|purchase interest|interest)\b/i, 'interest', ['interest-fees'], 'out'],
  [/\b((?:service|monthly|maintenance|overdraft|late|annual|atm|wire|foreign transaction|nsf|advisory|account|management|membership|returned item) (?:\w+ )?(?:fee|charge)s?|service charge|\w+ fee)\b/i, 'fee', ['interest-fees'], 'out'],
  [/\b(vanguard|fidelity|schwab|robinhood|e\*?trade|coinbase|betterment|wealthfront|merrill|acorns)\b.*\b(buy|invest\w*|funds?|purchase|contribution|moneyline|moneylink|eft|ach|transfer|deposit)\b/i, 'investment', []],
]

/** Provider and bank category names, as words. Longest first inside each entry. */
const SOURCE_CATEGORIES: [RegExp, TxClass | undefined, string[]][] = [
  [/^income:? .*dividend/, 'dividend', ['dividends']], [/^income:? .*interest/, 'interest', ['interest-income']], [/^income:? .*(wage|salary|payroll)/, 'income', ['salary']],
  [/^income:? .*retirement/, 'distribution', ['other-income']], [/^income/, 'income', ['other-income']],
  [/credit card payment|^transfer|^payment$/, 'transfer', []], [/^loan (payment|disbursement)/, 'loan-payment', []],
  [/^bank fees?:? .*interest/, 'interest', ['interest-fees']], [/^(bank )?fees?/, 'fee', ['interest-fees']], [/\btax(es)?\b/, 'tax', ['taxes']],
  [/grocer|supermarket/, undefined, ['groceries']], [/^food|dining|restaurant|coffee/, undefined, ['dining']],
  [/^rent and utilities:? rent|mortgage|^home improvement|^housing/, undefined, ['housing']], [/utilit|telephone|internet/, undefined, ['utilities']],
  [/^transportation|gasoline|automotive|^gas\b/, undefined, ['transport']], [/^travel|airline|lodging/, undefined, ['travel']],
  [/^entertainment/, undefined, ['entertainment']], [/^(medical|health)/, undefined, ['health']], [/insurance/, undefined, ['insurance']],
  [/^general services:? education|^education/, undefined, ['education']], [/^personal/, undefined, ['personal']], [/\bpet/, undefined, ['pets']],
  [/donation|charit|gift/, undefined, ['gifts']], [/^(general )?merchandise|shopping|clothing/, undefined, ['shopping']],
]

/** What kind of money movement the wording describes, or null. Never guesses from the amount alone. */
export const recognise = (s: Pick<Subject, 'payee' | 'description' | 'memo' | 'amount' | 'category' | 'accountKind'>): Recognised | null => {
  const text = [s.payee, s.description, s.memo].map(forMatching).join(' ')
  const direction = s.amount < 0 ? 'out' : 'in'
  const debt = s.accountKind === 'credit' || s.accountKind === 'loan'
  if (debt && s.amount > 0 && PAYMENT_WORDS.test(text)) return { classification: s.accountKind === 'loan' ? 'loan-payment' : 'transfer', categoryIds: [] }
  if (/\b(credit card|card|crd|cc) (?:\w+ )?(payment|pymt|pmt|autopay|epay)\b/i.test(text) && !debt) return { classification: 'transfer', categoryIds: [] }
  const named = forMatching(s.category).toLowerCase().replace(/[^\p{L}\p{N}:]+/gu, ' ').trim()
  const fromSource = named ? SOURCE_CATEGORIES.find(([t]) => t.test(named)) : undefined
  // The source's own statement of what this is beats wording, unless it only names a kind of shop.
  if (fromSource?.[1]) return { classification: fromSource[1], categoryIds: fromSource[2] }
  for (const [test, classification, categoryIds, only] of TESTS)
    if ((!only || only === direction) && test.test(text)) return { classification, categoryIds }
  if (TRANSFER_WORDS.test(text)) return { classification: 'transfer', categoryIds: [] }
  return fromSource ? { classification: s.amount < 0 ? 'expense' : 'income', categoryIds: fromSource[2] } : null
}

/* Choosing a category */

export interface Classified {
  categoryId?: string
  source?: 'rule' | 'learned' | 'file' | 'history' | 'recognised'
  classification?: TxClass
}

/**
 * Rules, then the source's own category when it has the name of one of ours, then what the user did before with this
 * payee, then built-in recognition. `corrections` are rows whose category the user changed: the latest one
 * outweighs any number of automatic choices. Only ever used for new rows.
 */
export const createClassifier = (data: Pick<LedgerData, 'categories' | 'rules' | 'transactions'>, corrections: ReadonlySet<string> = new Set()) => {
  const byId = new Map(data.categories.map((c) => [c.id, c]))
  const byName = new Map(data.categories.map((c) => [c.name.toLowerCase(), c]))
  const rules = orderRules(data.rules)
  type Use = { count: number; last: string; corrected: string }
  let history: Map<string, Map<string, Use>> | undefined
  const past = (payee: string) => {
    if (!history) {
      history = new Map()
      for (const t of data.transactions) {
        if (t.type === 'transfer' || !t.categoryId || t.splits?.length) continue
        const key = merchantKey(t.payee)
        let uses = history.get(key)
        if (!uses) history.set(key, (uses = new Map()))
        const u = uses.get(t.categoryId) ?? { count: 0, last: '', corrected: '' }
        u.count++
        if (t.date > u.last) u.last = t.date
        if (corrections.has(t.id) && t.date > u.corrected) u.corrected = t.date
        uses.set(t.categoryId, u)
      }
    }
    return history.get(merchantKey(payee))
  }
  // Money in may be a refund of an expense category. Money out is never income.
  const usable = (c: Category | undefined, amount: Cents): c is Category => !!c && !c.archived && (amount > 0 || c.kind === 'expense')
  const named = (name: string | undefined) => {
    const n = name?.toLowerCase().trim()
    return n ? byName.get(n) ?? byName.get(n.split(':').pop()!.trim()) ?? byName.get(n.split(':')[0].trim()) : undefined
  }

  const classify = (s: Subject): Classified => {
    const known = recognise(s)
    const kind = known && known.classification !== 'income' && known.classification !== 'expense' ? { classification: known.classification } : {}
    for (const r of rules) {
      if (!ruleApplies(r, s) || !usable(byId.get(r.categoryId), s.amount)) continue
      return { categoryId: r.categoryId, source: r.learned ? 'learned' : 'rule', ...(r.classification ? { classification: r.classification } : kind) }
    }
    const file = named(s.category)
    if (usable(file, s.amount)) return { categoryId: file.id, source: 'file', ...kind }
    const before = [...(past(s.payee) ?? [])].filter(([id]) => usable(byId.get(id), s.amount)).sort(([a, x], [b, y]) =>
      (s.amount > 0 ? Number(byId.get(b)!.kind === 'income') - Number(byId.get(a)!.kind === 'income') : 0)
      || (x.corrected < y.corrected ? 1 : x.corrected > y.corrected ? -1 : 0) || y.count - x.count || (x.last < y.last ? 1 : -1))[0]
    if (before) return { categoryId: before[0], source: before[1].corrected ? 'learned' : 'history', ...kind }
    const id = known?.categoryIds.find((c) => usable(byId.get(c), s.amount))
    return { ...(id ? { categoryId: id, source: 'recognised' as const } : {}), ...kind }
  }
  return { classify, named, category: (id: string | undefined) => (id ? byId.get(id) : undefined) }
}
export type Classifier = ReturnType<typeof createClassifier>

/** The rule that remembers a correction: the same payee gets the same category from now on. */
export const learnedRule = (t: Pick<Transaction, 'payee' | 'type'>, categoryId: string, rules: Rule[], createId: () => string): ImportRule => {
  const key = merchantKey(t.payee)
  const same = (rules as ImportRule[]).find((r) => r.learned && r.when?.payee?.op === 'merchant' && merchantKey(r.when.payee.value) === key)
  return { id: same?.id ?? createId(), match: t.payee.trim(), categoryId, learned: true, when: { payee: { op: 'merchant', value: t.payee.trim() } } }
}

/** Two rules with the same key look for exactly the same entries. */
export const ruleKey = (r: Pick<Rule, 'match' | 'when'>) => {
  const text = (t?: TextTest) => (t ? [t.op, t.value.trim().toLowerCase()] : null)
  const w = r.when ?? {}
  return JSON.stringify([w.payee ? null : r.match.trim().toLowerCase(), text(w.payee), text(w.description), w.amount?.min ?? null, w.amount?.max ?? null, [...(w.accountIds ?? [])].sort(), w.direction ?? null])
}

/** Uncategorised transactions a rule would fill in, by the same order and tests as an import. */
export const ruleMatches = (data: Pick<LedgerData, 'transactions' | 'rules' | 'categories'>): { tx: Transaction; rule: Rule }[] => {
  const kinds = new Map(data.categories.map((c) => [c.id, c.kind]))
  const rules = orderRules(data.rules)
  return data.transactions.flatMap((tx) => {
    if (tx.type === 'transfer' || tx.categoryId || tx.splits?.length) return []
    const subject = { payee: tx.payee, description: tx.payee, ...(tx.notes ? { memo: tx.notes } : {}), amount: tx.type === 'income' ? tx.amount : -tx.amount, accountId: tx.accountId }
    const rule = rules.find((r) => kinds.get(r.categoryId) === tx.type && ruleApplies(r, subject))
    return rule ? [{ tx, rule }] : []
  })
}
