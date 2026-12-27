import type { ContributionSource } from '@/core/types'
import type { DataCategory } from './types'

export type Field =
  | 'date' | 'postedDate' | 'settlementDate' | 'asOf' | 'description' | 'merchant' | 'memo' | 'amount' | 'debit' | 'credit' | 'type' | 'category'
  | 'balance' | 'cashBalance' | 'available' | 'currency' | 'account' | 'accountName' | 'checkNumber' | 'externalId' | 'status'
  | 'action' | 'symbol' | 'cusip' | 'isin' | 'security' | 'securityType' | 'quantity' | 'price' | 'commission' | 'fees' | 'accruedInterest'
  | 'value' | 'costBasis' | 'averageCost' | 'ratio'
  | 'multiplier' | 'matchFormula' | 'serviceYears' | 'contributionSource' | 'vestedBalance' | 'vestedRatio'
  | 'employeeTraditional' | 'employeeRoth' | 'afterTax' | 'employerMatch' | 'employerOther' | 'rollover'

export const FIELD_LABELS: Record<Field, string> = {
  date: 'Date', postedDate: 'Posted date', settlementDate: 'Settlement date', asOf: 'As of date', description: 'Description', merchant: 'Merchant',
  memo: 'Memo', amount: 'Amount', debit: 'Debit', credit: 'Credit', type: 'Debit or credit', category: 'Category', balance: 'Balance', cashBalance: 'Cash balance',
  available: 'Available balance', currency: 'Currency', account: 'Account number', accountName: 'Account name', checkNumber: 'Check number',
  externalId: 'Transaction ID', status: 'Status', action: 'Action', symbol: 'Symbol', cusip: 'CUSIP', isin: 'ISIN', security: 'Security name',
  securityType: 'Security type', quantity: 'Quantity', price: 'Price', commission: 'Commission', fees: 'Fees', accruedInterest: 'Accrued interest',
  value: 'Market value', costBasis: 'Total cost basis', averageCost: 'Average cost', ratio: 'Split ratio', multiplier: 'Shares per contract', matchFormula: 'Match formula', serviceYears: 'Years of service', contributionSource: 'Contribution source',
  vestedBalance: 'Vested balance', vestedRatio: 'Vested percentage', employeeTraditional: 'Employee pre-tax', employeeRoth: 'Employee Roth',
  afterTax: 'Employee after-tax', employerMatch: 'Employer match', employerOther: 'Other employer contribution', rollover: 'Rollover',
}

/** One column per source, as some plan sites print pay-period contributions. */
export const WIDE_SOURCES: Partial<Record<Field, ContributionSource>> = {
  employeeTraditional: 'employee-traditional', employeeRoth: 'employee-roth', afterTax: 'after-tax', employerMatch: 'employer-match',
  employerOther: 'employer-other', rollover: 'rollover',
}

