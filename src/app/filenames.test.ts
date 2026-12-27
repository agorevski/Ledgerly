import { readdirSync } from 'node:fs'
import { expect, test } from 'vitest'

/** macOS and Windows ignore letter case, so there `./Signs` can load signs.ts instead of Signs.tsx. Linux hides the problem. */
const clashes = (paths: string[]) => {
  const seen = new Map<string, string>()
  return paths.flatMap((path) => {
    const key = path.replace(/\.(ts|tsx|js|jsx|mjs)$/, '').toLowerCase()
    const other = seen.get(key)
    seen.set(key, path)
    return other === undefined ? [] : [`${other} and ${path}`]
  })
}

test('no two files or folders differ only in letter case or script extension', () => {
  expect(clashes(['a/signs.ts', 'a/Signs.tsx', 'a/signs.css', 'b/signs.ts'])).toEqual(['a/signs.ts and a/Signs.tsx'])
  const paths = ['src', 'server/src', 'server/test', 'docs', 'public'].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((p) => `${dir}/${p.replaceAll('\\', '/')}`))
  expect(paths.length).toBeGreaterThan(200)
  expect(clashes(paths)).toEqual([])
})
