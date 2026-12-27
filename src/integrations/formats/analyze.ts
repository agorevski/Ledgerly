import type { ISODate, ImportTemplate } from '@/core/types'
import { fmtDate } from '@/core/dates'
import { detectDateOrder, parseDate } from '@/data/import/shared'
import { actionKey, readAction } from './actions'
import { categoryFromTitles, FIELD_LABELS, matchTitles, normalTitle, REQUIRED } from './fields'
import type { Field } from './fields'
import { currencyOf, detectDecimalMark, isBlank, isCurrency, isNegative, isZero, parseNumber, toCents } from './numbers'
import { institutionIn, presetById, PRESETS } from './presets'
import type { InstitutionPreset, PresetLayout } from './presets'
import { CREDIT_WORD, DEBIT_WORD, readSigns, sideOf } from './signs'
import type { SignRow } from './signs'
import { cellText, findSections, guessHeader, isDateText, isNumberText, shapeSignature, tableSignature } from './table'
import type { Section, Table } from './table'
import { matchTemplate } from './templates'
import type { Assumption, ColumnMapping, DataCategory, Finding, Inspection, MappingIssue, ReadOptions } from './types'

export { CREDIT_WORD, DEBIT_WORD } from './signs'

const MONEY: Field[] = ['amount', 'debit', 'credit', 'balance', 'cashBalance', 'value', 'costBasis', 'vestedBalance', 'employeeTraditional', 'employeeRoth', 'afterTax', 'employerMatch', 'employerOther', 'rollover']
const DATES: Field[] = ['date', 'postedDate', 'settlementDate', 'asOf']

/** Where the table starts and stops, for a mapping the user may have moved. */
export const bodyRange = (table: Table, headerRow: number): [number, number] => {
  const next = findSections(table).find((s) => s.headerRow > headerRow)
  return [headerRow + 1, headerRow < 0 ? table.rows.length : (next?.headerRow ?? table.rows.length)]
}

/** "01/05/2024 as of 01/03/2024": the first date is when it was booked. */
export const splitAsOf = (s: string): [string, string | undefined] => {
  const m = /^(.+?)\s+as of\s+(.+)$/i.exec(s)
  return m ? [m[1], m[2]] : [s, undefined]
}

const PRINTED_DATE = /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})|[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]{2,8} \d{4}|[A-Z][a-z]{2}-\d{1,2}-\d{4})\b/
const printedDate = (text: string, order: 'mdy' | 'dmy'): { date: ISODate; ambiguous: boolean } | null => {
  const raw = PRINTED_DATE.exec(text)?.[1].replace(/^([A-Z][a-z]{2})-(\d{1,2})-(\d{4})$/, '$1 $2, $3')
  const date = raw && parseDate(raw, order)
  return date ? { date, ambiguous: detectDateOrder([raw]).ambiguous } : null
}

/** The date a list of holdings or balances is valid for, taken only from what the file says. */
const findAsOf = (lines: string[], fileName: string, order: 'mdy' | 'dmy') => {
  for (const line of lines) {
    if (!/as of|download|statement date|export|generated|report date|valuation|prices? (on|at)/i.test(line)) continue
    const hit = printedDate(line, order)
    if (hit) return hit
  }
  return printedDate(fileName.replace(/_/g, ' '), order)
}

