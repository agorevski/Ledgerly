import type { PDFDocumentLoadingTask, PDFPageProxy } from 'pdfjs-dist'
import { readyToCache, TOOLS } from './assets'
import { wordsFromRuns, type PageText, type TextRun } from './layout'
import { createRecogniser, type Recogniser } from './ocr'
import { PdfImportError, type PdfImportOptions, type PdfLimits, type PdfProgress } from './types'

type PdfJs = typeof import('pdfjs-dist')

export const LIMITS: PdfLimits = { bytes: 50 * 1024 * 1024, pages: 200, ocrPages: 40, pageMs: 20_000, ocrPageMs: 120_000, analyseMs: 30_000 }
const MAX_RUNS = 60_000
/** Characters on one page, and words in the whole file. A dense page has about 6,000 characters. */
const MAX_TEXT = 200_000
const MAX_WORDS = 400_000
const MAX_PIXELS = 12_000_000

/** Replaced in unit tests, which run without a browser. */
export interface ReaderDeps { pdfjs(): Promise<PdfJs>; recogniser(onProgress: (ratio: number) => void): Promise<Recogniser>; /** Runs the analysis on the page when there is none. */ createWorker?(): Worker }

export const browserDeps: ReaderDeps = {
  async pdfjs() {
    await readyToCache()
    try {
      const lib = (await import(/* @vite-ignore */ `${TOOLS.pdfjs}pdf.min.mjs`)) as PdfJs
      lib.GlobalWorkerOptions.workerSrc = `${TOOLS.pdfjs}pdf.worker.min.mjs`
      return lib
    } catch {
      throw new PdfImportError('tools-unavailable', 'The PDF reader could not be loaded. Connect to the internet once so it can be kept for offline use.')
    }
  },
  recogniser: createRecogniser,
  createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'statement' }),
}

export interface ReadResult { pages: PageText[]; problems: { page: number; message: string }[] }

/** Rejects when the caller cancels or time runs out; the caller then destroys the pdf.js worker. */
const guard = <T>(work: Promise<T>, ms: number, signal: AbortSignal | undefined, late: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const cancel = () => finish(() => reject(cancelled()))
    const timer = setTimeout(() => finish(() => reject(new PdfImportError('timeout', late))), ms)
    const finish = (act: () => void) => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); act() }
    signal?.addEventListener('abort', cancel)
    if (signal?.aborted) cancel()
    work.then((v) => finish(() => resolve(v)), (e) => finish(() => reject(e)))
  })
const tooMuchText = () => new PdfImportError('too-large', 'This PDF holds far more text than a statement. It was not read.')
const cancelled = () => new PdfImportError('cancelled', 'Reading the PDF was cancelled.')

const isPdf = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')

