export type Write = (line: string) => void

const tokens = /\b(access|public|link|processor)-(sandbox|production|development)-[\w-]+/g
const hidden = '[redacted]'

/** Call sites pass only routes, statuses and codes. Redaction is a second line of defence. */
export const createLog = (write: Write) => {
  const secrets = new Set<string>()
  return {
    /** Remembers a value that must never be printed. */
    hide: (value: string | undefined) => {
      if (value && value.length >= 6) secrets.add(value)
    },
    line: (message: string) => {
      let text = message.replace(tokens, hidden)
      for (const s of secrets) text = text.replaceAll(s, hidden)
      write(`${new Date().toISOString()} ${text.replace(/[\r\n]+/g, ' ')}`)
    },
  }
}
export type Log = ReturnType<typeof createLog>
