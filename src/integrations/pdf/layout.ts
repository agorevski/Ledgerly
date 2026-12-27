import type { PageReview, PdfBox } from './types'

/** One word, in points from the top left of the page. */
export interface Word { text: string; x0: number; x1: number; top: number; bottom: number; /** Baseline. */ base: number; h: number; confidence?: number }

export interface Line { page: number; row: number; words: Word[]; x0: number; x1: number; top: number; bottom: number; h: number; text: string; ocr: boolean }

export interface PageText {
  page: number
  width: number
  height: number
  source: PageReview['source']
  ocrConfidence?: number
  words: Word[]
}

/** What pdf.js returns for a run of text. */
export interface TextRun { str: string; transform: number[]; width: number; monospace?: boolean }

/** Rough advance widths, used only to place words inside a run that pdf.js reports as one box. */
const weight = (c: string) => (/[\s.,:;'|!ijlI()[\]/-]/.test(c) ? 0.3 : /[A-Z@%&]/.test(c) ? 0.7 : /[mwMW]/.test(c) ? 0.85 : 0.55)

/** `view` is the page's viewport transform at scale 1. Text that is not upright on the page is counted, not placed. */
export const wordsFromRuns = (runs: TextRun[], view: number[]): { words: Word[]; rotated: number } => {
  const words: Word[] = []
  let rotated = 0
  /** Right edge and baseline of the previous run when it did not end in a space. */
  let open = null as Word | null
  for (const run of runs) {
    const [a, b, c, d, e, f] = run.transform
    const [va, vb, vc, vd, ve, vf] = view
    const h = Math.hypot(va * c + vc * d, vb * c + vd * d)
    if (!run.str.trim()) { open = null; continue }
    const dx = va * a + vc * b
    const dy = vb * a + vd * b
    if (dx <= 0 || Math.abs(dy) > dx * 0.1 || !Number.isFinite(h) || h <= 0) { rotated += run.str.trim().length; open = null; continue }
    const x = va * e + vc * f + ve
    const base = vb * e + vd * f + vf
    const width = run.width * Math.hypot(va, vb)
    const weights = [...run.str].map((ch) => (run.monospace ? 1 : weight(ch)))
    const scale = width / (weights.reduce((n, w) => n + w, 0) || 1)
    let at = x
    let current: Word | null = null
    const chars = [...run.str]
    for (let i = 0; i < chars.length; i++) {
      const w = weights[i] * scale
      if (/\s/.test(chars[i])) current = null
      else if (current) { current.text += chars[i]; current.x1 = at + w }
      else if (i === 0 && open && Math.abs(open.base - base) < 0.1 * h && at - open.x1 < 0.12 * h && at - open.x1 > -0.3 * h) {
        current = open
        current.text += chars[i]
        current.x1 = at + w
      } else words.push((current = { text: chars[i], x0: at, x1: at + w, top: base - h * 0.8, bottom: base + h * 0.22, base, h }))
      at += w
    }
    open = current
  }
  return { words: withoutOverprint(words), rotated }
}

/** Bold is sometimes faked by printing the same word twice a fraction apart. */
const withoutOverprint = (words: Word[]) => {
  const seen = new Map<string, Word[]>()
  return words.filter((w) => {
    const same = seen.get(w.text) ?? []
    if (same.some((o) => Math.abs(o.x0 - w.x0) < 0.2 * w.h && Math.abs(o.base - w.base) < 0.2 * w.h)) return false
    seen.set(w.text, [...same.slice(-20), w])
    return true
  })
}

export const linesOf = (page: PageText): Line[] => {
  const ocr = page.source === 'ocr' || page.source === 'text-over-scan'
  const sorted = [...page.words].sort((a, b) => a.base - b.base || a.x0 - b.x0)
  const groups: { base: number; h: number; words: Word[] }[] = []
  for (const w of sorted) {
    const g = groups.at(-1)
    if (g && Math.abs(w.base - g.base) <= 0.4 * Math.min(w.h, g.h)) {
      g.words.push(w)
      g.base += (w.base - g.base) / g.words.length
    } else groups.push({ base: w.base, h: w.h, words: [w] })
  }
  return groups.map((g, i) => {
    const words = g.words.sort((a, b) => a.x0 - b.x0)
    return {
      page: page.page, row: i + 1, words, ocr,
      x0: words[0].x0, x1: Math.max(...words.map((w) => w.x1)),
      top: Math.min(...words.map((w) => w.top)), bottom: Math.max(...words.map((w) => w.bottom)),
      h: words.map((w) => w.h).sort((a, b) => a - b)[words.length >> 1],
      text: words.map((w) => w.text).join(' '),
    }
  })
}

export const boxOf = (l: Pick<Line, 'page' | 'x0' | 'x1' | 'top' | 'bottom'>): PdfBox => ({
  page: l.page, x: round(l.x0), y: round(l.top), width: round(l.x1 - l.x0), height: round(l.bottom - l.top),
})
const round = (n: number) => Math.round(n * 10) / 10
