import { beforeEach, expect, test, vi } from 'vitest'
import type { FundFile } from './exposure-format'

const DAY = '2026-12-27'
const fund = (symbol: string, over: Partial<FundFile> = {}): FundFile =>
  ({ symbol, name: `${symbol} Fund`, asOf: '2026-11-30', fetchedOn: '2026-12-20', sourceUrl: 'https://example.com/f', updated_date: '2026-12-20T10:00:00Z', data_source: ['https://example.com/f'], weights: { region: { us: 1 } }, ...over })

const store = new Map<string, string>()
const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
/** A new visit: the modules start again, what the browser stored stays. */
const visit = async () => {
  vi.resetModules()
  return { ...(await import('./exposure')), ...(await import('./exposure-live')) }
}

beforeEach(() => {
  store.clear()
  vi.unstubAllGlobals()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
})

test('only looked-up symbols are converted, and unchanged figures keep their cache and version', async () => {
  vi.resetModules()
  const convert = vi.spyOn(await import('./exposure-format'), 'profileOf')
  try {
    const a = await import('./exposure')
    const { refreshReferences } = await import('./exposure-live')
    const refresh = async (over: Partial<FundFile>) => {
      vi.stubGlobal('fetch', reply({ files: [fund('PLAN-1', over), fund('PLAN-2')], problems: [] }))
      await refreshReferences(DAY)
    }
    await refresh({ companies: { A: 0.2, B: 0.4 } })
    expect(convert).not.toHaveBeenCalled()
    const version = a.referencesVersion()
    const first = a.findReference('plan-1')!
    expect(first.expenseRatio).toBeUndefined()
    first.companies!.length = 0
    await refresh({ name: 'Renamed', companies: { B: 0.4, A: 0.2 } })
    expect(a.referencesVersion()).toBe(version)
    expect(a.findReference('PLAN-1')?.companies).toHaveLength(2)
    expect(convert).toHaveBeenCalledTimes(1)
    await refresh({ companies: { B: 0.4, A: 0.2 }, expenseRatio: 0 })
    expect(a.referencesVersion()).toBe(version + 1)
    expect(a.findReference('PLAN-1')?.expenseRatio).toBe(0)
    expect(convert).toHaveBeenCalledTimes(2)
  } finally { convert.mockRestore() }
})

test('a live read wins over a newer built-in copy, and comes back on the next visit without the server', async () => {
  const a = await visit()
  const heard = vi.fn()
  a.subscribeReferences(heard)
  vi.stubGlobal('fetch', reply({ files: [fund('ZZZQ'), fund('VTI', { asOf: '2020-01-31' })], problems: [] }))
  expect(await a.refreshReferences(DAY)).toEqual({ ok: true, value: [] })
  expect(heard).toHaveBeenCalledTimes(1)
  expect(a.findReference('zzzq')?.asOf).toBe('2026-11-30')
  expect(a.findReference('VTI')?.asOf).toBe('2020-01-31')
  await a.refreshReferences(DAY)
  expect(heard).toHaveBeenCalledTimes(1)

  const b = await visit()
  b.restoreReferences(DAY)
  expect(b.findReference('ZZZQ')).toBeDefined()
  expect(b.findReference('VTI')).toEqual(b.builtInReferences().VTI)
})

test('a damaged row is named and its last good copy stays, while a removed one goes', async () => {
  const a = await visit()
  vi.stubGlobal('fetch', reply({ files: [fund('AAAQ'), fund('BBBQ'), fund('CCCQ')], problems: [] }))
  await a.refreshReferences(DAY)
  vi.stubGlobal('fetch', reply({ files: [fund('AAAQ', { weights: { region: { us: 2 } } })], problems: [{ file: 'funds.csv: BBBQ', symbol: 'BBBQ', local: true, problems: ['needs a name'] }] }))
  const answer = await a.refreshReferences(DAY)
  expect(answer.ok && answer.value.map((p) => p.file)).toEqual(['funds.csv: BBBQ', 'AAAQ'])
  expect(a.findReference('AAAQ')?.weights.region).toEqual([{ key: 'us', weight: 1 }])
  expect(a.findReference('BBBQ')).toBeDefined()
  expect(a.findReference('CCCQ')).toBeUndefined()
})

