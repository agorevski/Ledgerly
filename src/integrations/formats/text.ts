import { ImportError } from './errors'

/** Offered as manual overrides. */
export const ENCODINGS = [
  'utf-8', 'windows-1252', 'utf-16le', 'utf-16be', 'iso-8859-15', 'windows-1250', 'iso-8859-2', 'windows-1251', 'windows-1253', 'windows-1254',
  'macintosh', 'shift_jis', 'euc-jp', 'gb18030', 'big5', 'euc-kr',
] as const

export interface DecodedText { text: string; encoding: string; confidence: number; reason: string }

const latin1 = (b: Uint8Array) => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return s
}
const decoder = (encoding: string, fatal = false) => {
  try {
    return new TextDecoder(encoding, { fatal })
  } catch {
    throw new ImportError('unsupported', `The text encoding "${encoding}" is not supported.`)
  }
}

/** OFX states its code page in the header. */
const declared = (b: Uint8Array): string | undefined => {
  const head = latin1(b.subarray(0, 1024))
  const xml = /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1]
  const page = /^CHARSET:\s*(\d{3,5})/im.exec(head)?.[1]
  const name = page ? (/^8859/.test(page) ? 'windows-1252' : `windows-${page}`) : xml
  if (!name) return undefined
  try {
    return new TextDecoder(name).encoding
  } catch {
    return undefined
  }
}

export const decodeText = (bytes: Uint8Array, override?: string): DecodedText => {
  if (override) return { text: decoder(override).decode(bytes), encoding: override, confidence: 1, reason: 'You chose this encoding.' }
  const found = (encoding: string, confidence: number, reason: string): DecodedText => ({ text: decoder(encoding).decode(bytes), encoding, confidence, reason })
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return found('utf-16le', 1, 'The file is marked as UTF-16.')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return found('utf-16be', 1, 'The file is marked as UTF-16.')
  const sample = bytes.subarray(0, 4096)
  let even = 0
  let odd = 0
  sample.forEach((x, i) => { if (!x) { if (i % 2) odd++; else even++ } })
  if (odd > sample.length * 0.2 && even < odd / 10) return found('utf-16le', 0.9, 'The bytes follow the UTF-16 pattern.')
  if (even > sample.length * 0.2 && odd < even / 10) return found('utf-16be', 0.9, 'The bytes follow the UTF-16 pattern.')
  if (even + odd) throw new ImportError('unsupported', 'This is not a text file that can be imported.')
  try {
    return { text: decoder('utf-8', true).decode(bytes), encoding: 'utf-8', confidence: 1, reason: 'The text is valid UTF-8.' }
  } catch {
    const page = declared(bytes)
    if (page && page !== 'utf-8') return found(page, 0.9, 'The file states this encoding.')
    return found('windows-1252', 0.6, 'The text is not UTF-8, so Western European was assumed. Change it if accented letters look wrong.')
  }
}

/** How often any of these characters occurs, to judge a file before anything is built from it. */
export const countOf = (text: string, characters: string) => {
  const codes = new Set([...characters].map((c) => c.charCodeAt(0)))
  let n = 0
  for (let i = 0; i < text.length; i++) if (codes.has(text.charCodeAt(i))) n++
  return n
}

/** Rows end in LF, CRLF or CR. Counting first rejects oversized files before they are parsed. */
export const countLines = (text: string) => {
  let n = 1
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) n++
  }
  return n
}

/** Lower case, without punctuation, store numbers or reference codes. */
export const normalizePayee = (payee: string): string =>
  payee.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w && !/\d/.test(w)).join(' ')
  || payee.toLowerCase().trim()
