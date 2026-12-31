import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { providerIds, getProvider, registerProvider } from '../core/registry'
import { emptyBatch } from '../core/types'
import { createManualProvider } from '../providers/manual'
import { readInWorker } from './client'
import type { ImportError } from './errors'
import { run } from './protocol'
import type { Request } from './protocol'

const file = (text: string, name = 'a.csv') => ({ name, bytes: new TextEncoder().encode(text) })
const CSV = 'Date,Description,Amount\n2026-01-13,A,-1.00\n'
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a failure') }, (e: unknown) => e as ImportError)

/** Runs the real protocol with structured cloning, as a browser worker would. */
class FakeWorker {
  static ended = 0
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  constructor(private mode: 'work' | 'hang' | 'crash' = 'work') {}
  postMessage(request: Request) {
    if (this.mode === 'crash') setTimeout(() => this.onerror?.({} as ErrorEvent))
    if (this.mode === 'work') void run(structuredClone(request), (r) => this.onmessage?.({ data: structuredClone(r) } as MessageEvent))
  }
  terminate() { FakeWorker.ended++ }
}
const using = (mode?: 'work' | 'hang' | 'crash') => ({ createWorker: () => new FakeWorker(mode) as unknown as Worker })

describe('worker client', () => {
  test('returns records, reports progress and ends the worker', async () => {
    const steps: string[] = []
    FakeWorker.ended = 0
    const source = file(CSV)
    expect((await readInWorker(source, {}, { ...using(), onProgress: (s) => steps.push(s) })).transactions).toHaveLength(1)
    expect([steps, FakeWorker.ended, source.bytes.length]).toEqual([['detecting', 'reading', 'mapping'], 1, CSV.length])
  })
  test('errors keep their code and the inspection', async () => {
    const e = await failure(readInWorker(file('2026-01-13,A,-1.00\n2026-01-14,B,-1.00\n'), {}, using()))
    expect([e.name, e.code, e.inspection?.mapping?.columns]).toEqual(['ImportError', 'needs-mapping', { date: 0, description: 1, amount: 2 }])
  })
  test('cancelling, timing out and crashing all end the worker', async () => {
    FakeWorker.ended = 0
    const control = new AbortController()
    const pending = failure(readInWorker(file(CSV), {}, { ...using('hang'), signal: control.signal }))
    await Promise.resolve()
    control.abort()
    expect((await pending).code).toBe('cancelled')
    expect((await failure(readInWorker(file(CSV), { limits: { milliseconds: 5 } }, using('hang')))).code).toBe('timeout')
    expect((await failure(readInWorker(file(CSV), {}, using('crash')))).code).toBe('malformed')
    expect(FakeWorker.ended).toBe(3)
    expect((await failure(readInWorker(file(CSV), {}, { ...using(), signal: control.signal }))).code).toBe('cancelled')
  })
  test('a workbook library that cannot be loaded is not blamed on the file', async () => {
    vi.doMock('xlsx', () => { throw new TypeError('Failed to fetch dynamically imported module') })
    const html = '<table><tr><td>Date</td><td>Amount</td></tr></table>'
    expect((await failure(readInWorker(file(html, 'a.xls'), {}, using()))).code).toBe('tools-unavailable')
    vi.doUnmock('xlsx')
  })
})

vi.mock('../pdf', () => ({ importPdf: async (_: Uint8Array, o: { fileName: string }) => ({ batch: { ...emptyBatch(), warnings: [o.fileName] }, review: { recognised: true } }) }))

describe('manual provider', () => {
  beforeAll(() => { vi.stubGlobal('Worker', class extends FakeWorker { constructor() { super() } }) })
  afterAll(() => { vi.unstubAllGlobals() })
  test('passes on the review detail of a PDF', async () => {
    const batch = await createManualProvider().readFile(file('%PDF-1.7\n', 'a.pdf'))
    expect(batch).toMatchObject({ warnings: ['a.pdf'], review: { recognised: true } })
  })
  test('is ready without credentials or a network and reads files through the registry', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    registerProvider('manual', () => import('../providers/manual').then((m) => m.createManualProvider()))
    expect(providerIds()).toContain('manual')
    const p = await getProvider('manual')
    expect(await p.status()).toEqual({ state: 'ready' })
    expect(p.capabilities.has('files') && !p.capabilities.has('connect')).toBe(true)
    expect(p.connect ?? p.synchronize ?? p.validateCredentials).toBeUndefined()
    const batch = await p.readFile!(file(CSV))
    expect(batch.transactions).toMatchObject([{ amount: -100 }])
    expect(batch.removed).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()
  })
  test('describes a PDF without parsing it', async () => {
    expect((await createManualProvider().inspect(file('%PDF-1.7\n', 'a.pdf'))).format.value).toBe('pdf')
  })
})
