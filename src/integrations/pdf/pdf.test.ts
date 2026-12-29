import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sectionOf } from './facts'
import * as F from './fixtures'
import { importPdf, ImportError, type PdfErrorCode, type PdfImportOptions } from './index'
import type { PageText } from './layout'
import { parseStatement } from './parse'
import type { ReaderDeps } from './read'
import { checkTotal } from '../core/numbers'
import { parseMoney, parseNumber, readDate, resolveDate } from './values'

const deps: ReaderDeps = {
  pdfjs: () => import('pdfjs-dist/legacy/build/pdf.mjs') as never,
  recogniser: () => Promise.reject(new Error('no OCR in unit tests')),
}
const read = (sheets: F.Sheet[], options?: PdfImportOptions) => importPdf(F.makePdf(sheets), options, deps)
const code = (work: Promise<unknown>): Promise<PdfErrorCode | string> => work.then(() => 'no error', (e) => (e instanceof ImportError ? e.code : String(e)))
const swap = (sheets: F.Sheet[], from: string, to: string) => {
  expect(sheets.flat().filter((p) => p.text === from).length).toBeGreaterThan(0)
  return sheets.map((s) => s.map((p) => (p.text === from ? { ...p, text: to } : p)))
}
const without = (sheets: F.Sheet[], text: string) => {
  const at = sheets.flat().find((p) => p.text === text)!
  return sheets.map((s) => (s.includes(at) ? s.filter((p) => p.y !== at.y) : s))
}
const brief = (r: Awaited<ReturnType<typeof read>>) => r.batch.transactions.map((t) => [t.date, t.amount, t.description])

describe('values', () => {
  it('reads printed money without guessing', () => {
    const cases: [string, number | undefined][] = [
      ['$1,234.56', 123456], ['(45.00)', -4500], ['45.00-', -4500], ['-$45.00', -4500], ['12.00CR', 1200], ['12.00DR', -1200], ['.07', 7],
      ['1,23.45', undefined], ['12.3', undefined], ['(45.00', undefined], ['12.34.56', undefined], ['--4.00', undefined], ['1O.00', undefined],
    ]
    for (const [text, cents] of cases) expect(parseMoney(text)?.cents, text).toBe(cents)
    expect(parseMoney('1.234,56', ',')?.cents).toBe(123456)
    expect(parseNumber('9,007,199,254,740,993.123456789')).toBe('9007199254740993.123456789')
  })

  it('takes the year from the statement end and leaves it unknown otherwise', () => {
    const on = (text: string, to?: string) => resolveDate(readDate(text)!, 'mdy', { to })
    expect(on('12/28', '2025-01-15')).toBe('2024-12-28')
    expect(on('Jan 3', '2025-01-15')).toBe('2025-01-03')
    expect(on('02/29', '2025-03-05')).toBe('2024-02-29')
    expect(on('12/28')).toBeNull()
  })

  it('allows for rounding of printed prices but no more', () => {
    expect(checkTotal('1500.25', '25.1291', 3769993)).toBe('match')
    expect(checkTotal('10', '50', 60000)).toBe('mismatch')
  })
})

