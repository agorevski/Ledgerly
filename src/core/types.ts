/** Integer minor units (cents). Never store money as a float. */
export type Cents = number
/** Local calendar date, YYYY-MM-DD. */
export type ISODate = string
/** YYYY-MM */
export type ISOMonth = string

export type AccountKind = 'checking' | 'savings' | 'cash' | 'credit' | 'investment' | 'loan' | 'asset'

export interface Account {
  id: string
  name: string
  kind: AccountKind
  institution: string
  color: string
  /** Signed: credit and loan balances are negative when money is owed. */
  openingBalance: Cents
  openingDate: ISODate
  /** Annual percentage rate, e.g. 5.9 (debts) or yield (savings). */
  apr?: number
  minPayment?: Cents
  creditLimit?: Cents
  dueDay?: number
  /** Only for kind 'asset': latest valuation on or before a date is its value. */
  valuations?: { date: ISODate; value: Cents }[]
  reconciledThrough?: ISODate
  /** Investment accounts only. Undefined means not set. */
  taxTreatment?: 'taxable' | 'tax-deferred' | 'tax-free'
  notes?: string
  archived: boolean
  order: number
}

export interface Category {
  id: string
  name: string
  kind: 'expense' | 'income'
  /** Key into the icon registry in src/ui/icons. */
  icon: string
  color: string
  archived?: boolean
}

export type TxType = 'expense' | 'income' | 'transfer'
export type TxStatus = 'pending' | 'cleared' | 'reconciled'

export interface Split {
  id: string
  categoryId: string
  amount: Cents
  note?: string
}

export interface Transaction {
  id: string
  date: ISODate
  type: TxType
  /**
   * Magnitude; `type` supplies the sign. A negative expense is a refund.
   * Transfers move `amount` from accountId to toAccountId and are neither income nor expense.
   */
  amount: Cents
  accountId: string
  toAccountId?: string
  payee: string
  /** Undefined for transfers, split transactions and uncategorised items. */
  categoryId?: string
  /** When non-empty, the amounts must sum exactly to `amount`. */
  splits?: Split[]
  tags: string[]
  notes?: string
  status: TxStatus
  recurringId?: string
  /** Stable fingerprint used to skip duplicates on import. */
  importId?: string
  createdAt: number
}

export type Frequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly' | 'quarterly' | 'yearly'

export interface Recurring {
  id: string
  name: string
  type: TxType
  amount: Cents
  accountId: string
  toAccountId?: string
  categoryId?: string
  frequency: Frequency
  /** Anchor day. Monthly series on the 31st clamp to month end without drifting. */
  startDate: ISODate
  /** Semimonthly only: the second day of the month (first is startDate's day). */
  secondDay?: number
  /** First occurrence not yet posted or skipped. Earlier than today means overdue. */
  nextDate: ISODate
  endDate?: ISODate
  /** Autopay items are posted automatically when due. */
  autopay: boolean
  isSubscription: boolean
  paused: boolean
  notes?: string
}

export interface Budget {
  id: string
  categoryId: string
  amount: Cents
  period: 'weekly' | 'monthly' | 'yearly'
  /** Carry the unspent or overspent remainder into the next period. */
  rollover: boolean
  startMonth: ISOMonth
}

export type GoalScene = 'japan' | 'lighthouse' | 'car' | 'laptop' | 'home' | 'beach' | 'graduation' | 'mountain'

export interface Goal {
  id: string
  name: string
  description?: string
  target: Cents
  startingAmount: Cents
  startDate: ISODate
  monthly: Cents
  targetDate?: ISODate
  scene: GoalScene
  accountId?: string
  contributions: { id: string; date: ISODate; amount: Cents; note?: string }[]
  isEmergencyFund?: boolean
  archived: boolean
  order: number
}

export type AssetClass = 'us-stock' | 'intl-stock' | 'bond' | 'crypto' | 'cash' | 'real-estate' | 'other'

export type ExposureDimension =
  | 'region' | 'country' | 'sector' | 'industry' | 'currency' | 'marketCap' | 'style' | 'creditQuality' | 'maturity'

