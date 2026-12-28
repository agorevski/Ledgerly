import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTables, TABLES } from '../src/data/fund-table.ts'

/** Checks data/exposure/stocks.csv and funds.csv. Run by plain Node: npm run check:funds [-- SYMBOL ...] */

export interface FileReport {
  /** A row, such as "funds.csv: VTI", or a whole file. */
  file: string
  errors: string[]
  warnings: string[]
}

/** Funds used to have a file each. Nothing reads those any more, so one that is left would be missed in silence. */
const leftovers = (dir: string): string[] => ['', 'local/'].flatMap((folder) => {
  const path = join(dir, folder)
  return existsSync(path) ? readdirSync(path).filter((n) => /\.(json|ya?ml)$/i.test(n)).sort().map((n) => folder + n) : []
})

const monthsBefore = (day: string, months: number) => {
  const [y, m, d] = day.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay))).toISOString().slice(0, 10)
}

/** `symbols` limits the check. A symbol without a row is an error, so that a typing mistake does not pass. */
export const checkFunds = (dir: string, today: string, symbols: string[] = []): FileReport[] => {
  const wanted = new Set(symbols.map((s) => s.toUpperCase()))
  const present = TABLES.filter((t) => existsSync(join(dir, t)))
  const entries = readTables(Object.fromEntries(present.map((t) => [t, readFileSync(join(dir, t), 'utf8')])), today)
  const oldest = monthsBefore(today, 6)
  const error = (file: string, message: string): FileReport => ({ file, errors: [message], warnings: [] })
  const found = new Set(entries.map((e) => e.symbol))
  return [
    ...TABLES.filter((t) => !present.includes(t)).map((t) => error(t, 'does not exist')),
    ...entries.filter((e) => !wanted.size || !e.symbol || wanted.has(e.symbol)).map(({ file, fund, problems }) => ({
      file, errors: problems, warnings: fund && fund.asOf < oldest ? [`has figures from ${fund.asOf}, more than 6 months old`] : [],
    })),
    ...[...wanted].filter((s) => !found.has(s)).map((s) => error(s, 'has no row')),
    ...(wanted.size ? [] : leftovers(dir).map((f) => error(f, 'is no longer read. Save its figures with the fund-data skill, then delete it'))),
  ]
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
  console.log(`\nRows checked: ${reports.length}. With errors: ${count('errors')}. With warnings: ${count('warnings')}.`)
  if (count('errors')) process.exitCode = 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
