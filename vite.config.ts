import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'
import { exposureServer } from './tools/exposure-server.ts'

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

const documentToolsPlugin = (files: Map<string, string>): Plugin => {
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

/** Hashes of the inline elements of a finished page, as the browser sees them: it reads every line end as \n. */
const inlineHashes = (html: string, tag: 'script' | 'style') =>
  [...html.replace(/\r\n?/g, '\n').matchAll(new RegExp(`<${tag}(?![^>]*\\ssrc=)[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map(([, text]) => ` 'sha256-${createHash('sha256').update(text).digest('base64')}'`).join('')

/**
 * Limits what the built app may run and contact, whatever the host sends. Development needs inline scripts and a socket for
 * live updates, so it goes without. Only 127.0.0.1 is allowed for the optional local service: `localhost` can also be [::1].
 */
const contentSecurityPolicy = (): Plugin => ({
  name: 'ledgerly-content-security-policy',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => {
      const policy = [
        "default-src 'none'",
        // WebAssembly is for pdf.js and Tesseract. It does not allow eval.
        `script-src 'self' 'wasm-unsafe-eval'${inlineHashes(html, 'script')}`,
        "worker-src 'self'",
        `style-src 'self'${inlineHashes(html, 'style')}`,
        "img-src 'self' blob: data:",
        "font-src 'self' data:",
        "connect-src 'self' http://127.0.0.1:*",
        "manifest-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ')
      // Early in the head, because a policy does not cover what comes before it.
      if (!/<meta charset[^>]*>/.test(html)) throw new Error('The page needs <meta charset>, which the content security policy follows.')
      return html.replace(/<meta charset[^>]*>/, (at) => `${at}\n    <meta http-equiv="Content-Security-Policy" content="${policy}">`)
    },
  },
})

const tools = documentTools()
const ocrSupport = [...tools.keys()].filter((f) => /\/(wasm|standard_fonts)\/[^/]+\.(wasm|js|pfb|ttf)$/.test(f)).map((f) => `/${f}`)

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { __DOCUMENT_TOOLS__: JSON.stringify({ pdfjs: `/${PDFJS}`, tesseract: `/${TESSERACT}`, ocrSupport }) },
  // Lets workers load the Excel library and its code pages on demand. The default format puts them into the worker itself.
  worker: { format: 'es' },
  plugins: [
    react(),
    documentToolsPlugin(tools),
    exposureServer(),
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
        globIgnores: ['vendor/**'],
        navigateFallback: '/index.html',
        // The bundled fund data, loaded only by the Exposure page, takes its chunk past the 2 MiB default. It is kept for offline use.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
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
    // Last, so that it sees everything the others put into the page.
    contentSecurityPolicy(),
  ],
  test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}', 'tools/**/*.test.ts'] },
})