/** Best match first. Compared after `normalTitle`. */
const TITLES: Record<Field, string[]> = {
  date: ['transaction date', 'trade date', 'trans date', 'date', 'run date', 'activity date', 'purchase date', 'booking date', 'pay date', 'payroll date', 'contribution date', 'effective date', 'process date', 'started date', 'datum', 'buchungstag', 'fecha'],
  postedDate: ['posted date', 'posting date', 'post date', 'date posted', 'completed date', 'value date'],
  settlementDate: ['settlement date', 'settle date', 'settled date'],
  asOf: ['as of', 'as of date', 'balance date', 'statement date', 'valuation date', 'price date', 'snapshot date', 'pricing date', 'date'],
  description: ['description', 'payee', 'transaction description', 'original description', 'transaction details', 'details', 'narrative', 'name', 'activity', 'memo', 'counterparty', 'beneficiary', 'verwendungszweck', 'merchant', 'merchant name', 'reference'],
  merchant: ['merchant', 'merchant name'],
  memo: ['memo', 'notes', 'note', 'extended description', 'additional info', 'comment', 'comments', 'reference', 'details'],
  amount: ['amount', 'transaction amount', 'net amount', 'amount usd', 'total amount', 'principal amount', 'value', 'total', 'contribution amount', 'contribution', 'sum', 'betrag', 'importe'],
  debit: ['debit', 'debit amount', 'amount debit', 'debits', 'withdrawal', 'withdrawals', 'withdrawal amount', 'money out', 'paid out', 'outflow', 'charges'],
  credit: ['credit', 'credit amount', 'amount credit', 'credits', 'deposit', 'deposits', 'deposit amount', 'money in', 'paid in', 'inflow', 'payments'],
  type: ['debit credit', 'credit debit', 'dr cr', 'cr dr', 'debit or credit', 'credit or debit', 'credit debit indicator', 'transaction type', 'type'],
  category: ['category', 'categories', 'category name'],
  balance: ['balance', 'running balance', 'account balance', 'ending balance', 'closing balance', 'current balance', 'ledger balance', 'total balance', 'saldo'],
  cashBalance: ['cash balance', 'running cash balance', 'running balance', 'balance'],
  available: ['available balance', 'available'],
  currency: ['currency', 'currency code', 'ccy', 'price currency'],
  account: ['account number', 'account no', 'account', 'card no', 'card number', 'account id', 'account number last 4'],
  accountName: ['account name', 'account type'],
  checkNumber: ['check number', 'check no', 'check', 'cheque number', 'check or slip'],
  externalId: ['transaction id', 'reference number', 'reference id', 'transaction reference', 'fitid', 'confirmation number'],
  status: ['status', 'transaction status', 'state'],
  action: ['action', 'activity type', 'transaction type', 'trans type', 'activity', 'type', 'transaction'],
  symbol: ['symbol', 'ticker', 'ticker symbol', 'symbol cusip', 'fund symbol'],
  cusip: ['cusip', 'cusip number'],
  isin: ['isin'],
  security: ['security', 'security name', 'security description', 'investment name', 'investment', 'fund name', 'fund', 'holding', 'asset', 'company', 'description', 'name'],
  securityType: ['security type', 'asset type', 'asset class', 'investment type', 'type'],
  quantity: ['quantity', 'shares', 'qty', 'units', 'number of shares', 'shares unit', 'shares units', 'quantity shares', 'share quantity'],
  price: ['price', 'share price', 'unit price', 'price per share', 'last price', 'closing price', 'current price', 'market price', 'nav', 'unit value', 'trade price', 'execution price'],
  commission: ['commission', 'commissions', 'commissions and fees', 'commission and fees', 'commission fees', 'fees comm', 'fees and commissions'],
  fees: ['fees', 'fee', 'other fees', 'transaction fee', 'reg fees'],
  accruedInterest: ['accrued interest'],
  value: ['market value', 'current value', 'total value', 'value', 'mkt value', 'mkt val', 'mkt val market value', 'market value usd', 'ending value', 'balance', 'amount'],
  costBasis: ['cost basis total', 'cost basis', 'total cost', 'total cost basis', 'cost', 'book value', 'book cost'],
  averageCost: ['average cost basis', 'average cost', 'avg cost', 'cost per share', 'cost share', 'unit cost', 'price paid', 'average price'],
  ratio: ['split ratio', 'ratio'],
  multiplier: ['multiplier', 'contract multiplier', 'contract size', 'shares per contract'],
  matchFormula: ['match formula', 'employer match formula', 'matching formula'],
  serviceYears: ['years of service', 'service years', 'completed years of service', 'vesting years'],
  contributionSource: ['contribution source', 'source', 'money source', 'source name', 'money type', 'contribution type'],
  vestedBalance: ['vested balance', 'vested value', 'vested amount', 'total vested balance', 'vested'],
  vestedRatio: ['vested percent', 'percent vested', 'vesting percent', 'vested percentage', 'vesting percentage'],
  employeeTraditional: ['employee pre tax', 'pre tax', 'pretax', 'employee pretax', 'employee deferral', 'employee contribution', 'employee contributions', 'traditional', 'employee traditional', 'traditional 401k', 'before tax', 'employee before tax', 'pre tax contribution'],
  employeeRoth: ['roth', 'employee roth', 'roth deferral', 'roth contribution', 'roth 401k', 'roth contributions', 'employee roth deferral'],
  afterTax: ['after tax', 'employee after tax', 'after tax contribution'],
  employerMatch: ['employer match', 'company match', 'employer matching', 'match', 'matching contribution', 'employer matching contribution', 'company matching'],
  employerOther: ['employer contribution', 'employer contributions', 'company contribution', 'profit sharing', 'employer profit sharing', 'employer non elective', 'non elective', 'employer discretionary'],
  rollover: ['rollover', 'rollovers', 'rollover contribution'],
}

/** Order matters: earlier fields claim a shared title first. */
const USED: Record<DataCategory, Field[]> = {
  transactions: ['date', 'postedDate', 'debit', 'credit', 'amount', 'description', 'balance', 'available', 'category', 'type', 'merchant', 'memo', 'currency', 'account', 'accountName', 'checkNumber', 'externalId', 'status'],
  activity: ['date', 'postedDate', 'settlementDate', 'symbol', 'cusip', 'isin', 'action', 'quantity', 'price', 'commission', 'fees', 'accruedInterest', 'debit', 'credit', 'amount', 'cashBalance', 'security', 'description', 'memo', 'ratio', 'multiplier', 'contributionSource', 'securityType', 'currency', 'account', 'accountName', 'externalId'],
  holdings: ['symbol', 'cusip', 'isin', 'security', 'quantity', 'averageCost', 'costBasis', 'price', 'value', 'asOf', 'securityType', 'vestedBalance', 'vestedRatio', 'currency', 'account', 'accountName'],
  balances: ['asOf', 'balance', 'available', 'currency', 'account', 'accountName'],
  retirement: ['date', 'asOf', 'employeeTraditional', 'employeeRoth', 'afterTax', 'employerMatch', 'employerOther', 'rollover', 'contributionSource', 'vestedBalance', 'vestedRatio', 'matchFormula', 'serviceYears', 'balance', 'action', 'symbol', 'cusip', 'security', 'quantity', 'price', 'fees', 'amount', 'description', 'currency', 'account', 'accountName'],
}
export const fieldsFor = (category: DataCategory): readonly Field[] => USED[category]

