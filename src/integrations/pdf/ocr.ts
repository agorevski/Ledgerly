import type { Worker as OcrWorker } from 'tesseract.js'
import { keepForOffline, readyToCache, TOOLS } from './assets'
import type { Word } from './layout'
import { PdfImportError } from './types'

export interface OcrPage { words: Word[]; confidence: number }
export interface Recogniser {
  /** `scale` is canvas pixels per point. */
  recognise(canvas: HTMLCanvasElement, scale: number): Promise<OcrPage>
  close(): Promise<void>
}

const UNAVAILABLE = 'The text recognition files could not be loaded. Connect to the internet once so they can be kept for offline use.'

export const createRecogniser = async (onProgress: (ratio: number) => void): Promise<Recogniser> => {
  await readyToCache()
  const language = `${TOOLS.tesseract}lang/eng.traineddata.gz`
  let worker: OcrWorker
  try {
    // Fetched first because Tesseract never settles when its language file is missing.
    const response = await fetch(language)
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error(String(response.status))
    await response.arrayBuffer()
    const { default: Tesseract } = (await import(/* @vite-ignore */ `${TOOLS.tesseract}tesseract.esm.min.js`)) as { default: typeof import('tesseract.js') }
    worker = await new Promise<OcrWorker>((resolve, reject) => {
      Tesseract.createWorker('eng', 1, {
        workerPath: `${TOOLS.tesseract}worker.min.js`,
        corePath: `${TOOLS.tesseract}core`,
        langPath: `${TOOLS.tesseract}lang`,
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: (m) => { if (m.status === 'recognizing text') onProgress(m.progress) },
        errorHandler: reject,
      }).then(resolve, reject)
    })
    // Rows matter more than prose columns; block mode keeps wide gaps from splitting the page.
    await worker.setParameters({ tessedit_pageseg_mode: '6' as never, user_defined_dpi: '300' })
  } catch {
    throw new PdfImportError('tools-unavailable', UNAVAILABLE)
  }
  void keepForOffline(TOOLS.ocrSupport)
  return {
    async recognise(canvas, scale) {
      const { data } = await worker.recognize(canvas, {}, { text: false, blocks: true })
      const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
      const slopes = lines.filter((l) => l.words.length > 3 && l.baseline.x1 > l.baseline.x0)
        .map((l) => (l.baseline.y1 - l.baseline.y0) / (l.baseline.x1 - l.baseline.x0)).sort((a, b) => a - b)
      const slope = slopes[slopes.length >> 1] ?? 0
      const words = lines.flatMap((l) => {
        const h = Math.max(l.rowAttributes?.rowHeight || 0, l.bbox.y1 - l.bbox.y0) / scale
        return l.words.filter((w) => w.text.trim()).map((w): Word => {
          const at = l.baseline.y0 + ((w.bbox.x0 - l.baseline.x0) * (l.baseline.y1 - l.baseline.y0)) / (l.baseline.x1 - l.baseline.x0 || 1)
          return {
            text: w.text.trim(), confidence: w.confidence / 100, h: Math.min(h, 24),
            x0: w.bbox.x0 / scale, x1: w.bbox.x1 / scale, top: w.bbox.y0 / scale, bottom: w.bbox.y1 / scale,
            // Straightened, so the words of a tilted row still share one baseline.
            base: (at - slope * w.bbox.x0) / scale,
          }
        })
      })
      const confidence = words.length ? words.reduce((n, w) => n + w.confidence!, 0) / words.length : 0
      return { words, confidence }
    },
    async close() { await worker.terminate() },
  }
}
