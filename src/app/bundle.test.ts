import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(import.meta.dirname, '..')
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm

function resolveImport(from: string, spec: string): string | undefined {
  const base = spec.startsWith('@/') ? join(SRC, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : undefined
  if (!base) return undefined
  return [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]
    .find((f) => /\.tsx?$/.test(f) && existsSync(f))
}

/** Every module the entry loads before any dynamic import(), so everything that lands in the first chunk. */
function staticGraph(entry: string): Set<string> {
  const seen = new Set<string>()
  const todo = [entry]
  while (todo.length) {
    const file = todo.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const next = resolveImport(file, spec!)
      if (next) todo.push(next)
    }
  }
  return seen
}

describe('entry chunk', () => {
  it('does not load the published fund table, which only the Exposure page needs', () => {
    const graph = [...staticGraph(join(SRC, 'main.tsx'))].map((f) => relative(SRC, f))
    expect(graph).toContain('engine/exposure.ts')
    expect(graph).not.toContain('data/exposure.ts')
  })
})
