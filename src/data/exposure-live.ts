import type { ISODate } from '@/core/types'
import { builtInFiles, setLiveReferences } from './exposure'
import { problemsIn, profileOf, type FundFile } from './exposure-format'

/** The client of the local server that reads data/exposure and opens an AI tool. The app works without that server. */

export interface FileProblem { file: string; problems: string[] }
export type CliId = 'copilot' | 'claude' | 'opencode'
export interface Launcher { clis: { id: CliId; label: string; installed: boolean }[]; canOpen: boolean; reason?: string }
export interface LaunchSymbol { symbol: string; name: string }
export interface Launched { opened: boolean; command: string; reason?: string }
/** 'offline' when nothing answers, or something that is not the local server does, such as a static host. */
export type Answer<T> = { ok: true; value: T } | { ok: false; offline: true } | { ok: false; offline: false; message: string; timedOut?: true }

type Files = Record<string, FundFile>
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const call = async <T>(path: string, isRight: (v: unknown) => boolean, body?: unknown, seconds = 20): Promise<Answer<T>> => {
  const offline = { ok: false, offline: true } as const
  try {
    const response = await fetch(path, {
      cache: 'no-store', signal: AbortSignal.timeout(seconds * 1000),
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const value: unknown = await response.json()
    if (response.ok) return isRight(value) ? { ok: true, value: value as T } : offline
    return isObj(value) && typeof value.error === 'string' ? { ok: false, offline: false, message: value.error } : offline
  } catch (e) {
    return e instanceof Error && e.name === 'TimeoutError' ? { ok: false, offline: false, timedOut: true, message: 'The local server did not answer in time.' } : offline
  }
}

/* Files */

/** Splits what the server sent into files that can be used and what is wrong with the rest. The server is not taken at its word. */
export const checkFiles = (value: { files: unknown[]; problems: unknown[] }, today: ISODate): { files: Files; problems: FileProblem[] } => {
  const files: Files = {}
  const problems = value.problems.filter((p): p is FileProblem => isObj(p) && typeof p.file === 'string' && Array.isArray(p.problems) && p.problems.every((x) => typeof x === 'string'))
  for (const f of value.files) {
    const file = isObj(f) && typeof f.symbol === 'string' && f.symbol ? `${f.symbol}${'updated_date' in f ? '.yaml' : '.json'}` : 'A file without a symbol'
    const wrong = problemsIn(f, file, today)
    if (!wrong.length) files[(f as FundFile).symbol] = f as FundFile
    else if (!problems.some((p) => symbolIn(p.file) === symbolIn(file))) problems.push({ file, problems: wrong })
  }
  return { files, problems }
}
const symbolIn = (file: string) => file.replace(/^.*[\\/]/, '').replace(/\.(json|ya?ml)$/i, '').toUpperCase()

interface Kept {
  files: Files
  /** Symbols whose private file is damaged. See setLiveReferences. */
  hidden: string[]
}
const FOLDERS = ['local/', 'data/exposure']
const sameFigures = (a: FundFile, b: FundFile) => JSON.stringify(profileOf(a)) === JSON.stringify(profileOf(b))
/** What a good read leaves in place: its own files, plus the last good copy of any that are damaged or in an unreadable folder now. */
export const afterRead = (read: Files, problems: FileProblem[], before: Files, builtIn: Files): Kept => {
  const damaged = new Set(problems.map((p) => symbolIn(p.file)))
  const hidden = [...new Set(problems.filter((p) => /^local[\\/]./.test(p.file)).map((p) => symbolIn(p.file)))].sort()
  const all = problems.some((p) => FOLDERS.includes(p.file))
  const files = { ...read }
  for (const symbol of hidden) delete files[symbol]
  for (const [symbol, f] of Object.entries(before)) {
    if (Object.hasOwn(files, symbol) || !(all || damaged.has(symbol))) continue
    // The same figures as the built-in file came from that shared file, not from the private one.
    if (hidden.includes(symbol) && Object.hasOwn(builtIn, symbol) && sameFigures(f, builtIn[symbol])) continue
    files[symbol] = f
  }
  return { files, hidden }
}

const isOlder = (a: FundFile, b: FundFile) => a.asOf < b.asOf || (a.asOf === b.asOf && a.fetchedOn < b.fetchedOn)
/** Copies kept from an earlier read, without those that an update of the app has overtaken. */
export const stillNewest = (cached: Files, builtIn: Files): Files =>
  Object.fromEntries(Object.entries(cached).filter(([symbol, f]) => !Object.hasOwn(builtIn, symbol) || !isOlder(f, builtIn[symbol])))

const CACHE = 'ledgerly:published-funds'
const NOTHING: Kept = { files: {}, hidden: [] }
const show = ({ files, hidden }: Kept) => setLiveReferences(Object.fromEntries(Object.entries(files).map(([symbol, f]) => [symbol, profileOf(f)])), hidden)
let kept: Kept | undefined

/** Brings back the copy from the last good read. Only the first call does anything. */
export const restoreReferences = (today: ISODate) => {
  if (kept) return
  kept = NOTHING
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CACHE) ?? 'null')
    if (isObj(saved) && Array.isArray(saved.files) && Array.isArray(saved.hidden)) {
      const hidden = saved.hidden.filter((s) => typeof s === 'string')
      const { files } = checkFiles({ files: saved.files, problems: [] }, today)
      const mayBeOvertaken = Object.fromEntries(Object.entries(builtInFiles()).filter(([symbol]) => !hidden.includes(symbol)))
      kept = { files: stillNewest(files, mayBeOvertaken), hidden }
    }
  } catch { /* storage may be blocked or damaged */ }
  show(kept)
}