test('a static host, no network and blocked storage all leave the built-in data in place', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
  const a = await visit()
  for (const send of [reply('<!doctype html>'), reply('<h1>Not found</h1>', 404), reply({ other: 1 }), vi.fn(async () => { throw new TypeError('failed') })]) {
    vi.stubGlobal('fetch', send)
    expect(await a.refreshReferences(DAY)).toEqual({ ok: false, offline: true })
  }
  expect(a.findReference('VTI')).toEqual(a.builtInReferences().VTI)
  vi.stubGlobal('fetch', reply({ files: [fund('ZZZQ')], problems: [] }))
  expect((await a.refreshReferences(DAY)).ok).toBe(true)
  expect(a.findReference('ZZZQ')).toBeDefined()
})

test('an answer that arrives late does not undo a newer one', async () => {
  const a = await visit()
  let release = (_: Response) => {}
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = resolve })))
  const slow = a.refreshReferences(DAY)
  vi.stubGlobal('fetch', reply({ files: [fund('ZZZQ')], problems: [] }))
  await a.refreshReferences(DAY)
  release(new Response(JSON.stringify({ files: [], problems: [] })))
  await slow
  expect(a.findReference('ZZZQ')).toBeDefined()
})

test('a launch sends symbols and names only, and passes on what the server says is wrong', async () => {
  const a = await visit()
  const send = vi.fn(async (_path: string, _init: RequestInit) => new Response(JSON.stringify({ error: 'Unknown tool' }), { status: 400 }))
  vi.stubGlobal('fetch', send)
  expect(await a.launch('claude', [{ symbol: 'VTI', name: 'Total', value: 5 } as never])).toEqual({ ok: false, offline: false, message: 'Unknown tool' })
  expect(JSON.parse(send.mock.calls[0][1].body as string)).toEqual({ cli: 'claude', symbols: [{ symbol: 'VTI', name: 'Total' }] })
})

test('erasing leaves no fund symbols behind', async () => {
  const a = await visit()
  vi.stubGlobal('fetch', reply({ files: [fund('MY.PLAN.FUND')], problems: [] }))
  await a.refreshReferences(DAY)
  a.rememberCli('claude')
  a.forgetPublished()
  expect(a.findReference('MY.PLAN.FUND')).toBeUndefined()
  expect(store.size).toBe(0)
})

test('a damaged local row never lets a built-in fund of the same code take its place', async () => {
  const problems = [{ file: 'funds.csv: VTI', symbol: 'VTI', local: true, problems: ['needs a name'] }, { file: 'funds.csv: BND', symbol: 'BND', problems: ['needs a name'] }]
  const a = await visit()
  // The shared VTI row was in use before, which says nothing about the local one.
  vi.stubGlobal('fetch', reply({ files: [a.builtInFiles().VTI], problems: [] }))
  await a.refreshReferences(DAY)
  vi.stubGlobal('fetch', reply({ files: [], problems }))
  await a.refreshReferences(DAY)
  expect(a.findReference('VTI')).toBeUndefined()
  expect(a.findReference('BND')).toEqual(a.builtInReferences().BND)

  const b = await visit()
  b.restoreReferences(DAY)
  expect(b.findReference('VTI')).toBeUndefined()
  vi.stubGlobal('fetch', reply({ files: [fund('VTI', { asOf: '2020-01-31' })], problems: [] }))
  await b.refreshReferences(DAY)
  vi.stubGlobal('fetch', reply({ files: [], problems }))
  await b.refreshReferences(DAY)
  expect(b.findReference('VTI')?.asOf).toBe('2020-01-31')

  const c = await visit()
  c.restoreReferences(DAY)
  expect(c.findReference('VTI')?.asOf).toBe('2020-01-31')
})

