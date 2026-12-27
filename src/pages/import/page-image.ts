import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { TOOLS } from '@/integrations/pdf/assets'

type PdfJs = typeof import('pdfjs-dist')
export interface OpenPdf { draw(page: number, canvas: HTMLCanvasElement, width: number): Promise<void>; close(): void }

/** Draws pages for comparison with what was read. Uses the same local copy of pdf.js as the statement reader. */
export const openPdf = async (bytes: Uint8Array, password?: string): Promise<OpenPdf> => {
  const lib = (await import(/* @vite-ignore */ `${TOOLS.pdfjs}pdf.min.mjs`)) as PdfJs
  lib.GlobalWorkerOptions.workerSrc = `${TOOLS.pdfjs}pdf.worker.min.mjs`
  const task: PDFDocumentLoadingTask = lib.getDocument({
    data: bytes.slice(), ...(password ? { password } : {}), enableXfa: false, disableAutoFetch: true, disableRange: true, disableStream: true, useSystemFonts: false, verbosity: 0,
    cMapUrl: `${TOOLS.pdfjs}cmaps/`, standardFontDataUrl: `${TOOLS.pdfjs}standard_fonts/`, iccUrl: `${TOOLS.pdfjs}iccs/`, wasmUrl: `${TOOLS.pdfjs}wasm/`,
  })
  const doc: PDFDocumentProxy = await task.promise
  let turn: Promise<unknown> = Promise.resolve()
  return {
    draw(n, canvas, width) {
      const work = async () => {
        const page = await doc.getPage(n)
        const size = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: Math.min(3, (width * Math.min(2, window.devicePixelRatio || 1)) / size.width) })
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        await page.render({ canvas, viewport, background: '#ffffff', annotationMode: 0 }).promise
        page.cleanup()
      }
      // A canvas can hold one drawing at a time.
      const p = turn.then(work, work)
      turn = p.catch(() => undefined)
      return p
    },
    close: () => void task.destroy(),
  }
}