describe('bank and card statements', () => {
  it('uses sections for direction, joins wrapped lines and pages, and crosses the year', async () => {
    const r = await read(F.checking(), { fileName: 'jan.pdf' })
    expect(brief(r)).toEqual([
      ['2024-12-27', 117500, 'Northwind Payroll PPD ID: 9111111101'], ['2025-01-10', 117500, 'Northwind Payroll PPD ID: 9111111101'], ['2025-01-17', 25, 'Interest Payment'],
      ['2024-12-30', -5420, 'Card Purchase 12/28 Corner Grocer Store 0412 Springfield IL Card 1111'], ['2025-01-03', -8477, 'Card Purchase 01/02 Blue Door Books'], ['2025-01-02', -80000, 'Oakwood Property Rent'],
    ])
    expect(r.batch.accounts).toHaveLength(1)
    expect(r.batch.accounts[0]).toMatchObject({ mask: '6789', kind: 'checking', balance: 291128 })
    expect(r.batch.balances.map((b) => [b.role, b.date, b.balance])).toEqual([['opening', '2024-12-20', 150000], ['closing', '2025-01-17', 291128]])
    expect(r.review.statements[0].checks.every((c) => c.agrees)).toBe(true)
    expect(r.batch.transactions.every((t) => t.confidence === 0.95)).toBe(true)
    expect(r.batch.transactions[4].location).toMatchObject({ file: 'jan.pdf', page: 2 })
    const wrapped = r.review.pages[0].items.find((i) => i.kind === 'transactions' && i.index === 3)!
    expect(wrapped.boxes).toHaveLength(2)
    expect(wrapped.boxes[0]).toMatchObject({ page: 1, x: 40 })
    expect(wrapped.boxes[0].y).toBeCloseTo(342 - 7.2, 0)
    expect(r.review.pages[1].unread.map((u) => u.text)).toEqual(['Overdraft protection was charged 3 times at $12.00 each on a linked line.'])
  })

  it('reports the difference and lowers confidence when the balances disagree', async () => {
    const r = await read(F.checking('$3,000.00'))
    expect(r.review.statements[0].checks.at(-1)).toMatchObject({ kind: 'opening-closing', agrees: false, expected: 300000, actual: 291128, difference: -8872 })
    expect(r.batch.transactions.every((t) => t.confidence! <= 0.4)).toBe(true)
    // The figure is in the check, as cents the page formats, so privacy mode can hide it. The warning only points to it.
    expect(r.batch.warnings.join()).toContain('do not add up to the closing balance')
    expect(r.batch.warnings.join()).not.toMatch(/\d/)
  })

  it('reads stacked headings and direction columns, and does not import a check twice', async () => {
    const r = await read(F.columns)
    expect(r.batch.transactions.map((t) => [t.date, t.amount, t.checkNumber])).toEqual([
      ['2025-03-03', 2000, undefined], ['2025-03-03', -1250, undefined], ['2025-03-10', -10000, '1021'], ['2025-03-28', 50000, undefined],
    ])
    expect(r.review.statements[0].checks.every((c) => c.agrees)).toBe(true)
  })

  it('points at the running balance that breaks and still trusts the lines that agree', async () => {
    const r = await read(swap(F.columns, '907.50', '917.50'))
    const broken = r.review.statements[0].checks.filter((c) => c.kind === 'running-balance' && !c.agrees)
    expect(broken.map((c) => c.difference)).toEqual([-1000, 1000])
    expect(r.batch.transactions[0].confidence).toBe(0.95)
  })

  it('treats card charges as money out, credits and refunds as money in, and debt as negative', async () => {
    const r = await read(F.card)
    expect(r.batch.transactions.map((t) => [t.date, t.authorizedDate, t.amount])).toEqual([
      ['2025-01-03', '2025-01-02', 50000], ['2024-12-30', '2024-12-29', -4010], ['2025-01-06', '2025-01-05', -10000], ['2025-01-09', '2025-01-08', 1500],
    ])
    expect(r.batch.accounts[0]).toMatchObject({ mask: '4321', kind: 'credit', balance: -12510, creditLimit: 1000000, available: 987490 })
    expect(r.review.statements[0].checks).toMatchObject([{ kind: 'opening-closing', agrees: true }])
  })

  it('reads day-first dates and a date printed once for several lines', async () => {
    const r = await read(F.british)
    expect(brief(r)).toEqual([['2024-12-30', -450, 'Card payment Cobble Cafe'], ['2024-12-30', -2550, 'Direct debit Marsh Water'], ['2025-01-03', 90000, 'Salary Tailspin']])
    expect(r.batch.transactions[1].warnings).toHaveLength(1)
  })

  it('keeps two accounts in one file apart', async () => {
    const r = await read(F.combined)
    expect(r.batch.accounts.map((a) => [a.name, a.kind, a.balance])).toEqual([['Everyday Checking', 'checking', 22500], ['Rainy Day Savings', 'savings', 95000]])
    const [a, b] = r.batch.accounts.map((x) => x.externalId)
    expect(r.batch.transactions.map((t) => t.account)).toEqual([a, a, b])
  })

  it('takes the section from column headings that name it', async () => {
    const r = await read(F.cardVariant)
    expect(r.batch.transactions.map((t) => [t.amount, t.description, t.category])).toEqual([[2000, 'INTERNET PAYMENT - THANK YOU', undefined], [-4500, 'CITY CINEMA', 'Entertainment']])
    expect(r.review.statements[0].checks).toMatchObject([{ kind: 'opening-closing', agrees: true }])
  })

  it('does not take a product name for a heading that says money came in', async () => {
    const amounts = [-5420, -4225, 15000, 5000]
    for (const title of ['Credit Card Statement', 'Credit Card Transactions', 'Credit Card Account Activity', 'Payment Card Statement', 'Charge Card Statement', 'Credit Card']) {
      const r = await read(F.plainCard(title))
      expect(r.batch.transactions.map((t) => t.amount), title).toEqual(amounts)
      expect(r.batch.balances.map((b) => b.balance), title).toEqual([-20000, -9645])
      expect(r.review.statements[0].checks, title).toMatchObject([{ kind: 'opening-closing', agrees: true }])
    }
    expect((await read(F.plainCard('Credit Card Statement', 'in', false))).batch.transactions.map((t) => t.amount)).toEqual(amounts)
    const section = (title: string, kind: 'card' | 'bank') => sectionOf(title, kind)?.sign
    expect([section('Credit Card Purchases', 'card'), section('Credit Card Payments', 'card'), section('Credit Card Payments', 'bank'), section('Debit Card Transactions', 'bank'), section('Payments and Credits', 'card'), section('Deposit Account Activity', 'bank'), section('Deposits', 'bank')])
      .toEqual([-1, 1, -1, -1, 1, undefined, 1])
  })

  it('reads a card that prints purchases with a minus from its balances or its wording', async () => {
    for (const balances of [true, false]) expect((await read(F.plainCard('Credit Card Statement', 'out', balances))).batch.transactions.map((t) => t.amount)).toEqual([-5420, -4225, 15000, 5000])
  })

  it('reads decimal commas and lists printed newest first', async () => {
    const r = await read(F.european)
    expect(r.batch.transactions.map((t) => [t.date, t.amount])).toEqual([['2025-03-25', 210050], ['2025-03-05', -75000]])
    expect(r.review.statements[0].checks.map((c) => [c.kind, c.agrees])).toEqual([['running-balance', true], ['opening-closing', true]])
  })

  const plain = (extra: string[] = []): F.Sheet[] => [[
    { x: 40, y: 40, text: 'Example Bank Checking' }, { x: 40, y: 54, text: 'Statement period 05/01/2025 to 05/31/2025' }, { x: 40, y: 68, text: 'Account number: 12345678' },
    { x: 40, y: 100, text: 'Date' }, { x: 120, y: 100, text: 'Description' }, { x: 480, y: 100, text: 'Amount', right: true }, ...(extra.length ? [{ x: 560, y: 100, text: 'Balance', right: true }] : []),
    { x: 40, y: 114, text: '05/06' }, { x: 120, y: 114, text: 'Mystery movement' }, { x: 480, y: 114, text: '40.00', right: true }, ...(extra[0] ? [{ x: 560, y: 114, text: extra[0], right: true }] : []),
    { x: 40, y: 128, text: '05/07' }, { x: 120, y: 128, text: 'Another one' }, { x: 480, y: 128, text: '15.00', right: true }, ...(extra[1] ? [{ x: 560, y: 128, text: extra[1], right: true }] : []),
    { x: 120, y: 90, text: 'Beginning balance' }, { x: 480, y: 90, text: '100.00', right: true },
  ]]
  it('refuses to guess a direction, but learns it from the running balance', async () => {
    const unknown = await read(plain())
    expect(unknown.batch.transactions).toEqual([])
    expect(unknown.batch.errors).toHaveLength(2)
    expect(unknown.review.pages[0].unread).toHaveLength(2)
    expect(brief(await read(plain(['60.00', '75.00'])))).toEqual([['2025-05-06', -4000, 'Mystery movement'], ['2025-05-07', 1500, 'Another one']])
  })

  it('keeps every line of a long statement', async () => {
    const page = (p: number): F.Sheet => plain()[0].filter((x) => x.y <= 100 && x.text !== 'Beginning balance' && x.text !== '100.00').concat(
      Array.from({ length: 50 }, (_, i): F.Sheet => [{ x: 40, y: 114 + i * 12, text: '05/06' }, { x: 120, y: 114 + i * 12, text: `Shop ${p}-${i}` }, { x: 480, y: 114 + i * 12, text: `-${i + 1}.25`, right: true }]).flat())
    const r = await read(Array.from({ length: 60 }, (_, p) => page(p)))
    expect(r.batch.transactions).toHaveLength(3000)
    expect(r.batch.transactions.reduce((n, t) => n + t.amount, 0)).toBe(-60 * (127500 + 50 * 25))
    expect(r.batch.transactions.at(-1)!.location!.page).toBe(60)
  })

  it('leaves dates without a year unread when the statement has no date', async () => {
    const r = await read(without(F.columns, 'Statement period: 03/01/2025 - 03/31/2025'))
    expect(r.batch.transactions).toEqual([])
    expect(r.batch.errors.filter((e) => /year/.test(e.message)).length).toBe(4)
  })
})

