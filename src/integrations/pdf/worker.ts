import { parseStatement } from './parse'

/** One worker serves one file, so cancelling or running out of time can simply end it, even in the middle of a match. */
const scope = self as unknown as { onmessage: ((e: MessageEvent<Parameters<typeof parseStatement>>) => void) | null; postMessage(value: unknown): void }
scope.onmessage = (e) => scope.postMessage(parseStatement(...e.data))
