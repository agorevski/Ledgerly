import type { RetirementAssumptions } from './retirement'

/** Integer minor units (cents). Never store money as a float. */
export type Cents = number
/** Local calendar date, YYYY-MM-DD. */
export type ISODate = string
/** YYYY-MM */
export type ISOMonth = string

export const ACCOUNT_KINDS = ['checking', 'savings', 'cash', 'credit', 'investment', 'loan', 'asset'] as const
export type AccountKind = typeof ACCOUNT_KINDS[number]
export const TAX_TREATMENTS = ['taxable', 'tax-deferred', 'tax-free'] as const
export type TaxTreatment = typeof TAX_TREATMENTS[number]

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
  taxTreatment?: TaxTreatment
  notes?: string
  archived: boolean
  order: number
  institutionId?: string
  /** ISO code. Undefined means the ledger currency. */
  currency?: string
  /** Which source wins when balances conflict: 'manual' or a connection id. */
  primarySource?: string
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

export const TX_TYPES = ['expense', 'income', 'transfer'] as const
export type TxType = typeof TX_TYPES[number]
export const TX_STATUSES = ['pending', 'cleared', 'reconciled'] as const
export type TxStatus = typeof TX_STATUSES[number]

export interface Split {
  id: string
  categoryId: string
  amount: Cents
  note?: string
}

/**
 * Where money goes. A transfer moves it to another account, `toAccountId`, and is neither income nor expense. Income and
 * expenses have no second account.
 */
export type Movement = { type: 'transfer'; toAccountId: string } | { type: 'income' | 'expense'; toAccountId?: undefined }

export type Transaction = TxBase & Movement
/** Any fields of a transaction, as a form or defaults hold them before they are checked together. */
export type TransactionFields = Partial<TxBase & { type: TxType; toAccountId: string }>
export interface TxBase {
  id: string
  date: ISODate
  /** Magnitude; `type` supplies the sign. A negative expense is a refund. */
  amount: Cents
  accountId: string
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
  /** Provenance. Original values live in sourceRecords, which point back here. */
  batchId?: string
  authorizedDate?: ISODate
  checkNumber?: string
  /** Finer than `type`; set by classification or the user. */
  classification?: TxClass
  createdAt: number
}

