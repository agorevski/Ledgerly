import type { Line, Word } from './layout'
import { isPossible, parseMoney, parseNumber, readDate, type DayOrder, type DecimalMark, type Money, type PrintedDate } from './values'

export interface Token {
  kind: 'date' | 'money' | 'number' | 'percent' | 'blank' | 'word'
  text: string
  x0: number
  x1: number
  /** Tokens separated by no more than a word space share a cell. */
  cell: number
  date?: PrintedDate
  money?: Money
}

export interface TLine extends Line { tokens: Token[]; /** Token texts joined by single spaces, with the start offset of each. */ joined: string; starts: number[] }

export interface Style { mark: DecimalMark; order: DayOrder; /** Two-digit years that make "05 Jan 25" a full date. */ years: Set<number> }

const NUMERIC_START = /^[(+\-−–—$£€]*[\d.,]/
const PREFIX = /^[(+\-−–—$£€]{1,4}$/
const BLANK = /^(?:[-–—]{1,3}|n\/a|n\.a\.|unavailable|unknown|†+)$/i
/** Footnote marks and the "=" of a printed sum carry no value. */
const MARK = /^(?:[*^=†‡§¤]|(?![$£€+])[\p{So}\p{Sm}\p{Sk}])$/u
const RANGE = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)[-–—](\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)$/

/** "01/01/25-01/31/25" is printed as one word. */
const splitRanges = (words: Word[]) => words.flatMap((w) => {
  const m = RANGE.exec(w.text)
  if (!m) return [w]
  const at = (n: number) => w.x0 + ((w.x1 - w.x0) * n) / w.text.length
  return [
    { ...w, text: m[1], x1: at(m[1].length) },
    { ...w, text: '-', x0: at(m[1].length), x1: at(m[1].length + 1) },
    { ...w, text: m[2], x0: at(m[1].length + 1) },
  ]
})

export const tokenise = (line: Line, style: Style): TLine => {
  const words = splitRanges(line.words).filter((w) => !MARK.test(w.text))
  const tokens: Token[] = []
  const gapLimit = (line.ocr ? 0.95 : 0.75) * line.h
  let cell = 0
  let i = 0
  const near = (a: number, limit = 1) => a + 1 < words.length && words[a + 1].x0 - words[a].x1 < limit * line.h
  while (i < words.length) {
    let used = 1
    let token: Omit<Token, 'cell' | 'x0' | 'x1'> | null = null
    for (let n = 3; n >= 1 && !token; n--) {
      if (i + n > words.length || !Array.from({ length: n - 1 }, (_, k) => near(i + k)).every(Boolean)) continue
      const text = words.slice(i, i + n).map((w) => w.text).join(' ')
      const date = readDate(n === 1 ? text.replace(/[:;*]$/, '') : text)
      if (!date || !isPossible(date, style.order)) continue
      if (n === 3 && /\s\d{2}$/.test(text) && !style.years.has(date.year ?? 0)) continue
      token = { kind: 'date', text, date }
      used = n
    }
    if (!token) {
      let text = ''
      let n = 0
      while (i + n < words.length && PREFIX.test(words[i + n].text)) {
        const last = words[i + n].text
        // "$" and "(" are often set flush left, far from their number; a lone dash there means "nothing".
        if (i + n + 1 >= words.length || !/^[\d.,($£€-]/.test(words[i + n + 1].text) || !near(i + n, /[$£€(]$/.test(last) ? 12 : 1.2)) break
        text += last
        n++
      }
      const head = words[i + n]
      if (head && NUMERIC_START.test(head.text)) {
        text += head.text
        n++
        const suffix = i + n < words.length && near(i + n - 1, 1.2) ? words[i + n].text : ''
        if (/^(CR|DR|\)|-|−)$/i.test(suffix) && parseMoney(text + suffix, style.mark)) { text += suffix; n++ }
        else if (suffix === '%' && parseNumber(text, style.mark) !== null) { text += '%'; n++ }
        const money = parseMoney(text, style.mark)
        if (money) token = { kind: 'money', text, money }
        else if (/%\)?$/.test(text) && parseNumber(text.replace('%', ''), style.mark) !== null) token = { kind: 'percent', text }
        else if (parseNumber(text, style.mark) !== null) token = { kind: 'number', text }
        if (token) used = n
      }
    }
    token ??= { kind: BLANK.test(words[i].text) ? 'blank' : 'word', text: words[i].text }
    if (i > 0 && words[i].x0 - words[i - 1].x1 > gapLimit) cell++
    tokens.push({ ...token, x0: words[i].x0, x1: words[i + used - 1].x1, cell })
    i += used
  }
  // A line of nothing but marks still needs a token to stand on.
  if (!tokens.length) tokens.push({ kind: 'word', text: line.text, x0: line.x0, x1: line.x1, cell: 0 })
  const starts: number[] = []
  let joined = ''
  for (const t of tokens) {
    if (joined) joined += ' '
    starts.push(joined.length)
    joined += t.text
  }
  return { ...line, tokens, joined, starts }
}

export interface Cell { x0: number; x1: number; text: string; tokens: Token[] }
export const cellsOf = (tokens: Token[]): Cell[] => {
  const cells: Cell[] = []
  let last = -1
  for (const t of tokens) {
    if (t.cell === last) {
      const c = cells.at(-1)!
      c.x1 = t.x1
      c.text += ` ${t.text}`
      c.tokens.push(t)
    } else cells.push({ x0: t.x0, x1: t.x1, text: t.text, tokens: [t] })
    last = t.cell
  }
  return cells
}