/** Every one of these inner lists needs at least one mapped column. */
export const REQUIRED: Record<DataCategory, Field[][]> = {
  transactions: [['date', 'postedDate'], ['amount', 'debit', 'credit'], ['description', 'merchant', 'memo']],
  activity: [['date'], ['action'], ['amount', 'debit', 'credit', 'quantity']],
  holdings: [['symbol', 'cusip', 'isin', 'security'], ['quantity', 'value']],
  balances: [['balance']],
  retirement: [['date', 'asOf'], ['amount', 'quantity', 'vestedBalance', 'vestedRatio', 'balance', 'matchFormula', ...(Object.keys(WIDE_SOURCES) as Field[])]],
}

/** Lower case words without units in brackets, so "Price ($)" and "price" are equal. */
export const normalTitle = (s: string) =>
  s.slice(0, 200).toLowerCase().normalize('NFKC').replace(/\([^)]*\)/g, ' ').replace(/%/g, ' percent ').replace(/[^\p{L}\d]+/gu, ' ').trim()

/** Grouped headings from merged cells are written "Employee / Roth". The last part is tried when the whole is unknown. */
export const GROUP = ' / '
const variants = (title: string) => {
  const last = title.includes(GROUP) ? title.slice(title.lastIndexOf(GROUP) + GROUP.length) : ''
  return last ? [normalTitle(title), normalTitle(last)] : [normalTitle(title)]
}

const known = new Set(Object.values(TITLES).flat())
export const isKnownTitle = (s: string) => variants(s).some((v) => known.has(v))

export const matchTitles = (titles: string[], category: DataCategory): Partial<Record<Field, number>> => {
  const names = titles.map(variants)
  const found: Partial<Record<Field, number>> = {}
  const used = new Set<number>()
  for (const field of USED[category]) {
    for (const title of TITLES[field]) {
      const i = names.findIndex((v, at) => !used.has(at) && v.includes(title))
      if (i < 0) continue
      found[field] = i
      used.add(i)
      break
    }
  }
  return found
}

/** What kind of table a header describes, judged only by its titles. */
export const categoryFromTitles = (titles: string[]): { value: DataCategory; confidence: number; reason: string } | undefined => {
  const has = (category: DataCategory, ...fields: Field[]) => {
    const m = matchTitles(titles, category)
    return fields.some((f) => m[f] !== undefined)
  }
  const wide = (Object.keys(WIDE_SOURCES) as Field[]).filter((f) => has('retirement', f)).length
  const names = titles.flatMap(variants)
  const instrument = names.some((t) => ['symbol', 'ticker', 'ticker symbol', 'cusip', 'isin', 'symbol cusip', 'security', 'security name', 'investment name', 'investment', 'fund', 'fund name', 'fund symbol', 'security description'].includes(t))
  const quantity = has('activity', 'quantity')
  const dated = has('transactions', 'date', 'postedDate')
  const money = has('transactions', 'amount', 'debit', 'credit')
  if (wide >= 2 || (wide && dated && !quantity)) return { value: 'retirement', confidence: 0.9, reason: 'It has columns for employee or employer contributions.' }
  if (names.some((t) => ['contribution source', 'money source', 'source name', 'money type', 'contribution type'].includes(t)) || (instrument && dated && names.includes('source')))
    return { value: 'retirement', confidence: 0.85, reason: 'It names the source of each contribution.' }
  const action = has('activity', 'action')
  if (dated && action && (instrument || quantity)) return { value: 'activity', confidence: instrument && quantity ? 0.95 : 0.8, reason: 'It has dated actions with securities or quantities.' }
  if (instrument && quantity && (has('holdings', 'value', 'price', 'costBasis', 'averageCost'))) return { value: 'holdings', confidence: 0.9, reason: 'It lists securities with quantities and values, without transaction actions.' }
  if (instrument && !action && names.some((t) => ['market value', 'current value', 'mkt val', 'mkt value', 'ending value'].includes(t))) return { value: 'holdings', confidence: 0.8, reason: 'It lists securities with values, without quantities.' }
  if (has('retirement', 'vestedBalance', 'vestedRatio', 'matchFormula')) return { value: 'retirement', confidence: 0.8, reason: 'It has columns for vesting or plan matching.' }
  if (dated && money) return { value: 'transactions', confidence: has('transactions', 'description') ? 0.9 : 0.7, reason: 'It has dates and amounts without securities.' }
  if (has('balances', 'balance') && (dated || has('balances', 'account', 'accountName', 'asOf'))) return { value: 'balances', confidence: 0.85, reason: 'It has balances but no transaction amounts.' }
  return undefined
}
