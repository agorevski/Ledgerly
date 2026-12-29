import type {
  Account, Activity, BalanceSnapshot, Cents, Connection, Decimal, ImportBatch, Institution, ISODate, LedgerData, RetirementDetail, SourceAccount, SourceRecord, SyncRun, TableName,
  Transaction, TxClass,
} from '@/core/types'
import type {
  SourceAccountInfo, SourceActivity, SourceBalance, SourceBatch, SourceHolding, SourceRetirement, SourceTransaction,
} from '@/integrations/core'
import type { OpeningChoice, OpeningPlan } from '@/data/opening'

/** Where a batch came from. Nothing here is shown to a provider. */
export interface ImportSource {
  /** 'manual' for files. */
  connectionId: string
  kind: 'file' | 'sync'
  fileName?: string
  fileHash?: string
  format?: string
  institution?: Pick<Institution, 'name' | 'kind'>
  /** The checkpoint the data was fetched from. Nothing is saved when the connection has another one by now. */
  since?: { checkpoint: string | undefined }
  /** Saved on the connection in the same database transaction, including the new checkpoint. */
  patch?: Partial<Connection>
  run?: SyncRun
  /** Rows kept for review by earlier imports that this batch decides: record ids by item key. Set by `heldBatch`. */
  resolves?: Record<string, string>
}

/* What the pipeline keeps in SourceRecord.applied. Read it with `appliedOf`. Holdings with shares keep a StatedCount. */

/** Values as the source gave them after normalisation. Used to see what the source changed later. */
export interface SourceValues {
  date: ISODate
  amount: Cents
  payee: string
  pending?: boolean
  authorizedDate?: ISODate
  checkNumber?: string
  memo?: string
}
export interface AppliedTransaction {
  row: Transaction
  source: SourceValues
  /** Fields the user set in the import wizard. Later updates keep them. */
  chosen?: string[]
}
export interface AppliedActivity { row: Activity; source: Partial<Activity> }
export type EntrySource = SourceValues | Partial<Activity>
/**
 * What any record of a transaction or activity keeps. A record whose activity became one side of a transfer keeps the
 * transfer as `row`. `row` is missing where the entry is a trade or was not known.
 */
export interface AppliedEntry { row?: Transaction | Activity; source?: EntrySource; chosen?: string[] }
/** Balances and retirement details. */
export interface AppliedSnapshot { row: BalanceSnapshot | RetirementDetail }
/** Holdings of cash, and holdings with a value but no number of shares. Kept for reference. */
export interface HoldingNote { holdingId?: string; date: ISODate; cash?: Cents; value?: Cents; costBasis?: Cents; since?: ISODate }
/** A repeat of a row that waits for review in another import. If that import is undone, this one keeps the question. */
export interface Repeats { waitsFor: string }
type Kept<T> = Omit<T, 'original'>
/** A row kept for review, exactly as it can be replayed later. */
export type Held =
  | { held: 'transaction'; item: Kept<SourceTransaction> }
  | { held: 'activity'; item: Kept<SourceActivity> }
  | { held: 'holding'; item: Kept<SourceHolding> }
  | { held: 'balance'; item: Kept<SourceBalance> }
  | { held: 'retirement'; item: Kept<SourceRetirement> }
  | { held: 'removal'; item: string }

/* Accounts */

export type AccountChoice =
  | { use: string }
  | { create: Partial<Account> & { kind: Account['kind'] } }
  /** Rows are kept for review and can be brought in later. */
  | { ignore: true }

export interface AccountSuggestion { accountId: string; score: number; reasons: string[] }

export interface PlannedAccount {
  /** The account's externalId in the batch, or '' when the file does not name an account. */
  key: string
  info: SourceAccountInfo
  rows: number
  /** 'suggested' and 'undecided' need an explicit choice before anything is saved. */
  state: 'linked' | 'chosen' | 'suggested' | 'new' | 'ignored' | 'undecided'
  accountId?: string
  /** Set when the account will be created. */
  account?: Account
  source?: SourceAccount
  suggestions: AccountSuggestion[]
  warnings: string[]
}

/* Rows */

export type ItemKind = 'transaction' | 'activity' | 'holding' | 'balance' | 'retirement' | 'removal'
export type Action = 'create' | 'update' | 'match' | 'duplicate' | 'review' | 'remove' | 'reject'

export type Reason =
  | 'same-id' | 'same-row' | 'same-entry' | 'transfer-side' | 'pending-posted' | 'superseded' | 'deleted' | 'declined' | 'waiting'
  | 'possible' | 'new-id' | 'repeated-id' | 'amount-changed' | 'two-sources' | 'uncertain' | 'future' | 'ignored-account' | 'missing-cash' | 'direction' | 'sweep'
  | 'invalid' | 'currency' | 'wrong-account' | 'edited' | 'reconciled' | 'linked' | 'unknown-id' | 'balance-conflict'

export interface Target { table: 'transactions' | 'activities' | 'trades' | 'balanceSnapshots' | 'retirementDetails'; id: string }
export interface Candidate extends Target { score: number; gap: number; similar: boolean }

export interface Conflict { targetId: string; field: string; yours: unknown; theirs: unknown }