test('an unreadable table leaves the last good copies in place', async () => {
  const a = await visit()
  vi.stubGlobal('fetch', reply({ files: [fund('PLAN-1')], problems: [] }))
  await a.refreshReferences(DAY)
  vi.stubGlobal('fetch', reply({ files: [], problems: [{ file: 'funds.csv', problems: ['cannot be read'] }] }))
  await a.refreshReferences(DAY)
  expect(a.findReference('PLAN-1')).toBeDefined()
})

test('a launch gives the command to run, and every tool can be chosen', async () => {
  const a = await visit()
  vi.stubGlobal('fetch', reply({ command: 'copilot -i "Read it"' }))
  expect(await a.launch('copilot', [{ symbol: 'VTI', name: 'Total' }])).toEqual({ ok: true, value: { opened: false, command: 'copilot -i "Read it"' } })
  const launcher = await a.getLauncher()
  expect(launcher.ok && launcher.value.canOpen).toBe(false)
  expect(launcher.ok && launcher.value.clis.map((c) => [c.id, c.installed])).toEqual([['copilot', true], ['claude', true], ['opencode', true]])
})

test('splits a list the server would refuse, without losing a fund', async () => {
  const { launchGroups } = await visit()
  const list = (n: number, name = 'Fund') => Array.from({ length: n }, (_, i) => ({ symbol: `F${String(n - i).padStart(4, '0')}`, name }))
  expect(launchGroups([])).toEqual([])
  expect(launchGroups(list(200))).toEqual([list(200)])
  const groups = launchGroups(list(450))
  expect(groups.map((g) => g.length)).toEqual([200, 200, 50])
  expect(groups.flat().map((s) => s.symbol)).toEqual(list(450).map((s) => s.symbol).sort())
  for (const g of launchGroups(list(200, '\u57fa\u91d1'.repeat(200)))) expect(new TextEncoder().encode(JSON.stringify({ cli: 'opencode', symbols: g })).length).toBeLessThan(64 * 1024)
})

test('a fund from the server is read only with its update time and sources', async () => {
  const { checkFiles } = await visit()
  const read = (f: unknown) => checkFiles({ files: [f], problems: [] }, '2026-12-27')
  expect(Object.keys(read(fund('PLAN.2050')).files)).toEqual(['PLAN.2050'])
  expect(read({ ...fund('PLAN.2050'), data_source: [] }).problems).toEqual([{ file: 'PLAN.2050', symbol: 'PLAN.2050', problems: [expect.stringContaining('data_source')] }])
  expect(read({ ...fund('VTI'), updated_date: undefined }).problems).toEqual([{ file: 'VTI', symbol: 'VTI', problems: [expect.stringContaining('updated_date')] }])
})

test('a change to the tables is picked up by itself, and only while the page is visible', async () => {
  vi.useFakeTimers()
  try {
    const page = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('document', page)
    let version = '1'
    let files = [fund('PLAN-1')]
    const send = vi.fn(async (path: string) => new Response(JSON.stringify(path.endsWith('/version') ? { version } : { files, problems: [] })))
    vi.stubGlobal('fetch', send)
    const reads = () => send.mock.calls.filter(([path]) => path === '/api/exposure').length
    const a = await visit()
    const stop = a.watchReferences(DAY)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(1)

    version = '2'
    files = [fund('PLAN-1', { asOf: '2026-12-01' })]
    await vi.advanceTimersByTimeAsync(3000)
    expect(a.findReference('PLAN-1')?.asOf).toBe('2026-12-01')

    page.hidden = true
    version = '3'
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(2)
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(3)

    stop()
    version = '4'
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads()).toBe(3)
  } finally { vi.useRealTimers() }
})
