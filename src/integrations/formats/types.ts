import type { ActivityKind, ISODate, ImportTemplate, Institution } from '@/core/types'
import type { DateOrder } from '@/data/import/shared'
import type { SourceBatch } from '../core/types'
import type { Limits } from './errors'
import type { Field } from './fields'

export type FileFormat = 'csv' | 'xlsx' | 'xls' | 'ofx' | 'qfx' | 'qif' | 'json' | 'pdf'
export type DataCategory = 'transactions' | 'activity' | 'holdings' | 'balances' | 'retirement'

/** One detected fact and why we believe it. `reason` is a sentence for the user. */
export interface Finding<T> { value: T; confidence: number; reason: string }

/** What a mapping still assumes. The mapping screen removes an entry once the user has confirmed it. */
export type Assumption = 'columns' | 'date-order' | 'decimal' | 'sign'

/**
 * How to read one table. Plain data, so it can be edited, sent to the worker and saved in a template.
 * While `unsure` is not empty, every record is returned with a lowered confidence.
 */
export interface ColumnMapping {
  version: 1
  category: DataCategory
  /** Index into the table's rows, or -1 when there is no header. */
  headerRow: number
  columns: Partial<Record<Field, number>>
  dateOrder: DateOrder
  decimal: '.' | ','
  /**
   * signed: as written. inverted: every sign is flipped. type-column: `type` says debit or credit.
   * by-action: amounts are unsigned and the action gives the direction.
   */
  sign: 'signed' | 'inverted' | 'type-column' | 'by-action'
  currency?: string
  /** Holdings and balances whose date is not in a column. Never saved in templates. */
  asOf?: ISODate
  /** The user's reading of action texts, keyed by `actionKey(text)`. */
  actions?: Record<string, ActivityKind>
  unsure?: Assumption[]
}

export type IssueCode = 'columns' | 'no-header' | 'date-order' | 'decimal' | 'sign' | 'as-of' | 'actions' | 'more-tables' | 'account'
export interface MappingIssue {
  code: IssueCode
  message: string
  /** The file cannot be read until this is settled. */
  blocking: boolean
}

export interface TableInfo {
  headers: string[]
  /** Representative rows as written, starting after the header. */
  sample: string[][]
  rowCount: number
  /** Rows above the header, for display. */
  preamble: string[]
  delimiter?: string
  encoding?: string
  sheets?: string[]
  sheet?: string
  /** Separate tables stacked in one file. Only `section` is read. */
  sections: { index: number; line: number; title: string; rows: number }[]
  section: number
  /** Action texts that were not recognised. Set them in `mapping.actions`. */
  unknownActions: string[]
}

export interface Inspection {
  format: Finding<FileFormat>
  category?: Finding<DataCategory>
  /** Every kind of data found. OFX, QIF and JSON files often hold several. */
  contains: DataCategory[]
  institution?: Finding<Pick<Institution, 'name' | 'kind'> & { presetId?: string }>
  template?: { id: string; name: string }
  preset?: { id: string; name: string; evidence: 'community' }
  issues: MappingIssue[]
  /** False when a blocking issue needs the user. */
  ready: boolean
  /** CSV and spreadsheets only. */
  table?: TableInfo
  mapping?: ColumnMapping
  signature?: string
}

export interface ReadOptions {
  mapping?: ColumnMapping
  templates?: ImportTemplate[]
  /** The institution the user picked in step 1. */
  presetId?: string
  encoding?: string
  delimiter?: string
  sheet?: string
  section?: number
  /** Overrides detection for QIF. For tables, set it on the mapping. */
  dateOrder?: DateOrder
  /** From the user's locale. Used when the file does not settle the order. */
  fallbackDateOrder?: 'mdy' | 'dmy'
  asOf?: ISODate
  /** Used for records in files that do not name their account. */
  account?: { externalId: string; name: string }
  limits?: Partial<Limits>
}

/** What every reader here returns: a SourceBatch whose securities and prices are always lists. */
export type FileBatch = SourceBatch & Required<Pick<SourceBatch, 'securities' | 'prices'>>
