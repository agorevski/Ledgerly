import { run } from './protocol'
import type { Request } from './protocol'

/** One worker serves one file, so cancelling can simply end it, even in the middle of a long parse. */
const scope = self as unknown as { onmessage: ((e: MessageEvent<Request>) => void) | null; postMessage(value: unknown): void }
scope.onmessage = (e) => { void run(e.data, (r) => scope.postMessage(r)) }
