import { ServiceError } from './errors.ts'

const bad = (what: string): never => {
  throw new ServiceError('bad-request', `The request was not understood: ${what}.`)
}

type Check<T> = (value: unknown, name: string) => T
type Shape = Record<string, Check<unknown>>
type Result<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> }

export const text = (max: number, pattern?: RegExp): Check<string> => (v, name) =>
  typeof v === 'string' && v.length > 0 && v.length <= max && (!pattern || pattern.test(v)) ? v : bad(name)
export const flag: Check<boolean> = (v, name) => (typeof v === 'boolean' ? v : bad(name))
export const oneOf = <T extends string>(...allowed: T[]): Check<T> => (v, name) => (allowed.includes(v as T) ? (v as T) : bad(name))
export const optional = <T>(check: Check<T>): Check<T | undefined> => (v, name) => (v === undefined ? undefined : check(v, name))
export const list = <T>(check: Check<T>, max: number): Check<T[]> => (v, name) =>
  Array.isArray(v) && v.length > 0 && v.length <= max ? v.map((x) => check(x, name)) : bad(name)

/** Unknown fields are refused rather than ignored. */
export const parse = <S extends Shape>(body: unknown, shape: S): Result<S> => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) bad('expected an object')
  const input = body as Record<string, unknown>
  for (const key of Object.keys(input)) if (!Object.hasOwn(shape, key)) bad('unexpected field')
  return Object.fromEntries(Object.entries(shape).map(([k, check]) => [k, check(Object.hasOwn(input, k) ? input[k] : undefined, k)])) as Result<S>
}
