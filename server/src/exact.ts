import { ServiceError } from './errors.ts'

type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown

/** Digits of a JSON number without sign, point, exponent or outer zeros, so two spellings of one value compare equal. */
const canonical = (n: string) => {
  const [mantissa, exponent = '0'] = n.toLowerCase().replace(/^-/, '').split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const digits = (whole + fraction).replace(/^0+/, '')
  const trimmed = digits.replace(/0+$/, '')
  return trimmed ? `${trimmed}e${Number(exponent) - fraction.length + digits.length - trimmed.length}` : '0'
}

/** Numbers a binary float would change are kept as text, so no digit of an amount or quantity is lost. */
export const parseExact = (json: string): unknown =>
  JSON.parse(json, ((_key, value, context) =>
    typeof value === 'number' && context?.source && canonical(String(value)) !== canonical(context.source) ? context.source : value) as Reviver)

/** fetch for the Plaid SDK: no redirects, a size limit, and exact numbers. */
export const createExactFetch = (maxBytes = 64 * 1024 * 1024): typeof fetch => async (input, init) => {
  const response = await fetch(input, { ...init, redirect: 'error' })
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > maxBytes) throw new ServiceError('unknown', 'Plaid sent more data than this service accepts in one response.')
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  const headers = new Headers(response.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  let out = body
  try {
    out = JSON.stringify(parseExact(body))
  } catch {
    // Not JSON. The SDK reports it.
  }
  return new Response(response.status === 204 ? null : out, { status: response.status, headers })
}
