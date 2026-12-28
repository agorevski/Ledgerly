import { parse } from 'yaml'

/** Shared funds are JSON, because they are built into the app. Local ones are YAML, which is easier to read and keep notes in. */
export const LOCAL_EXTENSION = '.yaml'
export const isFundFile = (name: string) => /\.(json|ya?ml)$/i.test(name) && !name.startsWith('.')
export const stemOf = (name: string) => name.replace(/\.(json|ya?ml)$/i, '')

/** What is wrong with the kind of file, or undefined. */
export const wrongKind = (name: string, local: boolean): string | undefined => {
  if (!local) return name.endsWith('.json') ? undefined : 'must be a .json file. Only files in data/exposure/local are YAML'
  return name.endsWith(LOCAL_EXTENSION) ? undefined : `must be a YAML file named ${stemOf(name).toUpperCase()}${LOCAL_EXTENSION}. The fund-data skill explains how to convert it`
}

/** Throws when the text cannot be read. YAML dates stay text, `NO` stays Norway, and links between nodes are refused. */
export const parseFundText = (name: string, text: string): unknown =>
  name.endsWith('.json') ? JSON.parse(text) : parse(text, { schema: 'core', version: '1.2', uniqueKeys: true, maxAliasCount: 0, merge: false, logLevel: 'error' })
