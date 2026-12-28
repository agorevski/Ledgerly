import { parse } from 'yaml'

/** JSON and .yml files are matched too, so that they are reported rather than ignored. */
export const isFundFile = (name: string) => /\.(json|ya?ml)$/i.test(name) && !name.startsWith('.')
export const stemOf = (name: string) => name.replace(/\.(json|ya?ml)$/i, '')

/** What is wrong with the kind of file, or undefined. */
export const wrongKind = (name: string): string | undefined =>
  name.endsWith('.yaml') ? undefined : 'must be a YAML file. Convert it to YAML, see the fund-data skill'

/** Throws when the text cannot be read. YAML dates stay text, `NO` stays Norway, and links between nodes are refused. */
export const parseFundText = (text: string): unknown =>
  parse(text, { schema: 'core', version: '1.2', uniqueKeys: true, maxAliasCount: 0, merge: false, logLevel: 'error' })