export const readPdf = async (bytes: Uint8Array, options: PdfImportOptions, deps: ReaderDeps = browserDeps): Promise<ReadResult> => {
  const limits = { ...LIMITS, ...options.limits }
  const { signal } = options
  if (signal?.aborted) throw cancelled()
  if (bytes.byteLength > limits.bytes) {
    throw new PdfImportError('too-large', `This PDF is larger than ${Math.round(limits.bytes / 1048576)} MB. Download a single statement and try again.`)
  }
  if (!isPdf(bytes)) throw new PdfImportError('not-pdf', 'This file is not a PDF.')

  let pages = 0
  const report = (stage: PdfProgress['stage'], page: number, ratio: number) => options.onProgress?.({ stage, page, pages, ratio })
  report('loading', 0, 0)
  const lib = await guard(deps.pdfjs(), 60_000, signal, 'The PDF reader took too long to load.')
  const task: PDFDocumentLoadingTask = lib.getDocument({
    // pdf.js takes ownership of what it is given; the caller still needs the bytes for hashing.
    data: bytes.slice(),
    password: options.password,
    enableXfa: false,
    disableWorkerRendering: true,
    disableAutoFetch: true,
    disableRange: true,
    disableStream: true,
    useSystemFonts: false,
    maxImageSize: 100_000_000,
    verbosity: 0,
    ...(typeof document === 'undefined' ? {} : {
      cMapUrl: `${TOOLS.pdfjs}cmaps/`, standardFontDataUrl: `${TOOLS.pdfjs}standard_fonts/`,
      iccUrl: `${TOOLS.pdfjs}iccs/`, wasmUrl: `${TOOLS.pdfjs}wasm/`, useWorkerFetch: true,
    }),
  })
  let recogniser: Promise<Recogniser> | undefined
  try {
    const doc = await guard(task.promise, limits.pageMs * 2, signal, 'This PDF took too long to open.')
    pages = doc.numPages
    if (pages > limits.pages) {
      throw new PdfImportError('too-many-pages', `This PDF has ${pages} pages; the limit is ${limits.pages}. Download a single statement and try again.`)
    }
    const result: ReadResult = { pages: [], problems: [] }
    const scans: number[] = []
    let total = 0
    for (let n = 1; n <= pages; n++) {
      report('reading', n, 0.05 + (0.35 * (n - 1)) / pages)
      try {
        const page = await guard(doc.getPage(n), limits.pageMs, signal, `Page ${n} took too long to read.`)
        const { text, needsOcr, rotated } = await guard(readPage(lib, page), limits.pageMs, signal, `Page ${n} took too long to read.`)
        if ((total += text.words.length) > MAX_WORDS) throw tooMuchText()
        result.pages.push(text)
        if (needsOcr) scans.push(n)
        else if (rotated > 200 && rotated > text.words.length) {
          text.source = 'unread'
          result.problems.push({ page: n, message: 'The text on this page is sideways and was not read.' })
        }
        page.cleanup()
      } catch (e) {
        if (e instanceof PdfImportError) throw e
        result.pages.push({ page: n, width: 612, height: 792, source: 'unread', words: [] })
        result.problems.push({ page: n, message: 'This page is damaged and could not be read.' })
      }
    }

    let done = 0
    let current = { page: 0, at: 0 }
    for (const n of scans) {
      const target = result.pages[n - 1]
      target.source = 'unread'
      target.words = []
      if (options.ocr === false) { result.problems.push({ page: n, message: 'This page is a scan and was not read.' }); continue }
      if (done >= limits.ocrPages) { result.problems.push({ page: n, message: `Only the first ${limits.ocrPages} scanned pages are read. This page was not.` }); continue }
      const share = 0.55 / Math.min(scans.length, limits.ocrPages)
      const at = 0.4 + share * done
      report('recognising', n, at)
      try {
        current = { page: n, at }
        recogniser ??= deps.recogniser((r) => report('recognising', current.page, current.at + share * r))
        const engine = await guard(recogniser, limits.ocrPageMs, signal, 'Text recognition took too long to start.')
        const page = await guard(doc.getPage(n), limits.pageMs, signal, `Page ${n} took too long to read.`)
        const { canvas, scale } = await guard(rasterise(page), limits.pageMs * 2, signal, `Page ${n} took too long to draw.`)
        const ocr = await guard(engine.recognise(canvas, scale), limits.ocrPageMs, signal, `Recognising page ${n} took too long.`)
        canvas.width = canvas.height = 0
        page.cleanup()
        Object.assign(target, { source: ocr.words.length ? 'ocr' : 'blank', words: ocr.words, ocrConfidence: ocr.confidence })
        if (ocr.words.length && ocr.confidence < 0.65) {
          result.problems.push({ page: n, message: 'This scan was hard to read and may be sideways or blurred. Scan it again if lines are missing.' })
        }
      } catch (e) {
        if (e instanceof PdfImportError && e.code !== 'tools-unavailable') throw e
        // Text pages in the same file are still useful, so only fail outright when there are none.
        if (e instanceof PdfImportError && scans.length === pages) throw e
        result.problems.push({ page: n, message: e instanceof PdfImportError ? e.message : 'This scanned page could not be read.' })
      }
      done++
    }
    report('analysing', pages, 0.95)
    return result
  } catch (e) {
    throw toImportError(e, lib)
  } finally {
    void recogniser?.then((r) => r.close()).catch(() => {})
    await task.destroy().catch(() => {})
  }
}

