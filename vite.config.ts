import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'

const pkg = (name: string) => fileURLToPath(new URL(`./node_modules/${name}`, import.meta.url))
const version = (name: string) => (JSON.parse(readFileSync(join(pkg(name), 'package.json'), 'utf8')) as { version: string }).version

const PDFJS = `vendor/pdfjs-${version('pdfjs-dist')}/`
const TESSERACT = `vendor/tesseract-${version('tesseract.js')}/`

/**
 * pdf.js, Tesseract and the English language data, served from our own origin under versioned paths.
 * They are never bundled or precached: src/integrations/pdf loads them on first use and the service worker keeps them.
 * The pdf.js scripting engine (sandbox and QuickJS) is deliberately left out.
 */
const documentTools = (): Map<string, string> => {
  const files = new Map<string, string>()
  const add = (to: string, from: string) => files.set(to + basename(from), from)
  const dir = (to: string, from: string, keep = (_: string) => true) => {
    for (const f of readdirSync(from)) if (keep(f)) add(to, join(from, f))
  }
  const pdf = pkg('pdfjs-dist')
  add(PDFJS, join(pdf, 'build/pdf.min.mjs'))
  add(PDFJS, join(pdf, 'build/pdf.worker.min.mjs'))
  add(PDFJS, join(pdf, 'LICENSE'))
  for (const d of ['cmaps', 'standard_fonts', 'iccs']) dir(`${PDFJS}${d}/`, join(pdf, d))
  dir(`${PDFJS}wasm/`, join(pdf, 'wasm'), (f) => !/quickjs/i.test(f))
  dir(TESSERACT, join(pkg('tesseract.js'), 'dist'), (f) => /^(tesseract\.esm\.min\.js|worker\.min\.js|.*LICENSE\.txt)$/.test(f))
  dir(`${TESSERACT}core/`, pkg('tesseract.js-core'), (f) => /-lstm\.wasm\.js$|^LICENSE$/.test(f))
  add(`${TESSERACT}lang/`, join(pkg('@tesseract.js-data/eng'), '4.0.0_best_int/eng.traineddata.gz'))
  return files
}

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' }

const documentToolsPlugin = (): Plugin => {
  const files = documentTools()
  return {
    name: 'ledgerly-document-tools',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get((req.url ?? '').split('?')[0].slice(1))
        if (!file || !existsSync(file)) return next()
        res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const [fileName, from] of files) this.emitFile({ type: 'asset', fileName, source: readFileSync(from) })
    },
  }
}

const ocrSupport = [...documentTools().keys()].filter((f) => /\/(wasm|standard_fonts)\/[^/]+\.(wasm|js|pfb|ttf)$/.test(f)).map((f) => `/${f}`)

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { __DOCUMENT_TOOLS__: JSON.stringify({ pdfjs: `/${PDFJS}`, tesseract: `/${TESSERACT}`, ocrSupport }) },
  plugins: [
    react(),
    documentToolsPlugin(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Ledgerly', short_name: 'Ledgerly', description: 'Private, offline personal finance',
        start_url: '/', display: 'standalone', background_color: '#f7f5f1', theme_color: '#f7f5f1',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['**/node_modules/**/*', 'vendor/**'],
        navigateFallback: '/index.html',
        // Without this the first visit is uncontrolled, and tools loaded during it would not be kept for offline use.
        clientsClaim: true,
        runtimeCaching: [{
          urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/vendor/'),
          handler: 'CacheFirst',
          options: {
            cacheName: 'ledgerly-document-tools',
            // A host that answers unknown paths with index.html must not poison the cache.
            plugins: [{
              cacheWillUpdate: async ({ response }) =>
                response.status === 200 && !(response.headers.get('content-type') ?? '').includes('text/html') ? response : null,
            }],
          },
        }],
      },
    }),
  ],
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