export interface AccountHint { number: string; mask: string }
/** An account number printed above the table, or the last digits some banks put in the file name. */
const findAccount = (lines: string[], fileName: string): AccountHint | undefined => {
  for (const line of lines) {
    const after = /\b(?:account|acct|card)\b(.*)$/i.exec(line)?.[1].replace(/\bas of\b.*$/i, '').replace(new RegExp(PRINTED_DATE, 'g'), ' ')
    const number = after && /(?:^|[\s#:"'.*xX…•(-])([A-Z]?\d[\d-]{1,16}\d)(?![\d,./])/.exec(after)?.[1]
    if (number) return { number, mask: number.replace(/\D/g, '').slice(-4) }
  }
  const mask = /^chase(\d{4})(?=\D|$)/i.exec(fileName)?.[1]
  return mask ? { number: mask, mask } : undefined
}

const presetLayout = (titles: string[], chosen?: string): { preset: InstitutionPreset; layout: PresetLayout; columns: Partial<Record<Field, number>> } | null => {
  const names = titles.map(normalTitle)
  for (const preset of PRESETS) {
    if (chosen && preset.id !== chosen && !chosen.startsWith('generic') && chosen !== 'other') continue
    for (const layout of preset.layouts) {
      const wanted = [...Object.values(layout.columns), ...(layout.also ?? [])]
      if (!wanted.every((t) => names.includes(t))) continue
      const columns = Object.fromEntries(Object.entries(layout.columns).map(([f, t]) => [f, names.indexOf(t)])) as Partial<Record<Field, number>>
      // Exports covering several accounts put these in front of the usual columns.
      const extra = matchTitles(titles, layout.category)
      for (const f of ['account', 'accountName', 'currency'] as const) if (columns[f] === undefined && extra[f] !== undefined) columns[f] = extra[f]
      return { preset, layout, columns }
    }
  }
  return null
}

const inferColumns = (rows: string[][]): Partial<Record<Field, number>> => {
  const sample = rows.slice(0, 60)
  const width = Math.max(0, ...sample.map((r) => r.length))
  const share = (i: number, test: (s: string) => boolean) => {
    const filled = sample.map((r) => cellText(r, i)).filter(Boolean)
    return filled.length ? filled.filter(test).length / filled.length : 0
  }
  const all = Array.from({ length: width }, (_, i) => i)
  const dates = all.filter((i) => share(i, isDateText) > 0.7)
  const numbers = all.filter((i) => !dates.includes(i) && share(i, isNumberText) > 0.7)
  const money = numbers.filter((i) => share(i, (s) => /[.,]\d{2}\D*$/.test(s)) > 0.5)
  const length = (i: number) => sample.reduce((n, r) => n + cellText(r, i).length, 0)
  const text = all.filter((i) => !dates.includes(i) && !numbers.includes(i)).sort((a, b) => length(b) - length(a))
  const columns: Partial<Record<Field, number>> = {}
  if (dates[0] !== undefined) columns.date = dates[0]
  if (dates[1] !== undefined) columns.postedDate = dates[1]
  const amount = money[0] ?? numbers[0]
  if (amount !== undefined) columns.amount = amount
  if (text[0] !== undefined && length(text[0])) columns.description = text[0]
  return columns
}

export interface TableAnalysis {
  headers: string[]
  section: number
  sections: Section[]
  range: [number, number]
  mapping: ColumnMapping
  category: Finding<DataCategory>
  institution?: Inspection['institution']
  account?: AccountHint
  template?: ImportTemplate
  preset?: { id: string; name: string; evidence: 'community' }
  accountKind?: PresetLayout['accountKind']
  signature: string
  issues: MappingIssue[]
  unknownActions: string[]
  preamble: string[]
}

const joined = (row: string[]) => row.map((c) => c.trim()).filter(Boolean).join(' ')

export const analyzeTable = (table: Table, fileName: string, options: ReadOptions = {}): TableAnalysis => {
  const issues: MappingIssue[] = []
  const add = (code: MappingIssue['code'], message: string, blocking = false) => issues.push({ code, message, blocking })
  const given = options.mapping
  const locale = options.fallbackDateOrder ?? 'mdy'

  let sections = findSections(table)
  const rowsIn = (s: Section) => s.end - s.headerRow - 1
  if (sections.some((s) => rowsIn(s) > 0)) sections = sections.filter((s) => rowsIn(s) > 0)
  const largest = sections.reduce((best, s, i) => (rowsIn(s) > rowsIn(sections[best]) ? i : best), 0)
  const section = given ? Math.max(0, sections.findIndex((s) => s.headerRow === given.headerRow)) : Math.min(options.section ?? largest, Math.max(0, sections.length - 1))
  const chosen = sections.length ? sections[section] : undefined
  if (sections.length > 1 && !given && options.section === undefined)
    add('more-tables', `The file holds ${sections.length} separate tables. Only the one starting on line ${table.lines[chosen!.headerRow]} is read. Choose the others to import them too.`)

  // Everything above the chosen header, back to the previous table.
  const previous = chosen && section > 0 ? sections[section - 1].headerRow + 1 : 0
  const match = given ? null : matchTemplate(table, options.templates ?? [], previous, chosen ? Math.max(chosen.headerRow + 1, previous + 1) : table.rows.length)
  let headerRow = given?.headerRow ?? match?.mapping.headerRow ?? chosen?.headerRow ?? guessHeader(table)
  if (headerRow >= table.rows.length) headerRow = -1
  const range = bodyRange(table, headerRow)
  const body = table.rows.slice(...range)
  const titles = headerRow >= 0 ? table.rows[headerRow] : []
  const width = body.reduce((w, r) => Math.max(w, r.length), titles.length)
  const headers = Array.from({ length: width }, (_, i) => titles[i]?.trim() || `Column ${i + 1}`)
  const preambleRows = headerRow > 0 ? table.rows.slice(sections[section]?.headerRow === headerRow ? previous : 0, headerRow) : []
  const preamble = preambleRows.map(joined).slice(-20)
  const footers = body.slice(-15).filter((r) => r.filter((c) => c.trim()).length <= 2).map(joined)

  const layout = headerRow >= 0 ? presetLayout(titles, options.presetId) : null
  const named = institutionIn(fileName) ?? institutionIn([...preamble, ...footers].join('\n').slice(0, 5000))
  const picked = presetById(options.presetId)
  const templatePreset = presetById(match?.template.presetId)
  const about = (p: InstitutionPreset) => ({ name: p.name, kind: p.kind, presetId: p.id })
  const realPick = picked && picked.kind !== 'other' ? picked : undefined
  const institution: TableAnalysis['institution'] = realPick ? { value: about(realPick), confidence: 1, reason: 'You chose this institution.' }
    : templatePreset ? { value: about(templatePreset), confidence: match!.confidence, reason: match!.reason }
    : layout ? { value: about(layout.preset), confidence: 0.85, reason: `The columns match the ${layout.preset.name} layout described by its users.` }
    : named ? { value: about(named), confidence: 0.7, reason: 'The file name or a note in the file mentions it.' } : undefined

  const fromTitles = headerRow >= 0 ? categoryFromTitles(titles) : undefined
  const category: Finding<DataCategory> = given ? { value: given.category, confidence: 1, reason: 'You chose this type of data.' }
    : match ? { value: match.mapping.category, confidence: match.confidence, reason: match.reason }
    : layout ? { value: layout.layout.category, confidence: 0.95, reason: `The columns match the ${layout.preset.name} layout.` }
    : fromTitles ?? { value: 'transactions', confidence: 0.3, reason: 'The columns were not recognised, so bank transactions were assumed.' }

  const columns = given?.columns ?? match?.mapping.columns ?? layout?.columns
    ?? (fromTitles ? matchTitles(titles, category.value) : { ...inferColumns(body), ...(headerRow >= 0 ? matchTitles(titles, 'transactions') : {}) })
  const column = (f: Field) => (columns[f] === undefined ? [] : body.map((r) => cellText(r, columns[f])))
  const unsure = new Set<Assumption>(given?.unsure)

  const order = detectDateOrder(DATES.flatMap(column).map((s) => splitAsOf(s)[0]), locale)
  const fixedOrder = given?.dateOrder ?? match?.mapping.dateOrder
  const contradicts = fixedOrder && !order.ambiguous && order.order !== fixedOrder && DATES.flatMap(column).some((s) => detectDateOrder([s], fixedOrder === 'dmy' ? 'dmy' : 'mdy').order !== fixedOrder)
  if (contradicts || (!fixedOrder && order.ambiguous)) {
    unsure.add('date-order')
    add('date-order', contradicts ? 'Some dates do not fit the chosen order of day and month. Check the order.' : 'The dates could be read as month first or day first. Check the order.')
  }

  const commaDelimited = table.delimiter === undefined || table.delimiter === ','
  const numeric = MONEY.flatMap(column)
  let mark = detectDecimalMark(numeric, commaDelimited)
  // Quantities and prices have many decimals, so they only help when the amounts prove nothing.
  if (!numeric.some((v) => /[.,]/.test(v)) || mark.ambiguous) {
    const wider = detectDecimalMark([...numeric, ...(['quantity', 'price', 'commission', 'fees'] as Field[]).flatMap(column)], commaDelimited)
    if (!wider.ambiguous) mark = wider
  }
  const fixedMark = given?.decimal ?? match?.mapping.decimal
  if (!fixedMark && mark.ambiguous) {
    unsure.add('decimal')
    add('decimal', 'Numbers such as "1.234" could mean one point two or one thousand two hundred. Check the decimal mark.')
  }
  const decimal = fixedMark ?? mark.decimal

  let sign = given?.sign ?? match?.mapping.sign ?? layout?.layout.sign
  const pair = columns.debit !== undefined || columns.credit !== undefined
  const oneAmount = category.value === 'transactions' && !pair && (!sign || sign === 'signed' || sign === 'inverted')
  if (oneAmount && (!given || unsure.has('sign'))) {
    const rows = body.slice(0, 2000).flatMap((row): SignRow[] => {
      const cents = (f: Field) => { const v = parseNumber(cellText(row, columns[f]), decimal); return v === null ? undefined : toCents(v)?.cents }
      const amount = cents('amount')
      if (!amount) return []
      const balance = columns.balance === undefined ? undefined : cents('balance')
      return [{ amount, text: (['description', 'merchant', 'memo', 'category'] as const).map((f) => cellText(row, columns[f])).join(' '), type: cellText(row, columns.type), ...(balance === undefined ? {} : { balance }) }]
    })
    const words = rows.filter((r) => DEBIT_WORD.test(r.type!) || CREDIT_WORD.test(r.type!)).length
    const side = layout?.layout.accountKind === 'credit' || (institution?.value.kind === 'card') ? 'credit' as const : sideOf([fileName, ...preamble].join('\n').slice(0, 5000))
    const found = readSigns(rows, side)
    unsure.delete('sign')
    if (columns.amount === undefined) {
      // Asked, if need be, once the user has said which column holds the amounts.
      sign ??= 'signed'
      unsure.add('sign')
    } else if ((given || !sign) && words > body.length / 2 && rows.every((r) => r.amount > 0)) sign = 'type-column'
    else {
      // A saved layout can also fit the files of another bank, whose signs run the other way.
      const known = given ? undefined : sign
      if (known ? found.sign !== known && found.lead >= 1.5 : !found.sure) {
        unsure.add('sign')
        add('sign', 'The file does not show clearly which amounts are money in and which are money out.')
      } else if (!known && found.sign === 'inverted') add('sign', 'This file lists purchases as positive amounts and payments with a minus, so purchases are read as money out.')
      sign = known ?? found.sign
    }
  }
  if (!sign) {
    const amounts = pair ? [] : column('amount').map((v) => parseNumber(v, decimal)).filter((v) => v !== null && !isZero(v)) as string[]
    sign = (category.value === 'activity' || category.value === 'retirement') && amounts.length && !amounts.some(isNegative) ? 'by-action' : 'signed'
  }

  const currencies = new Set(MONEY.flatMap(column).slice(0, 5000).map(currencyOf).filter((c): c is string => !!c))
  const titled = titles.map((t) => /\b[A-Z]{3}\b/.exec(t)?.[0]).find((c) => c && isCurrency(c))
  const currency = given?.currency ?? match?.mapping.currency ?? (columns.currency !== undefined ? undefined : currencies.size === 1 ? [...currencies][0] : currencies.size ? undefined : titled)

  const mapping: ColumnMapping = {
    version: 1, category: category.value, headerRow, columns, dateOrder: fixedOrder ?? order.order, decimal, sign,
    ...(currency ? { currency } : {}),
  }
  const actions = given?.actions ?? match?.mapping.actions
  if (actions) mapping.actions = actions

  const dated = columns.asOf !== undefined || columns.date !== undefined || columns.postedDate !== undefined
  if (category.value === 'holdings' || ((category.value === 'balances' || category.value === 'retirement') && !dated)) {
    const found = given?.asOf ?? options.asOf ?? null
    const hint = found || columns.asOf !== undefined ? null : findAsOf([...preamble, ...footers], fileName, locale)
    if (found ?? hint?.date) mapping.asOf = found ?? hint!.date
    if (hint?.ambiguous) { unsure.add('date-order'); add('date-order', `The date of this list was read as ${fmtDate(hint.date)}. Check it.`) }
    if (!mapping.asOf && columns.asOf === undefined) add('as-of', 'The file does not say which date these values are for. Enter the date.', true)
  }

  const missing = REQUIRED[category.value].filter((any) => !any.some((f) => columns[f] !== undefined || ((f === 'date' || f === 'asOf') && mapping.asOf)))
  if (missing.length) add('columns', `Choose the column for: ${missing.map((any) => FIELD_LABELS[any[0]].toLowerCase()).join(', ')}.`, true)
  if (headerRow < 0 && !given && !match) {
    unsure.add('columns')
    add('no-header', 'The file has no column titles. Check the suggested columns before importing.', true)
  } else if (!given && !match && !layout && !fromTitles && !missing.length) {
    unsure.add('columns')
    add('columns', 'The column titles were not recognised. Check the suggested columns before importing.', true)
  }
  if (unsure.size) mapping.unsure = [...unsure]

  const unknown = new Set<string>()
  if (columns.action !== undefined) for (const row of body) {
    if (unknown.size >= 50) break
    const s = cellText(row, columns.action)
    if (s && !isBlank(s) && !readAction(s, { security: cellText(row, columns.security), symbol: cellText(row, columns.symbol), quantity: !isBlank(cellText(row, columns.quantity)) })
      && !mapping.actions?.[actionKey(s)] && row.some((c, i) => i !== columns.action && c.trim())) unknown.add(s.slice(0, 120))
  }
  if (unknown.size) add('actions', `${unknown.size === 1 ? 'One action was' : `${unknown.size} actions were`} not recognised. Those rows are marked for review.`)

  const account = columns.account === undefined ? findAccount(preamble, fileName) : undefined
  if (columns.account === undefined && columns.accountName === undefined && !account && !options.account) add('account', 'The file does not say which account it belongs to.')

  return {
    headers, section, sections, range, mapping, category, issues, unknownActions: [...unknown], preamble,
    signature: headerRow >= 0 ? tableSignature(titles) : shapeSignature(table.rows),
    ...(institution ? { institution } : {}), ...(account ? { account } : {}), ...(match ? { template: match.template } : {}),
    ...(layout && !match && !given ? { preset: { id: layout.preset.id, name: layout.preset.name, evidence: 'community' as const } } : {}),
    ...(layout ? { accountKind: layout.layout.accountKind } : {}),
  }
}
