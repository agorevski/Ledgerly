import type { Cents, ISODate } from '@/core/types'
import type { SourceBatch } from '../core/types'

export type PdfErrorCode =
  | 'not-pdf' | 'corrupt' | 'password-required' | 'password-incorrect' | 'too-large' | 'too-many-pages'
  | 'timeout' | 'cancelled' | 'tools-unavailable'

/** The file could not be read at all. `message` is written for the user. */
export class PdfImportError extends Error {
  constructor(readonly code: PdfErrorCode, message: string) {
    super(message)
    this.name = 'PdfImportError'
  }
}

export interface PdfProgress {
  stage: 'loading' | 'reading' | 'recognising' | 'analysing'
  /** 1-based; 0 before the first page. */
  page: number
  pages: number
  /** 0 to 1 over the whole job. */
  ratio: number
}

export interface PdfLimits {
  bytes: number
  pages: number
  /** Scanned pages are slow; pages beyond this are reported, not read. */
  ocrPages: number
  pageMs: number
  ocrPageMs: number
  /** Working out what the lines mean, once all pages are read. */
  analyseMs: number
}

export interface PdfImportOptions {
  password?: string
  signal?: AbortSignal
  onProgress?: (progress: PdfProgress) => void
  /** Copied to every item's location. */
  fileName?: string
  /** False reports scanned pages as unread. Default true. */
  ocr?: boolean
  limits?: Partial<PdfLimits>
}

export type StatementKind = 'bank' | 'card' | 'brokerage' | 'retirement' | 'unknown'

/** Points (1/72 inch) from the top left of the page as displayed. */
export interface PdfBox { page: number; x: number; y: number; width: number; height: number }

export interface ReviewItem {
  /** Position in the matching SourceBatch array. */
  kind: 'transactions' | 'holdings' | 'activities' | 'balances' | 'retirement'
  index: number
  /** Source text as printed or recognised. */
  text: string
  /** One box per source line; an item can continue on the next line or page. */
  boxes: PdfBox[]
  confidence: number
  ocr: boolean
}

/** A line that looks financial but did not become a record. */
export interface UnreadLine { text: string; box: PdfBox; reason: string; ocr: boolean }

export interface PageReview {
  page: number
  width: number
  height: number
  /** 'text-over-scan' is a text layer made by someone else's OCR and is trusted no more than our own. */
  source: 'text' | 'ocr' | 'text-over-scan' | 'blank' | 'unread'
  /** Mean word confidence, 0 to 1, for pages recognised here. */
  ocrConfidence?: number
  items: ReviewItem[]
  unread: UnreadLine[]
}

export interface StatementCheck {
  kind: 'opening-closing' | 'running-balance' | 'section-total' | 'cash-balance' | 'holdings-total' | 'quantity-price'
  account: string
  agrees: boolean
  expected: Cents
  actual: Cents
  /** actual - expected. */
  difference: Cents
  message: string
  box?: PdfBox
}

/** Stated facts with no place in SourceBatch, such as performance and fee totals. */
export interface StatementFact {
  kind: 'performance' | 'fees' | 'limit' | 'cash' | 'summary'
  label: string
  amount?: Cents
  /** As printed, e.g. "5.25". */
  percent?: string
  box: PdfBox
}

export interface StatementReview {
  /** externalId of the account in the batch. */
  account: string
  kind: StatementKind
  from?: ISODate
  to?: ISODate
  opening?: Cents
  closing?: Cents
  checks: StatementCheck[]
  facts: StatementFact[]
}

export interface PdfReview {
  kind: StatementKind
  /** False when the file reads fine but is not a statement this importer understands. The batch is then empty. */
  recognised: boolean
  statements: StatementReview[]
  pages: PageReview[]
}

export interface PdfImportResult { batch: SourceBatch; review: PdfReview }
