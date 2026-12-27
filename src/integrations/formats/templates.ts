import type { ActivityKind, ImportTemplate } from '@/core/types'
import { fieldsFor, normalTitle } from './fields'
import type { Field } from './fields'
import { guessHeader, shapeSignature, tableSignature } from './table'
import type { Table } from './table'
import type { ColumnMapping, DataCategory } from './types'

/** What `ImportTemplate.mapping` holds. Titles let the columns be found again if the institution reorders them. */
export interface SavedMapping { mapping: ColumnMapping; titles: string[] }

const CATEGORIES: DataCategory[] = ['transactions', 'activity', 'holdings', 'balances', 'retirement']
const KINDS: ActivityKind[] = ['buy', 'sell', 'dividend', 'interest', 'reinvest', 'transfer-in', 'transfer-out', 'contribution', 'distribution', 'fee', 'split', 'merger', 'spin-off', 'return-of-capital', 'other']
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Templates can come from a backup file, so nothing in them is trusted. */
export const readSavedMapping = (value: unknown): SavedMapping | null => {
  if (!isRecord(value) || !isRecord(value.mapping) || !Array.isArray(value.titles) || !value.titles.every((t) => typeof t === 'string')) return null
  const m = value.mapping
  const category = CATEGORIES.find((c) => c === m.category)
  if (m.version !== 1 || !category || !isRecord(m.columns) || !Number.isInteger(m.headerRow) || Number(m.headerRow) < -1) return null
  if (!['mdy', 'dmy', 'ymd'].includes(m.dateOrder as string) || !['.', ','].includes(m.decimal as string)) return null
  if (!['signed', 'inverted', 'type-column', 'by-action'].includes(m.sign as string)) return null
  const allowed = new Set<string>(fieldsFor(category))
  const columns: Partial<Record<Field, number>> = {}
  for (const [field, i] of Object.entries(m.columns)) {
    if (!allowed.has(field) || !Number.isInteger(i) || Number(i) < 0 || Number(i) > 1000) return null
    columns[field as Field] = i as number
  }
  const actions = isRecord(m.actions) ? Object.entries(m.actions).filter((e): e is [string, ActivityKind] => KINDS.includes(e[1] as ActivityKind)) : []
  return {
    titles: value.titles as string[],
    mapping: {
      version: 1, category, headerRow: m.headerRow as number, columns, dateOrder: m.dateOrder as ColumnMapping['dateOrder'],
      decimal: m.decimal as '.' | ',', sign: m.sign as ColumnMapping['sign'],
      ...(typeof m.currency === 'string' ? { currency: m.currency } : {}), ...(actions.length ? { actions: Object.fromEntries(actions) } : {}),
    },
  }
}

/** Saving means the user has checked the mapping, so its open assumptions are cleared. */
export const createTemplate = (o: {
  id: string; name: string; mapping: ColumnMapping; headers: string[]; signature: string; now: number; institutionId?: string; presetId?: string
}): ImportTemplate => {
  const { asOf: _asOf, unsure: _unsure, ...mapping } = o.mapping
  const saved: SavedMapping = { mapping, titles: mapping.headerRow < 0 ? [] : o.headers }
  return {
    id: o.id, name: o.name, signature: o.signature, mapping: saved, lastUsedAt: o.now,
    ...(o.institutionId ? { institutionId: o.institutionId } : {}), ...(o.presetId ? { presetId: o.presetId } : {}),
  }
}

export interface TemplateMatch { template: ImportTemplate; mapping: ColumnMapping; confidence: number; reason: string }

const byTitles = (saved: SavedMapping, row: string[], headerRow: number): ColumnMapping | null => {
  const now = row.map(normalTitle)
  const then = saved.titles.map(normalTitle)
  const columns: Partial<Record<Field, number>> = {}
  for (const [field, i] of Object.entries(saved.mapping.columns) as [Field, number][]) {
    const title = then[i]
    // A repeated title cannot be told apart once columns have moved.
    if (!title || then.filter((t) => t === title).length > 1 || now.filter((t) => t === title).length !== 1) return null
    columns[field] = now.indexOf(title)
  }
  return { ...saved.mapping, headerRow, columns }
}

/** Finds a saved layout. The most recently used template wins when several fit. */
export const matchTemplate = (table: Table, templates: ImportTemplate[], from = 0, to = table.rows.length): TemplateMatch | null => {
  const ordered = [...templates].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .flatMap((template) => { const saved = readSavedMapping(template.mapping); return saved ? [{ template, saved }] : [] })
  if (!ordered.length) return null
  const heads = table.rows.slice(from, Math.min(to, from + 60)).map((row, i) => ({ row, at: from + i, signature: tableSignature(row) }))
  for (const { template, saved } of ordered) {
    const head = saved.titles.length ? heads.find((h) => h.signature === template.signature) : undefined
    if (head) return { template, mapping: { ...saved.mapping, headerRow: head.at }, confidence: 1, reason: `The columns match your saved layout "${template.name}".` }
  }
  const set = (titles: string[]) => titles.map(normalTitle).filter((t) => t && !/^column \d+$/.test(t)).sort().join('|')
  for (const { template, saved } of ordered) {
    if (!saved.titles.length) continue
    const wanted = set(saved.titles)
    const head = heads.find((h) => set(h.row) === wanted)
    const mapping = head && byTitles(saved, head.row, head.at)
    if (mapping) return { template, mapping, confidence: 0.95, reason: `The columns match your saved layout "${template.name}" in a different order.` }
  }
  if (from === 0 && to === table.rows.length && guessHeader(table) < 0) {
    const shape = shapeSignature(table.rows)
    const hit = ordered.find((o) => !o.saved.titles.length && o.template.signature === shape)
    if (hit) return { template: hit.template, mapping: hit.saved.mapping, confidence: 0.8, reason: `The file has no column titles, but its columns look like your saved layout "${hit.template.name}".` }
  }
  return null
}