const toImportError = (e: unknown, lib: PdfJs): PdfImportError => {
  if (e instanceof PdfImportError) return e
  if (e instanceof lib.PasswordException) {
    return (e as { code?: number }).code === lib.PasswordResponses.INCORRECT_PASSWORD
      ? new PdfImportError('password-incorrect', 'That password does not open this PDF.')
      : new PdfImportError('password-required', 'This PDF is protected. Enter its password to read it; the password is not stored.')
  }
  return new PdfImportError('corrupt', 'This PDF is damaged or incomplete. Download it again and retry.')
}

const readPage = async (lib: PdfJs, page: PDFPageProxy) => {
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent({ includeMarkedContent: false })
  if (content.items.length > MAX_RUNS || content.items.reduce((n, i) => n + ('str' in i ? i.str.length : 0), 0) > MAX_TEXT) throw tooMuchText()
  const runs = content.items.flatMap((i): TextRun[] =>
    'str' in i ? [{ str: i.str, transform: i.transform as number[], width: i.width, monospace: content.styles[i.fontName]?.fontFamily === 'monospace' }] : [])
  const { words, rotated } = wordsFromRuns(runs, viewport.transform)
  const text: PageText = { page: page.pageNumber, width: viewport.width, height: viewport.height, source: 'text', words }

  const letters = words.reduce((n, w) => n + w.text.length, 0)
  // Private-use and replacement characters mean the font gives no way back to real text.
  const garbled = words.reduce((n, w) => n + (w.text.match(/[\uE000-\uF8FF\uFFFD\u0000-\u001F]/g)?.length ?? 0), 0)
  const drawn = await inspect(lib, page, viewport.width * viewport.height)
  const hasMoney = words.some((w) => /\d[.,]\d{2}\)?-?$/.test(w.text))
  const needsOcr = garbled > letters * 0.2 && letters > 0
    || letters < 20 && rotated < 20 && (drawn.image > 0.1 || drawn.paths > 200)
    || drawn.image > 0.5 && !hasMoney && letters < 400
  if (!letters && !needsOcr && !rotated) text.source = 'blank'
  else if (drawn.invisible && drawn.image > 0.5) text.source = 'text-over-scan'
  return { text, needsOcr, rotated }
}

/** Largest image as a share of the page, whether any text is drawn invisibly, and how many shapes there are. */
const inspect = async (lib: PdfJs, page: PDFPageProxy, area: number) => {
  const { fnArray, argsArray } = await page.getOperatorList()
  const { OPS } = lib
  const images = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject])
  let m = [1, 0, 0, 1]
  const stack: number[][] = []
  let image = 0
  let paths = 0
  let invisible = false
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    if (fn === OPS.save) stack.push(m)
    else if (fn === OPS.restore) m = stack.pop() ?? m
    else if (fn === OPS.transform) {
      const [a, b, c, d] = argsArray[i] as number[]
      m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d]
    } else if (images.has(fn)) image += Math.abs(m[0] * m[3] - m[1] * m[2]) / area
    else if (fn === OPS.constructPath) paths++
    else if (fn === OPS.setTextRenderingMode && (argsArray[i] as number[])[0] === 3) invisible = true
  }
  return { image, paths, invisible }
}

const rasterise = async (page: PDFPageProxy) => {
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(300 / 72, Math.sqrt(MAX_PIXELS / (size.width * size.height)))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  await page.render({ canvas, viewport, background: '#ffffff', annotationMode: 0 }).promise
  return { canvas, scale }
}
