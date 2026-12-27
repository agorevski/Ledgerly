import { registerSW } from 'virtual:pwa-register'
import * as fixtures from '../fixtures'
import { importPdf, PdfImportError, type PdfImportOptions, type PdfProgress } from '../index'

registerSW({ immediate: true })

const api = {
  fixtures,
  async read(bytes: Uint8Array, options: PdfImportOptions = {}, cancelAt?: PdfProgress['stage']) {
    const stages = new Set<string>()
    const stop = new AbortController()
    const started = performance.now()
    try {
      const result = await importPdf(bytes, {
        ...options, signal: stop.signal,
        onProgress: (p) => { stages.add(p.stage); if (p.stage === cancelAt && p.ratio > 0.5) stop.abort() },
      })
      return { ...result, stages: [...stages], ms: Math.round(performance.now() - started) }
    } catch (e) {
      return { error: e instanceof PdfImportError ? e.code : String(e), stages: [...stages], ms: Math.round(performance.now() - started) }
    }
  },
  /** Draws a text PDF and photographs it: grey, speckled, slightly tilted, JPEG compressed. */
  async scan(sheets: fixtures.Sheet[], dpi: number, degrees: number, hidden = false) {
    const base = __DOCUMENT_TOOLS__.pdfjs
    const lib = (await import(/* @vite-ignore */ `${base}pdf.min.mjs`)) as typeof import('pdfjs-dist')
    lib.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`
    const doc = await lib.getDocument({ data: fixtures.makePdf(sheets), standardFontDataUrl: `${base}standard_fonts/` }).promise
    const images = []
    let seed = 7
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: dpi / 72 })
      const [flat, tilted] = [0, 1].map(() => Object.assign(document.createElement('canvas'), { width: Math.round(viewport.width), height: Math.round(viewport.height) }))
      await page.render({ canvas: flat, viewport }).promise
      const g = tilted.getContext('2d')!
      g.fillStyle = '#f4f2ee'
      g.fillRect(0, 0, tilted.width, tilted.height)
      g.globalAlpha = 0.9
      g.globalCompositeOperation = 'multiply'
      g.translate(tilted.width / 2, tilted.height / 2)
      g.rotate((degrees * Math.PI) / 180)
      g.drawImage(flat, -tilted.width / 2, -tilted.height / 2)
      g.setTransform(1, 0, 0, 1, 0, 0)
      for (let i = 0; i < 1500; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648
        g.fillRect(seed % tilted.width, (seed >> 7) % tilted.height, 1, 1)
      }
      const blob = await new Promise<Blob>((r) => tilted.toBlob((b) => r(b!), 'image/jpeg', 0.7))
      images.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: tilted.width, height: tilted.height })
    }
    return fixtures.makeScan(images, hidden ? sheets : undefined)
  },
}
export type Harness = typeof api
Object.assign(window, { pdf: api })
