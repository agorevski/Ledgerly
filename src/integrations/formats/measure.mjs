/**
 * Reads one file in its own process, so that a test can limit its memory and time. The file comes on standard input.
 * node --max-old-space-size=1024 src/integrations/formats/measure.mjs <name>
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const chunks = []
for await (const c of process.stdin) chunks.push(c)
const bytes = new Uint8Array(Buffer.concat(chunks))
chunks.length = 0
const server = await createServer({
  configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': fileURLToPath(new URL('../..', import.meta.url)) } },
})
const { readImport } = await server.ssrLoadModule(fileURLToPath(new URL('./read.ts', import.meta.url)))
await import('xlsx')
/** In MB. On Linux `maxRSS` also counts the parent process, so the kernel's own figure is used where it exists. */
const peak = () => Math.round((existsSync('/proc/self/status') ? Number(/VmHWM:\s*(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]) : process.resourceUsage().maxRSS) / 1024)
const before = peak()
const started = performance.now()
const result = await readImport({ name: process.argv[2], bytes }).then(
  (b) => ({ rows: b.transactions.length + b.activities.length, errors: b.errors.length }), (e) => ({ code: e.code ?? String(e), message: e.message }))
process.stdout.write(JSON.stringify({ ...result, ms: Math.round(performance.now() - started), peak: peak(), start: before }))
await server.close()
process.exit(0)
