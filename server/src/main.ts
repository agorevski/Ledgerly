import { parseArgs } from 'node:util'
import { createLocalServer } from './http.ts'
import { createKeyringVault } from './vault.ts'

const DEFAULT_PORT = 47321
const defaultOrigins = [5173, 4173].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])

const usage = `Usage: npm start -- [--port ${DEFAULT_PORT}] [--origin https://ledgerly.example]
  --origin  An address Ledgerly is opened from. Repeat for more. Defaults: ${defaultOrigins.join(', ')}`

const fail = (message: string): never => {
  console.error(`${message}\n\n${usage}`)
  process.exit(1)
}

const read = () => {
  try {
    return parseArgs({ options: { port: { type: 'string' }, origin: { type: 'string', multiple: true }, help: { type: 'boolean' } } }).values
  } catch {
    return fail('Unknown option.')
  }
}

const args = read()
if (args.help) {
  console.log(usage)
  process.exit(0)
}
const port = Number(args.port ?? DEFAULT_PORT)
if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('The port must be between 1024 and 65535.')
const origins = args.origin ?? defaultOrigins
for (const o of origins) {
  if (!URL.canParse(o) || new URL(o).origin !== o || o === 'null') fail(`Not an origin: ${o}. Use the form http://localhost:5173, with no path.`)
}

// Printed errors could carry request details, so only the kind is shown.
const crash = (e: unknown) => {
  console.error(`The service stopped because of an unexpected problem (${e instanceof Error ? e.name : 'unknown'}).`)
  process.exit(1)
}
process.on('uncaughtException', crash)
process.on('unhandledRejection', crash)

const server = createLocalServer({
  origins,
  vault: createKeyringVault(),
  write: (line) => console.log(line),
  announce: (code) => console.log(`\n  Pairing code: ${code}\n  Enter it in Ledgerly within 10 minutes.\n`),
})

try {
  await server.listen(port)
} catch (e) {
  fail((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use. Is the service already running?` : 'The service could not start.')
}
console.log(`Ledgerly local service: http://127.0.0.1:${port} (this computer only)`)
const problem = await server.service.vaultProblem()
if (problem) console.log(`\n  ${problem}`)
server.service.newPairingCode()

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void server.close().then(() => process.exit(0)))