let started = 0
let applied = 0
/** Reads the files again. Without the server, everything stays as it was. */
export const refreshReferences = async (today: ISODate): Promise<Answer<FileProblem[]>> => {
  restoreReferences(today)
  const turn = ++started
  const answer = await call<{ files: unknown[]; problems: unknown[] }>('/api/exposure', (v) => isObj(v) && Array.isArray(v.files) && Array.isArray(v.problems))
  if (!answer.ok) return answer
  const { files, problems } = checkFiles(answer.value, today)
  // A slow earlier read must not undo a later one.
  if (turn > applied) {
    applied = turn
    kept = afterRead(files, problems, (kept ?? NOTHING).files, builtInFiles())
    show(kept)
    try { localStorage.setItem(CACHE, JSON.stringify({ files: Object.values(kept.files), hidden: kept.hidden })) } catch { /* only needed while the server is stopped */ }
  }
  return { ok: true, value: problems }
}

/* AI tool */

export const getLauncher = () =>
  call<Launcher>('/api/exposure/launcher', (v) => isObj(v) && typeof v.canOpen === 'boolean' && Array.isArray(v.clis) && v.clis.every((c) => isObj(c) && typeof c.id === 'string' && typeof c.label === 'string'))

/** What the server takes at once: funds, and bytes with room to spare. */
const MOST_FUNDS = 200
const MOST_BYTES = 60_000
const NAME_LENGTH = 160
/** Splits a long list into groups the server accepts, in alphabetical order when there is more than one. */
export const launchGroups = (symbols: LaunchSymbol[]): LaunchSymbol[][] => {
  const split = (list: LaunchSymbol[]) => {
    const groups: LaunchSymbol[][] = []
    let bytes = 0
    for (const { symbol, name } of list) {
      const row = { symbol, name: [...name].slice(0, NAME_LENGTH).join('') }
      const size = new TextEncoder().encode(JSON.stringify(row)).length + 1
      const last = groups.at(-1)
      if (last && last.length < MOST_FUNDS && bytes + size <= MOST_BYTES) { last.push(row); bytes += size } else { groups.push([row]); bytes = size }
    }
    return groups
  }
  const groups = split(symbols)
  return groups.length > 1 ? split([...symbols].sort((a, b) => (a.symbol < b.symbol ? -1 : 1))) : groups
}

/** Sends symbols and names, and nothing else. The computer may first ask for permission to open a terminal, so this can take a while. */
export const launch = (cli: CliId, symbols: LaunchSymbol[]) =>
  call<Launched>('/api/exposure/launch', (v) => isObj(v) && typeof v.opened === 'boolean' && typeof v.command === 'string', { cli, symbols: symbols.map(({ symbol, name }) => ({ symbol, name })) }, 90)

const CHOICE = 'ledgerly:fund-tool'
export const readCli = (): string | null => { try { return localStorage.getItem(CHOICE) } catch { return null } }
export const rememberCli = (id: CliId) => { try { localStorage.setItem(CHOICE, id) } catch { /* it is only asked again */ } }

/** Fund symbols can tell where someone works, so erasing the ledger erases these too. */
export const forgetPublished = () => {
  localStorage.removeItem(CACHE)
  localStorage.removeItem(CHOICE)
  // A read that is still under way must not bring them back.
  applied = started
  kept = NOTHING
  show(kept)
}
