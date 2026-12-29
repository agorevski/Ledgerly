import type { Activity, BalanceSnapshot, RetirementDetail, SourceRecord, Transaction } from '@/core/types'
import type { StatedCount } from './positions'
import type { AppliedEntry, AppliedSnapshot, EntrySource, Held, HoldingNote, Repeats, SourceValues } from './types'

/**
 * What a source record keeps in `applied`. It is stored without a tag, as earlier versions stored it, so this is the one
 * place that tells the shapes apart. The views point at the stored object, which is what gets written back.
 */
export type Applied =
  | { t: 'entry'; v: AppliedEntry }
  | { t: 'snapshot'; v: AppliedSnapshot }
  | { t: 'count'; v: StatedCount }
  | { t: 'note'; v: HoldingNote }
  | { t: 'held'; v: Held }
  | { t: 'repeat'; v: Repeats }

export const appliedOf = (r: SourceRecord | undefined): Applied | undefined => {
  const v = r?.applied
  if (!r || !v || typeof v !== 'object') return undefined
  if ('held' in v) return { t: 'held', v: v as Held }
  if ('waitsFor' in v) return { t: 'repeat', v: v as Repeats }
  if (r.kind === 'holding') return 'quantity' in v && v.quantity !== undefined ? { t: 'count', v: v as StatedCount } : { t: 'note', v: v as HoldingNote }
  if (r.kind === 'balance' || r.kind === 'retirement') return { t: 'snapshot', v: v as AppliedSnapshot }
  return { t: 'entry', v: v as AppliedEntry }
}

export const entryOf = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'entry' ? a.v : undefined }
export const countOf = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'count' ? a.v : undefined }
export const noteOf = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'note' ? a.v : undefined }
export const heldOf = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'held' ? a.v : undefined }
/** The record under review that this one only repeats. */
export const waitsFor = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'repeat' ? a.v.waitsFor : undefined }
/** What a record keeps about the row it wrote: an entry, a balance or retirement details. */
export const writtenOf = (r: SourceRecord | undefined) => { const a = appliedOf(r); return a?.t === 'entry' || a?.t === 'snapshot' ? a.v : undefined }
/** The row as the pipeline last wrote it. */
export const writtenRow = (r: SourceRecord | undefined): Transaction | Activity | BalanceSnapshot | RetirementDetail | undefined => writtenOf(r)?.row

export const isTx = (row: Transaction | Activity): row is Transaction => 'payee' in row
/** A record of an activity that became one side of a transfer keeps the activity's values. */
export const isTxValues = (s: EntrySource | undefined): s is SourceValues => !!s && 'payee' in s