export interface TransferLink {
  /** 'certain' pairs are saved as one transfer. 'possible' ones are saved apart until the user decides. */
  state: 'certain' | 'possible'
  /** The other side: an item in this batch, an existing row, or only an account when that side has not arrived. */
  key?: string
  target?: Target
  accountId: string
  others: number
}

export type Draft = { table: 'transactions'; row: Transaction } | { table: 'activities'; row: Activity }

export interface PlanItem {
  /** Stable while the batch is the same, e.g. "transaction:12". */
  key: string
  kind: ItemKind
  index: number
  accountKey: string
  accountId?: string
  action: Action
  reason?: Reason
  message?: string
  target?: Target
  candidates?: Candidate[]
  draft?: Draft
  /** Where the category came from. */
  categorySource?: 'rule' | 'learned' | 'file' | 'history' | 'recognised'
  classification?: TxClass
  transfer?: TransferLink
  warnings?: string[]
  /** Identical to what this source already gave, so not worth keeping again. */
  repeat?: boolean
  fingerprint: string
  /** The record that keeps this row for review, when an earlier import left it there. */
  heldBy?: string
  /** The record of this row from the last time the source sent it, for updates. */
  recordId?: string
}

export interface Edits {
  payee?: string
  date?: ISODate
  categoryId?: string | null
  classification?: TxClass
  notes?: string
  tags?: string[]
  /** Turns the row into a transfer with this account. Null undoes a proposed transfer. */
  transferAccountId?: string | null
  /** Activities whose source did not state the effect on cash. */
  cash?: Cents
  /** Mergers, spin-offs and splits whose source did not say which way the shares moved. */
  direction?: 'in' | 'out'
}

export type Decision =
  | { do: 'import'; edits?: Edits; /** Holdings: create, change or leave the number of shares held. */ position?: 'set' | 'leave' }
  | { do: 'match'; targetId: string }
  | { do: 'skip' }
  | { do: 'review' }
  /** Removals only. */
  | { do: 'remove' }
  /** Saves two rows, or a row and an existing one, as one transfer. */
  | { do: 'pair'; with: string }

export interface Decisions {
  items?: Record<string, Decision>
  openings?: Record<string, OpeningChoice>
}

export interface PlanInput {
  batch: SourceBatch
  source: ImportSource
  data: LedgerData
  known: SourceRecord[]
  today: ISODate
  choices?: Record<string, AccountChoice>
  createId?: () => string
}

export interface ImportPlan {
  batch: SourceBatch
  source: ImportSource
  today: ISODate
  choices: Record<string, AccountChoice>
  accounts: PlannedAccount[]
  items: PlanItem[]
  /** Account keys that need a choice before saving. */
  undecided: string[]
  warnings: string[]
  /** The same file was imported before. */
  sameFile?: { batchId: string; createdAt: number }
}

export interface ImportOpening extends OpeningPlan {
  /** The reading that agrees with a balance stated in the same batch. */
  recommended?: OpeningChoice
}

/* Results */

export type LikelyCause =
  | { kind: 'pending'; amount: Cents }
  | { kind: 'missing-row'; amount: Cents; held: number }
  | { kind: 'extra-row'; transactionId: string }
  | { kind: 'duplicate'; transactionIds: [string, string] }
  | { kind: 'wrong-sign'; transactionId: string }
  | { kind: 'timing'; transactionIds: string[] }
  | { kind: 'digits-swapped' }
  | { kind: 'opening-balance' }
  | { kind: 'holdings'; /** Holdings whose shares or price differ from what was stated. */ holdingIds: string[] }
  | { kind: 'since'; /** Last date on which both agreed. */ date: ISODate }
  | { kind: 'before-opening' }
  | { kind: 'currency' }

export interface Reconciliation {
  accountId: string
  date: ISODate
  source: 'statement' | 'provider' | 'user'
  stated: Cents
  /** What the ledger says, without pending entries. */
  calculated: Cents
  /** Stated minus calculated. */
  difference: Cents
  causes: (LikelyCause & { text: string })[]
}

export interface AccountResult { accountId: string; name: string; isNew: boolean; before: Cents; after: Cents; startKnown: boolean }

export interface ImportReport {
  batchId?: string
  counts: ImportBatch['counts']
  /** Rows matched to something entered by hand or by another source, and rows the user declined. Both are included in `counts`. */
  matched: number
  declined: number
  transactionIds: string[]
  activityIds: string[]
  transfers: number
  possibleTransfers: string[]
  conflicts: Conflict[]
  reviewIds: string[]
  rejected: { message: string; location?: SourceTransaction['location'] }[]
  accounts: AccountResult[]
  /** Stated share counts that differ from the activity. */
  quantities: { holdingId: string; date: ISODate; stated: Decimal; calculated: Decimal }[]
  reconciliations: Reconciliation[]
  warnings: string[]
}

/** One changed row, kept in the audit log so that the import can be undone. `before` is null for a new row, `after` for a deleted one. */
export interface UndoEntry { table: TableName; id: string; before: unknown; after: unknown }
export interface ImportAudit { undo: UndoEntry[]; /** Rows that were already here have a record each. Imports by earlier versions only counted them. */ repeats?: true; report: Pick<ImportReport, 'counts' | 'matched' | 'declined' | 'conflicts'> }
