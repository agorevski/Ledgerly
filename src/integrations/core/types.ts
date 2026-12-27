import type {
  AccountKind, ActivityKind, AssetClass, Cents, Connection, ContributionSource, Decimal, Institution, ISODate, Security, SourceLocation,
} from '@/core/types'

/** What a provider can do. The UI shows only what is declared, and callers must check before calling. */
export type Capability =
  | 'connect' | 'accounts' | 'transactions' | 'pending' | 'balances' | 'holdings' | 'securities' | 'activities'
  | 'history' | 'incremental' | 'refresh' | 'files' | 'retirement'

/** Everything a source hands over. Adapters fill what they have and leave the rest undefined, never guessed. */
interface SourceItem {
  /** Matches SourceBatch.accounts[].externalId. */
  account?: string
  /** The source's own stable id, when it has one. */
  externalId?: string
  original: unknown
  location?: SourceLocation
  /** 0 to 1. Set when extraction was uncertain (PDF, OCR). Below 1 always goes to review. */
  confidence?: number
  warnings?: string[]
}

export interface SourceAccountInfo {
  externalId: string
  name: string
  mask?: string
  kind?: AccountKind
  currency?: string
  owner?: string
  institution?: Pick<Institution, 'name' | 'kind'>
  balance?: Cents
  available?: Cents
  creditLimit?: Cents
}

export interface SourceTransaction extends SourceItem {
  date: ISODate
  authorizedDate?: ISODate
  /** Signed from the account's point of view: negative is money out. */
  amount: Cents
  currency?: string
  description: string
  merchant?: string
  category?: string
  pending?: boolean
  /** externalId of the pending transaction this one replaces. */
  replaces?: string
  checkNumber?: string
  memo?: string
  /** Account named by the source on the other side of a transfer. */
  transferAccount?: string
  splits?: { category?: string; amount: Cents; note?: string }[]
}

export interface SourceSecurity extends Omit<Security, 'id' | 'kind'> { externalId?: string; kind?: Security['kind'] }

export interface SourceHolding extends SourceItem {
  security: SourceSecurity
  date: ISODate
  /** Undefined when the source lists only a value. Never derive it from value and price. */
  quantity?: Decimal
  price?: Decimal
  value?: Cents
  costBasis?: Cents
  assetClass?: AssetClass
}

export interface SourceActivity extends SourceItem {
  security?: SourceSecurity
  date: ISODate
  settlementDate?: ISODate
  kind: ActivityKind
  quantity?: Decimal
  /** Mergers, spin-offs and splits: which way the shares moved. A negative quantity says 'out' as well. Leave it out when the source does not say. */
  direction?: 'in' | 'out'
  price?: Decimal
  fee?: Cents
  /** Signed effect on cash. */
  cash?: Cents
  ratio?: Decimal
  costBasis?: Cents
  contribution?: ContributionSource
  currency?: string
  /** Shares per option contract. The quantity counts contracts. */
  multiplier?: Decimal
  /** Set on dividends that are capital gain distributions. */
  capitalGain?: 'short' | 'long' | 'unspecified'
  description: string
}

export interface SourceBalance extends SourceItem {
  date: ISODate
  balance: Cents
  available?: Cents
  currency?: string
  role: 'opening' | 'closing' | 'current'
}

export interface SourceRetirement extends SourceItem {
  asOf: ISODate
  vestedBalance?: Cents
  vestedRatio?: Decimal
  vestingSchedule?: { years: number; ratio: Decimal }[]
  matchFormula?: string
  /** Balance held per contribution source, when the plan reports it. */
  sources?: { source: ContributionSource; balance: Cents }[]
}

export interface SourcePrice extends Omit<SourceItem, 'account' | 'externalId'> { security: SourceSecurity; date: ISODate; price: Decimal }

export interface SourceError { message: string; original?: unknown; location?: SourceLocation }

export interface SourceBatch {
  accounts: SourceAccountInfo[]
  transactions: SourceTransaction[]
  /** externalIds the source says no longer exist. */
  removed: string[]
  /** The account of each entry of `removed`, by position. For sources whose ids are unique only inside one account. */
  removedAccounts?: (string | undefined)[]
  holdings: SourceHolding[]
  activities: SourceActivity[]
  balances: SourceBalance[]
  retirement: SourceRetirement[]
  /**
   * For each investment account, the day from which this batch has all of its activity, together with everything it holds.
   * Shares that nothing explains were then there before that day. Leave it out unless both were really read in full: without
   * it, such shares are only known from the day they are stated.
   */
  activityFrom?: { account: string; date: ISODate }[]
  securities?: SourceSecurity[]
  prices?: SourcePrice[]
  errors: SourceError[]
  warnings: string[]
  /** Saved on the connection together with this data. */
  checkpoint?: string
  /** The source is still preparing older data, so sync again soon even if nothing seems missing. */
  moreExpected?: boolean
  /** Reader-specific detail for the review screen, such as PDF page positions and unread lines. Not stored. */
  review?: unknown
}