describe('investment statements', () => {
  it('reads holdings and activity, keeps unknown cost basis unknown and checks cash', async () => {
    const r = await read(F.brokerage)
    expect(r.batch.accounts[0]).toMatchObject({ kind: 'investment', mask: '5678', balance: 2525075 })
    expect(r.batch.holdings.map((h) => [h.security.symbol, h.security.name, h.quantity, h.price, h.value, h.costBasis])).toEqual([
      ['EXTM', 'Example Total Market 500 Index Fund Admiral Shares', '100.1234', '200.5', 2007474, 1500000], ['ACME', 'Acme Widgets Inc', '30', '134.8503', 404551, undefined],
    ])
    expect(r.batch.activities.map((a) => [a.kind, a.security?.symbol, a.quantity, a.cash])).toEqual([['buy', 'ACME', '10', -130000], ['dividend', 'EXTM', undefined, 8050], ['sell', 'BETA', '5', 35000]])
    expect(r.review.statements[0].checks.map((c) => [c.kind, c.agrees])).toEqual([['cash-balance', true], ['holdings-total', true]])
  })

  it('reads the action without the security name, so a fund called "Dividend" is still bought', async () => {
    const r = await read(swap(swap(F.brokerage, 'Bought', ''), 'Acme Widgets Inc', 'YOU BOUGHT DIVIDEND FUND'))
    expect(r.batch.activities[0]).toMatchObject({ kind: 'buy', quantity: '10', cash: -130000, security: { symbol: 'ACME', name: 'DIVIDEND FUND' } })
  })

  it('flags a holding whose value is not quantity times price', async () => {
    const r = await read(swap(F.brokerage, '30', '31'))
    expect(r.review.statements[0].checks[1]).toMatchObject({ kind: 'quantity-price', agrees: false, actual: 404551 })
    expect(r.batch.holdings.map((h) => h.confidence)).toEqual([0.95, 0.4])
  })

  it('reads plan totals for the period, not the year, with their sources', async () => {
    const r = await read(F.retirement)
    expect(r.batch.activities.map((a) => [a.kind, a.contribution, a.cash, a.date])).toEqual([
      ['contribution', 'employee-traditional', 150000, '2025-03-31'], ['contribution', 'employee-roth', 30000, '2025-03-31'], ['contribution', 'employer-match', 75000, '2025-03-31'], ['fee', undefined, -1250, '2025-03-31'],
    ])
    expect(r.batch.activities.every((a) => a.warnings?.[0].includes('total for the period'))).toBe(true)
    expect(r.batch.retirement).toMatchObject([{ asOf: '2025-03-31', vestedBalance: 4125000 }])
    expect(r.batch.holdings.map((h) => [h.security.name, h.quantity, h.value])).toEqual([['Example Target 2050 Fund', '1500.25', 3769993], ['Stable Value Option', undefined, 430007]])
    expect(r.batch.holdings[1]).not.toHaveProperty('quantity')
    expect(r.batch.holdings[1].warnings).toEqual(['The statement shows only a value, not a number of shares or units.'])
    expect(r.batch.errors).toEqual([])
    const [s] = r.review.statements
    expect(s.checks.map((c) => [c.kind, c.agrees])).toEqual([['opening-closing', true], ['holdings-total', true]])
    expect(s.facts.filter((f) => f.kind === 'performance').map((f) => f.amount ?? f.percent)).toEqual([-53750, '-1.28'])
  })

  it('does not mistake an asset class subtotal for a value-only holding', async () => {
    const r = await read(swap(F.retirement, 'Stable Value Option', 'Target date funds').map((s) => s.map((p) => (p.text === '$4,300.07' ? { ...p, text: '$37,699.93' } : p.text === '$42,000.00' && p.y > 340 ? { ...p, text: '$37,699.93' } : p))))
    expect(r.batch.holdings.map((h) => h.security.name)).toEqual(['Example Target 2050 Fund'])
    expect(r.batch.errors[0].message).toContain('subtotal')
    expect(r.review.statements[0].checks.at(-1)).toMatchObject({ kind: 'holdings-total', agrees: true, actual: 3769993 })
  })

  it('uses the closing column when a plan prints two, and refuses when it cannot tell', async () => {
    const r = await read(F.planDetail())
    expect(r.batch.holdings.map((h) => [h.quantity, h.value])).toEqual([['110', 1100000]])
    expect(r.batch.activities.map((a) => [a.date, a.contribution, a.cash])).toEqual([['2025-01-15', 'employee-traditional', 60000], ['2025-01-15', 'employer-match', 30000]])
    expect(r.batch.retirement[0].vestedRatio).toBe('0.975')
    const same = await read(F.planDetail('03/31/2025'))
    expect(same.batch.holdings).toEqual([])
    expect(same.batch.errors[0].message).toContain('same heading')
  })

  it('does not call a contribution traditional or Roth when the plan does not say', async () => {
    const one = without(without(swap(F.retirement, 'Employee pre-tax contributions', 'Employee contributions'), 'Roth contributions'), 'Total contributions')
    const [a] = (await read(one)).batch.activities
    expect(a).toMatchObject({ kind: 'contribution', cash: 150000 })
    expect(a.contribution).toBeUndefined()
  })
})