/**
 * What a holding is made of. A company has one entry per dimension; a fund has several.
 * Weights are fractions of the whole holding. Anything short of 1 is unknown and must be shown as unknown, never spread over the rest.
 */
export interface ExposureProfile {
  weights: Partial<Record<ExposureDimension, { key: string; weight: number }[]>>
  /** Issuers inside the holding, for look-through: [{ key: 'Apple', weight: 1 }] for a share, top holdings for a fund. */
  companies?: { key: string; weight: number }[]
  /** Annual fund cost as a fraction, e.g. 0.0003. */
  expenseRatio?: number
  /** 'reference' was copied from a published fund document; 'user' was entered or edited here. */
  source: 'user' | 'reference' | 'sample'
  asOf?: ISODate
  sourceUrl?: string
}

export interface Holding {
  id: string
  accountId: string
  symbol: string
  name: string
  assetClass: AssetClass
  color: string
  /** Manually maintained, ascending by date. Price is in cents per share, may be fractional. */
  prices: { date: ISODate; price: number }[]
  exposure?: ExposureProfile
}

/** Buys take cash out of the investment account, sells return it. Cost basis uses average cost. */
export interface Trade {
  id: string
  holdingId: string
  date: ISODate
  kind: 'buy' | 'sell'
  shares: number
  /** Cents per share, may be fractional. */
  price: number
  fee: Cents
}

export interface Reminder {
  id: string
  title: string
  date: ISODate
  notes?: string
  done: boolean
}

/** Payee rule: case-insensitive substring match assigns a category. */
export interface Rule {
  id: string
  match: string
  categoryId: string
}

export type ScenarioItem = { id: string; enabled: boolean; name: string } & (
  | { kind: 'purchase'; price: Cents; date: ISODate; installments: number /* 0 or 1 = pay in full */; apr: number }
  | { kind: 'car'; price: Cents; down: Cents; apr: number; termMonths: number; upkeep: Cents; date: ISODate }
  | { kind: 'cancel-subscriptions'; recurringIds: string[]; date: ISODate }
  | { kind: 'save-more'; monthly: Cents; goalId?: string; date: ISODate }
  | { kind: 'extra-debt'; accountId: string; monthly: Cents; lumpSum: Cents; date: ISODate }
  | { kind: 'income-change'; monthly: Cents /* signed */; date: ISODate }
  | { kind: 'expense-change'; monthly: Cents /* signed, positive = spend more */; date: ISODate }
)

export interface Scenario {
  id: string
  name: string
  createdAt: number
  items: ScenarioItem[]
}

export type WidgetId =
  | 'net-worth' | 'month-summary' | 'spending' | 'budget' | 'upcoming-bills'
  | 'recent-transactions' | 'insights' | 'goals' | 'accounts' | 'cash-flow' | 'investments'

export type Accent = 'green' | 'blue' | 'purple' | 'orange' | 'pink' | 'graphite'

export interface Settings {
  id: 'settings'
  name: string
  currency: string
  locale: string
  theme: 'light' | 'dark' | 'system'
  accent: Accent
  density: 'comfortable' | 'compact'
  /** Hides all money amounts. */
  privacy: boolean
  sidebarCollapsed: boolean
  weekStart: 0 | 1
  widgets: { id: WidgetId; visible: boolean }[]
  dismissed: string[]
  /** Warn above this whole percentage of the portfolio. Null turns a limit off. */
  exposureLimits?: { company: number | null; sector: number | null; country: number | null }
  lastBackupAt?: number
  onboarded: boolean
  isSample: boolean
}

export interface Tables {
  accounts: Account
  categories: Category
  transactions: Transaction
  recurring: Recurring
  budgets: Budget
  goals: Goal
  holdings: Holding
  trades: Trade
  reminders: Reminder
  rules: Rule
  scenarios: Scenario
  settings: Settings
}
export type TableName = keyof Tables
export type LedgerData = { [K in Exclude<TableName, 'settings'>]: Tables[K][] } & { settings: Settings }
