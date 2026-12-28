import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isListed, problemsIn } from '../src/data/exposure-format.ts'
import { isFundFile, LOCAL_EXTENSION, parseFundText, stemOf, wrongKind } from './fund-file.ts'

/** Checks data/exposure and data/exposure/local. Run by plain Node: npm run check:funds [-- SYMBOL ...] */

export interface FileReport {
  /** Relative to data/exposure. */
  file: string
  errors: string[]
  warnings: string[]
}

const stem = (fileName: string) => stemOf(fileName).toUpperCase()

const fundFiles = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter(isFundFile).sort()
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
}

const monthsBefore = (day: string, months: number) => {
  const [y, m, d] = day.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay))).toISOString().slice(0, 10)
}

/** `symbols` limits the check. A symbol without a file is an error, so that a typing mistake does not pass. */
export const checkFunds = (dir: string, today: string, symbols: string[] = []): FileReport[] => {
  const wanted = new Set(symbols.map((s) => s.toUpperCase()))
  const shared = fundFiles(dir)
  const local = fundFiles(join(dir, 'local'))
  const localSymbols = new Set(local.map(stem))
  const oldest = monthsBefore(today, 6)

  const check = (name: string, isShared: boolean): FileReport => {
    const file = isShared ? name : `local/${name}`
    const errors: string[] = []
    const warnings: string[] = []
    if (isShared && !isListed(stem(name))) errors.push('is not a listed ticker, so it belongs in data/exposure/local')
    if (isShared && localSymbols.has(stem(name))) warnings.push(`is also in local/${stem(name)}${LOCAL_EXTENSION}`)
    const kind = wrongKind(name, !isShared)
    if (kind) return { file, errors: [...errors, kind], warnings }
    let value: unknown
    try {
      value = parseFundText(name, readFileSync(join(dir, file), 'utf8'))
    } catch (e) {
      errors.push(`cannot be read: ${(e as Error).message}`)
      return { file, errors, warnings }
    }
    const problems = problemsIn(value, name, today)
    errors.push(...problems)
    const asOf = (value as { asOf?: unknown } | null)?.asOf
    if (!problems.length && typeof asOf === 'string' && asOf < oldest) warnings.push(`has figures from ${asOf}, more than 6 months old`)
    return { file, errors, warnings }
  }

  const chosen = (name: string) => !wanted.size || wanted.has(stem(name))
  const reports = [...shared.filter(chosen).map((f) => check(f, true)), ...local.filter(chosen).map((f) => check(f, false))]
  const found = new Set([...shared, ...local].map(stem))
  for (const s of wanted) if (!found.has(s)) reports.push({ file: `${s}.json`, errors: ['does not exist'], warnings: [] })
  return reports
}

const main = () => {
  const now = new Date()
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  const reports = checkFunds(fileURLToPath(new URL('../data/exposure', import.meta.url)), today, process.argv.slice(2))
  for (const { file, errors, warnings } of reports) {
    console.log(`${errors.length ? 'ERROR' : warnings.length ? 'WARN ' : 'OK   '} ${file}`)
    for (const e of errors) console.log(`        error: ${e}`)
    for (const w of warnings) console.log(`        warning: ${w}`)
  }
  const count = (of: 'errors' | 'warnings') => reports.filter((r) => r[of].length).length
  console.log(`\nFiles checked: ${reports.length}. With errors: ${count('errors')}. With warnings: ${count('warnings')}.`)
  if (count('errors')) process.exitCode = 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