describe('files that cannot be imported', () => {
  it('explains each kind of failure', async () => {
    const good = F.makePdf(F.card)
    const md5 = (b: Uint8Array) => new Uint8Array(createHash('md5').update(b).digest())
    const locked = F.makeProtectedPdf(F.card, 'opensesame', md5)
    expect(await code(importPdf(new TextEncoder().encode('Date,Amount\n1,2'), {}, deps))).toBe('not-pdf')
    expect(await code(importPdf(new TextEncoder().encode('%PDF-1.7 nothing here'), {}, deps))).toBe('corrupt')
    expect(await code(importPdf(good, { limits: { bytes: 100 } }, deps))).toBe('too-large')
    expect(await code(read([...F.card, ...F.card, ...F.card], { limits: { pages: 2 } }))).toBe('too-many-pages')
    expect(await code(importPdf(locked, {}, deps))).toBe('password-required')
    expect(await code(importPdf(locked, { password: 'wrong' }, deps))).toBe('password-incorrect')
    expect((await importPdf(locked, { password: 'opensesame' }, deps)).batch.transactions).toHaveLength(4)
    expect(good.byteLength).toBeGreaterThan(0)
  })

  it('stops when cancelled, before and during reading', async () => {
    expect(await code(read(F.card, { signal: AbortSignal.abort() }))).toBe('cancelled')
    const stop = new AbortController()
    expect(await code(read(F.checking(), { signal: stop.signal, onProgress: (p) => { if (p.stage === 'reading') stop.abort() } }))).toBe('cancelled')
  })

  it('ends the analysis when cancelled, late or broken, and otherwise returns what the worker found', async () => {
    let ended = 0
    let started = () => {}
    const worker = (mode: 'work' | 'hang' | 'crash') => () => {
      const w = {
        onmessage: null as ((e: unknown) => void) | null, onerror: null as ((e: unknown) => void) | null, terminate() { ended++ },
        postMessage(m: Parameters<typeof parseStatement>) {
          started()
          if (mode === 'work') setTimeout(() => w.onmessage?.({ data: structuredClone(parseStatement(...structuredClone(m))) }))
          if (mode === 'crash') setTimeout(() => w.onerror?.({}))
        },
      }
      return w as unknown as Worker
    }
    const run = (mode: 'work' | 'hang' | 'crash', options?: PdfImportOptions) => importPdf(F.makePdf(F.card), options, { ...deps, createWorker: worker(mode) })
    expect(await run('work')).toEqual(await read(F.card))
    expect(await code(run('hang', { limits: { analyseMs: 5 } }))).toBe('timeout')
    expect(await code(run('crash'))).toBe('corrupt')
    const stop = new AbortController()
    started = () => stop.abort()
    expect(await code(run('hang', { signal: stop.signal }))).toBe('cancelled')
    expect(ended).toBe(4)
  })

  it('refuses a page with far more text than a statement', async () => {
    expect(await code(read([Array.from({ length: 3000 }, (_, i) => ({ x: 40, y: 40 + (i % 60) * 11, text: 'word '.repeat(16) }) as F.Sheet[number])]))).toBe('too-large')
  })

  it('analyses hostile text in bounded time', () => {
    const page = (n: number, lines: [number, string][][]): PageText => ({
      page: n, width: 612, height: 792, source: 'text',
      words: lines.flatMap((l, i) => l.map(([x, text]) => ({ text, x0: x, x1: x + text.length * 5, top: 20 + i * 12, bottom: 30 + i * 12, base: 28 + i * 12, h: 10 }))),
    })
    const flow = (words: string[]) => { let x = 40; return words.map((w): [number, string] => { const at = x; x += w.length * 5 + 3; return [at, w] }) }
    const head = [flow(['Checking', 'account', 'number:', '000123456789']), flow(['Statement', 'period', '01/01/2026', '-', '01/31/2026']), flow(['Deposits', 'and', 'withdrawals'])] as [number, string][][]
    const columns: [number, string][] = [[40, 'Date'], [120, 'Description'], [400, 'Amount'], [500, 'Balance']]
    const pages = (n: number, lines: [number, string][][]) => Array.from({ length: n }, (_, i) => page(i + 1, [...(i ? [] : head), columns, ...lines]))
    const repeat = <T,>(n: number, value: T) => Array.from({ length: n }, () => value)
    const cases = {
      'very long lines': pages(1, [[[40, 'Account'], [80, `${'-'.repeat(100_000)} number 1234 5678`]], [[40, `${'-'.repeat(150_000)}x`]], flow(repeat(60_000, 'total')), flow(repeat(30_000, '1,234.5'))]),
      'labels and amounts that almost match': pages(100, repeat(100, flow(['total', 'account', 'account', 'balance', 'fees', 'and', 'employer', 'match', 'roth', '12.3', '1,23.45']))),
      'thousands of equal rows': pages(100, repeat(300, [[40, '01/05/2026'], [120, 'Shop'], [400, '-1.00'], [500, '5.00']] as [number, string][])),
      'thousands of tiny items': pages(100, repeat(1500, [[40, 'x']] as [number, string][])),
    }
    for (const [name, input] of Object.entries(cases)) {
      const from = performance.now()
      const r = parseStatement(input)
      expect(performance.now() - from, name).toBeLessThan(10_000)
      if (name.includes('equal')) expect(r.batch.transactions).toHaveLength(30_000)
      if (name.includes('long')) expect(r.review.pages[0].unread.filter((u) => /too long/.test(u.reason))).toHaveLength(4)
    }
  }, 60_000)

  it('imports nothing from an invoice or an empty page', async () => {
    const r = await read(F.invoice)
    expect(r.review.recognised).toBe(false)
    expect([r.batch.accounts, r.batch.transactions]).toEqual([[], []])
    expect(r.batch.warnings[0]).toContain('does not look like')
    expect(r.review.pages[0].unread).toHaveLength(2)
    expect((await read([[]])).batch.warnings).toEqual(['This PDF has no readable content.'])
  })
})