export const emptyBatch = (): SourceBatch => ({
  accounts: [], transactions: [], removed: [], holdings: [], activities: [], balances: [], retirement: [], errors: [], warnings: [],
})

export type ProviderErrorCode =
  | 'not-configured' | 'service-unavailable' | 'needs-login' | 'rate-limited' | 'not-ready' | 'unsupported' | 'network' | 'cancelled' | 'unknown'

export class ProviderError extends Error {
  constructor(readonly code: ProviderErrorCode, message: string, readonly retryAfterMs?: number) { super(message) }
}

export interface FetchOptions { connection: Connection; signal?: AbortSignal; from?: ISODate; to?: ISODate }
export interface ProviderStatus { state: 'ready' | 'not-configured' | 'unavailable'; message?: string }

/** Text a provider supplies for the integrations screen. It is always shown as plain text. */
export interface SetupField {
  id: string
  label: string
  placeholder?: string
  hint?: string
  maxLength?: number
  /** An optional field, hidden behind a link with this text. */
  reveal?: string
}
/** What `run` returns is shown as a confirmation, and what it throws as the error. */
export interface SetupForm { fields: SetupField[]; submit: string; run(values: Record<string, string>): Promise<string | void> }
/** `run` is called straight from the click, so a window can be opened before the first `await`. */
export interface SetupAction { label: string; primary?: boolean; confirm?: { title: string; message: string; confirmLabel: string }; run(): Promise<string | void> }
export interface SetupStep { title: string; text?: string; code?: string; form?: SetupForm }
/** What the user is told before connecting. A `warning` has to be agreed to, and is where any cost belongs. */
export interface ConnectAdvice { note?: string; warning?: { title: string; points: string[]; agree: string } }

export interface SetupView {
  /** Institutions can be connected and updated now. */
  ready: boolean
  badge: { tone: 'neutral' | 'info' | 'positive' | 'warning' | 'negative'; label: string }
  message?: string
  /** A command for the user to copy. */
  code?: string
  hint?: string
  /** For someone who has not set it up yet. */
  steps?: SetupStep[]
  form?: SetupForm
  actions?: SetupAction[]
  advice?: ConnectAdvice
  /** Everything that exists at the provider, also what this ledger does not use, because each one may cost money. */
  connections?: { id: string; name: string; note?: string }[]
}
export interface ProviderSetup {
  /** One or two sentences for someone who does not use it. */
  summary: string
  /** What is shared, with whom, and what it can cost. */
  details: { title: string; points: string[] }[]
  /** Whether the user has turned it on in this browser. Must not contact anything. Schedules wait until it is true. */
  enabled(): boolean
  /** Why a set-up that existed has ended, if it has. Must not contact anything. */
  interrupted?(): string | undefined
  /** Must not contact anything unless `enabled()`. */
  inspect(options: { hasConnections: boolean }): Promise<SetupView>
}
/** Replaces general sentences on the integrations screen. */
export interface ProviderWording {
  signIn?: string
  disconnect?: string
  /** What it means to stop using a connection here when ending it at the provider has failed. */
  leave?: string
  refresh?: string
}

/**
 * A data source. Required members are what every source can answer; the rest are present only
 * when the matching capability is declared. Providers return records and never touch the database.
 */
export interface IntegrationProvider {
  readonly id: string
  readonly name: string
  readonly capabilities: ReadonlySet<Capability>
  /** Every update so far read all the activity the source had, so the earliest entry shows how far back it goes. */
  readonly readsAllActivity?: true
  /** Without it, `status()` alone decides whether the user can connect. */
  readonly setup?: ProviderSetup
  readonly wording?: ProviderWording
  status(): Promise<ProviderStatus>
  /** What one connection really offers, when that is less than the provider's full set. */
  capabilitiesOf?(connection: Connection): Promise<ReadonlySet<Capability>>
  validateCredentials?(): Promise<ProviderStatus>
  connect?(options: { signal?: AbortSignal; reconnect?: Connection }): Promise<Pick<Connection, 'id' | 'name'> & { accounts: SourceAccountInfo[]; institution?: Pick<Institution, 'name' | 'kind'> }>
  disconnect?(connection: Connection): Promise<void>
  discoverAccounts?(options: FetchOptions): Promise<SourceAccountInfo[]>
  /** Asks the institution for newer data; may cost money at some providers. */
  requestRefresh?(options: FetchOptions): Promise<void>
  /** Everything new since connection.checkpoint, or full history when it is absent. */
  synchronize?(options: FetchOptions): Promise<SourceBatch>
  /** Files: detects, parses and returns records, or asks for a mapping. */
  readFile?(file: { name: string; bytes: Uint8Array }, options?: unknown): Promise<SourceBatch>
}