export const FREQUENCIES = ['weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'yearly'] as const
export type Frequency = typeof FREQUENCIES[number]

/** Semimonthly series need the second day of the month (the first is startDate's day). Others may keep an old one. */
export type Schedule = { frequency: 'semimonthly'; secondDay: number } | { frequency: Exclude<Frequency, 'semimonthly'>; secondDay?: number }

export type Recurring = RecurringBase & Movement & Schedule
/** A recurring item before it is saved. */
export type NewRecurring = Omit<RecurringBase, 'id'> & Movement & Schedule
/** Any fields of a recurring item, as a form or a suggestion holds them before they are checked together. */
export type RecurringFields = Partial<RecurringBase & { type: TxType; toAccountId: string; frequency: Frequency; secondDay: number }>
export interface RecurringBase {
  id: string
  name: string
  amount: Cents
  accountId: string
  categoryId?: string
  /** Anchor day. Monthly series on the 31st clamp to month end without drifting. */
  startDate: ISODate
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

export const GOAL_SCENES = ['japan', 'lighthouse', 'car', 'laptop', 'home', 'beach', 'graduation', 'mountain'] as const
export type GoalScene = typeof GOAL_SCENES[number]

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

export const ASSET_CLASSES = ['us-stock', 'intl-stock', 'bond', 'crypto', 'cash', 'real-estate', 'other'] as const
export type AssetClass = typeof ASSET_CLASSES[number]

export const EXPOSURE_DIMENSIONS = ['region', 'country', 'sector', 'industry', 'currency', 'marketCap', 'style', 'creditQuality', 'maturity'] as const
export type ExposureDimension = typeof EXPOSURE_DIMENSIONS[number]

/**
 * What a holding is made of. A company has one entry per dimension; a fund has several.
 * Weights are fractions of the whole holding. Anything short of 1 is unknown and must be shown as unknown, never spread over the rest.
 */
/** Published weights are rounded, so a list of them may add up to this much over 1. */
export const WEIGHT_SLACK = 0.005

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
  /** How reference figures were reached. Absent means they are the fund's own published figures. */
  basis?: 'calculated' | 'similar-fund'
  /** One plain sentence about where the figures come from, shown with them. */
  note?: string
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
  /** All must hold, together with `match` unless that is empty. */
  when?: RuleConditions
  classification?: TxClass
  /** Lower runs first. Rules without a number follow, longest text first. */
  order?: number
  /** Made from a correction. Used after the rules the user wrote. */
  learned?: boolean
}

export interface TextTest {
  /** 'merchant' means the same payee, ignoring store numbers and codes. */
  op: 'contains' | 'equals' | 'starts' | 'merchant'
  value: string
}
export interface RuleConditions {
  payee?: TextTest
  /** The source's original wording, with its memo. */
  description?: TextTest
  /** Size of the amount, whatever its direction. Both ends included. */
  amount?: { min?: Cents; max?: Cents }
  accountIds?: string[]
  direction?: 'in' | 'out'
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

/** In their default order. */
export const WIDGET_IDS = [
  'net-worth', 'month-summary', 'spending', 'budget', 'upcoming-bills',
  'recent-transactions', 'insights', 'goals', 'accounts', 'cash-flow', 'investments',
] as const
export type WidgetId = typeof WIDGET_IDS[number]

export const ACCENTS = ['green', 'blue', 'purple', 'orange', 'pink', 'graphite'] as const
export type Accent = typeof ACCENTS[number]

export interface RetirementPlan {
  id: string
  name: string
  year: number
  assumptions: Partial<RetirementAssumptions>
  events: { name: string; start: number; end: number; amount: Cents }[]
  returns: number[]
}

export const MENU_IDS = ['main', 'exposure', 'reports'] as const
export type MenuId = typeof MENU_IDS[number]
/** Sections go by their label and pages by their id. Names that no longer exist are ignored. */
export interface MenuPrefs { order: string[]; closed: string[]; pinned: string[] }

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
  /** How the user arranged each menu. A menu that is missing has its default order. */
  menus?: Partial<Record<MenuId, MenuPrefs>>
  weekStart: 0 | 1
  widgets: { id: WidgetId; visible: boolean }[]
  dismissed: string[]
  retirementPlans?: RetirementPlan[]
  /** Warn above this whole percentage of the portfolio. Null turns a limit off. */
  exposureLimits?: { company: number | null; sector: number | null; country: number | null }
  lastBackupAt?: number
  onboarded: boolean
  isSample: boolean
}

export const TX_CLASSES = [
  'income', 'expense', 'transfer', 'investment', 'dividend', 'interest', 'tax', 'fee', 'contribution', 'distribution', 'loan-payment',
] as const
export type TxClass = typeof TX_CLASSES[number]

/* Data integration. See docs/financial-data-schema.md. */

/** Exact base-10 number as text, e.g. "12.3456". Used for quantities and per-share prices, never for money totals. */
export type Decimal = string

export interface Institution {
  id: string
  name: string
  kind: 'bank' | 'card' | 'brokerage' | 'retirement' | 'other'
  color?: string
}

/** A configured source. Manual imports share the built-in connection 'manual'. Never holds secrets. */
export interface Connection {
  id: string
  providerId: string
  institutionId?: string
  name: string
  status: 'connected' | 'needs-login' | 'error' | 'disconnected'
  createdAt: number
  lastSyncAt?: number
  lastError?: { code: string; message: string; at: number }
  /** Opaque provider state such as a cursor. Written in the same database transaction as the data it covers. */
  checkpoint?: string
  schedule: 'manual' | 'daily' | 'twice-daily'
}

/** An account as one source knows it. Several can point to one internal account. */
export interface SourceAccount {
  id: string
  connectionId: string
  /** The source's own identifier, or a fingerprint for files. Unique within a connection. */
  externalId: string
  accountId?: string
  name: string
  mask?: string
  kind?: AccountKind
  currency?: string
  owner?: string
  lastSeenAt: number
}

export interface SourceLocation { file?: string; row?: number; page?: number }

/**
 * The untouched original of one imported row, and what it became.
 * `applied` is what the pipeline last wrote. If the target differs from it, the user has edited the target.
 */
export interface SourceRecord {
  id: string
  batchId: string
  sourceAccountId?: string
  kind: 'transaction' | 'activity' | 'balance' | 'holding' | 'retirement'
  externalId?: string
  fingerprint: string
  original: unknown
  location?: SourceLocation
  outcome: 'created' | 'updated' | 'matched' | 'duplicate' | 'review' | 'rejected' | 'removed'
  targetId?: string
  applied?: unknown
  message?: string
}

export const SECURITY_KINDS = ['stock', 'etf', 'mutual-fund', 'bond', 'cash', 'crypto', 'option', 'other'] as const
export type SecurityKind = typeof SECURITY_KINDS[number]

export interface Security {
  id: string
  symbol?: string
  cusip?: string
  isin?: string
  name: string
  kind: SecurityKind
  currency?: string
  assetClass?: AssetClass
}

export const ACTIVITY_KINDS = [
  'buy', 'sell', 'dividend', 'interest', 'reinvest', 'transfer-in', 'transfer-out', 'contribution',
  'distribution', 'fee', 'split', 'merger', 'spin-off', 'return-of-capital', 'other',
] as const
export type ActivityKind = typeof ACTIVITY_KINDS[number]

export const CONTRIBUTION_SOURCES = ['employee-traditional', 'employee-roth', 'after-tax', 'employer-match', 'employer-other', 'rollover'] as const
export type ContributionSource = typeof CONTRIBUTION_SOURCES[number]

/** Investment activity: every purchase, sale and other event of an investment account. */
export interface Activity {
  id: string
  accountId: string
  /** Absent for cash-only activity. */
  holdingId?: string
  date: ISODate
  settlementDate?: ISODate
  kind: ActivityKind
  /** Positive; `kind` gives the direction, and `direction` does where the kind can mean both. */
  quantity?: Decimal
  /** Mergers, spin-offs and splits: which way the shares moved. Undefined means the source did not say. */
  direction?: 'in' | 'out'
  /** Per share, in currency units (not cents). */
  price?: Decimal
  fee: Cents
  /** Signed effect on the account's cash. */
  cash: Cents
  /** Splits: new shares per old share. */
  ratio?: Decimal
  /** Shares arriving without a purchase. Undefined means unknown and must be shown as unknown. */
  costBasis?: Cents
  /** Sells: lots chosen by the user. Undefined uses the account's method. */
  lots?: { activityId: string; quantity: Decimal }[]
  /**
   * Sells: 'average' gives every share with a known cost the same cost before the sale, as sales recorded before
   * activities existed did. Undefined uses the chosen lots, or else first in, first out.
   */
  method?: 'average'
  contribution?: ContributionSource
  description?: string
  batchId?: string
  createdAt: number
}

export interface BalanceSnapshot {
  id: string
  accountId: string
  date: ISODate
  balance: Cents
  available?: Cents
  currency?: string
  source: 'statement' | 'provider' | 'user'
  batchId?: string
}

/** Retirement facts for one account. Every field is optional because most sources omit most of them. */
export interface RetirementDetail {
  id: string
  accountId: string
  asOf: ISODate
  origin: 'imported' | 'user-estimate'
  vestedBalance?: Cents
  vestedRatio?: Decimal
  vestingSchedule?: { years: number; ratio: Decimal }[]
  serviceStart?: ISODate
  matchFormula?: string
  /** Holding that is the employer's own stock. */
  employerStockId?: string
  /** User-entered limit for a calendar year. */
  contributionLimit?: { year: number; amount: Cents }
  batchId?: string
}

export interface ImportBatch {
  id: string
  createdAt: number
  connectionId: string
  kind: 'file' | 'sync'
  fileName?: string
  fileHash?: string
  format?: string
  accountIds: string[]
  counts: { processed: number; created: number; updated: number; duplicates: number; review: number; rejected: number; removed: number }
  status: 'applied' | 'rolled-back' | 'partly-rolled-back'
  warnings: string[]
}

export interface ImportTemplate {
  id: string
  name: string
  institutionId?: string
  presetId?: string
  /** Normalised header fingerprint used to recognise the same layout again. */
  signature: string
  /** Owned by src/integrations/formats. */
  mapping: unknown
  lastUsedAt: number
}

export interface SyncRun {
  id: string
  connectionId: string
  startedAt: number
  finishedAt?: number
  trigger: 'initial' | 'manual' | 'scheduled'
  status: 'running' | 'succeeded' | 'failed'
  attempts: number
  batchId?: string
  error?: { code: string; message: string }
}

export interface AuditEntry {
  id: string
  at: number
  action: string
  batchId?: string
  detail?: unknown
}

export interface Tables {
  accounts: Account
  categories: Category
  transactions: Transaction
  recurring: Recurring
  budgets: Budget
  goals: Goal
  holdings: Holding
  reminders: Reminder
  rules: Rule
  scenarios: Scenario
  settings: Settings
  institutions: Institution
  connections: Connection
  sourceAccounts: SourceAccount
  securities: Security
  activities: Activity
  balanceSnapshots: BalanceSnapshot
  retirementDetails: RetirementDetail
  importBatches: ImportBatch
  importTemplates: ImportTemplate
  syncRuns: SyncRun
  sourceRecords: SourceRecord
  auditLog: AuditEntry
}
/** Large append-mostly tables that are read on demand instead of being held in memory. */
export type ColdTable = 'sourceRecords' | 'auditLog'
export type TableName = keyof Tables
/** Tables held in memory as lists. */
export type HotTable = Exclude<TableName, 'settings' | ColdTable>
export type LedgerData = { [K in HotTable]: Tables[K][] } & { settings: Settings }
